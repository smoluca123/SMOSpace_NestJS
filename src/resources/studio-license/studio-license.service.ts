import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  Prisma,
  StudioHwidResetActor,
  StudioLicense,
  StudioLicensePlan,
  StudioLicenseStatus,
} from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import {
  AdminGenerateLicensesDto,
  AdminListLicensesQueryDto,
  AdminResetHwidDto,
  AdminUpdateLicenseDto,
  ResetStudioLicenseHwidDto,
  StudioLicenseErrorCode,
  StudioLicenseVerifyResponse,
  VerifyStudioLicenseDto,
} from 'src/resources/studio-license/dto/studio-license.dto';
import {
  computeDaysRemaining,
  evaluateHwidResetQuota,
  generateFormattedLicenseKey,
  HwidResetQuotaEvaluation,
  LICENSE_PLAN_POLICIES,
  maskLicenseKey,
  normalizeHwid,
  normalizeLicenseKey,
} from 'src/resources/studio-license/studio-license.policy';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

@Injectable()
export class StudioLicenseService {
  private readonly logger = new Logger(StudioLicenseService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Verify a Threads Studio license key against the requesting machine's HWID.
   * First-time verification activates the key and binds it to the machine HWID.
   */
  async verifyLicense(
    dto: VerifyStudioLicenseDto,
    clientIp: string | null,
  ): Promise<StudioLicenseVerifyResponse> {
    const normalizedKey = normalizeLicenseKey(dto.license_key);
    const normalizedHwid = normalizeHwid(dto.hwid);
    const now = new Date();

    const license = await this.prisma.studioLicense.findUnique({
      where: { licenseKey: normalizedKey },
    });

    if (!license) {
      await this.recordVerifyLog({
        licenseId: null,
        licenseKeyAttempt: maskLicenseKey(normalizedKey),
        hwid: normalizedHwid,
        appVersion: dto.app_version,
        platform: dto.platform,
        ipAddress: clientIp,
        success: false,
        errorCode: 'INVALID_KEY',
      });

      return {
        valid: false,
        error_code: 'INVALID_KEY',
        plan: 'none',
        plan_label: 'Chưa kích hoạt',
        status: 'INVALID',
        key_masked: maskLicenseKey(normalizedKey),
        hwid: normalizedHwid,
        bound_hwid_masked: null,
        activated_at: null,
        expires_at: null,
        days_remaining: null,
        message: 'License key không tồn tại. Vui lòng kiểm tra lại.',
        hwid_reset: null,
        threads_config: null,
      };
    }

    const resetQuota = await this.loadResetQuota(license, now);

    // 1. Check administrative revocation / suspension first.
    if (license.status !== StudioLicenseStatus.ACTIVE) {
      const errorCode: StudioLicenseErrorCode =
        license.status === StudioLicenseStatus.REVOKED
          ? 'REVOKED'
          : 'SUSPENDED';
      const message =
        errorCode === 'REVOKED'
          ? 'License key đã bị thu hồi. Vui lòng liên hệ Support.'
          : 'License key đang bị tạm khóa. Vui lòng liên hệ Support.';

      await this.recordVerifyLog({
        licenseId: license.id,
        licenseKeyAttempt: maskLicenseKey(normalizedKey),
        hwid: normalizedHwid,
        appVersion: dto.app_version,
        platform: dto.platform,
        ipAddress: clientIp,
        success: false,
        errorCode,
      });

      return this.buildResponse({
        license,
        valid: false,
        errorCode,
        requestHwid: normalizedHwid,
        message,
        resetQuota,
        now,
      });
    }

    // 2. Check expiration (for non-lifetime licenses that already have expiresAt set).
    if (license.expiresAt && license.expiresAt.getTime() <= now.getTime()) {
      await this.recordVerifyLog({
        licenseId: license.id,
        licenseKeyAttempt: maskLicenseKey(normalizedKey),
        hwid: normalizedHwid,
        appVersion: dto.app_version,
        platform: dto.platform,
        ipAddress: clientIp,
        success: false,
        errorCode: 'EXPIRED',
      });

      return this.buildResponse({
        license,
        valid: false,
        errorCode: 'EXPIRED',
        requestHwid: normalizedHwid,
        message: 'License key đã hết hạn sử dụng. Vui lòng gia hạn để tiếp tục.',
        resetQuota,
        now,
      });
    }

    // 3. Enforce HWID binding (first activation / unbound binds immediately; mismatch rejects).
    if (license.hwid && license.hwid !== normalizedHwid) {
      await this.recordVerifyLog({
        licenseId: license.id,
        licenseKeyAttempt: maskLicenseKey(normalizedKey),
        hwid: normalizedHwid,
        appVersion: dto.app_version,
        platform: dto.platform,
        ipAddress: clientIp,
        success: false,
        errorCode: 'HWID_MISMATCH',
      });

      const mismatchMsg = resetQuota.can_reset_now
        ? `License key đang gắn với thiết bị khác. Bạn có thể tự đổi HWID sang máy này (còn ${resetQuota.remaining}/${resetQuota.limit} lần).`
        : !resetQuota.allowed
          ? `License key đang gắn với thiết bị khác. ${resetQuota.policy_message}`
          : `License key đang gắn với thiết bị khác và đã hết lượt tự đổi HWID. Lượt tiếp theo mở vào ${this.formatDateVi(resetQuota.next_reset_at)}.`;

      return this.buildResponse({
        license,
        valid: false,
        errorCode: 'HWID_MISMATCH',
        requestHwid: normalizedHwid,
        message: mismatchMsg,
        resetQuota,
        now,
      });
    }

    // 4. First activation or valid recurring check -> persist binding & heartbeat telemetry.
    const policy = LICENSE_PLAN_POLICIES[license.plan];
    const nextActivatedAt = license.activatedAt ?? now;
    let nextExpiresAt = license.expiresAt;
    if (!license.activatedAt && !nextExpiresAt) {
      const effectiveDays = license.durationDays ?? policy.defaultDurationDays;
      if (effectiveDays && effectiveDays > 0) {
        nextExpiresAt = new Date(now.getTime() + effectiveDays * MS_PER_DAY);
      }
    }

    const updated = await this.prisma.studioLicense.update({
      where: { id: license.id },
      data: {
        hwid: normalizedHwid,
        hwidBoundAt: license.hwid ? license.hwidBoundAt : now,
        activatedAt: nextActivatedAt,
        expiresAt: nextExpiresAt,
        lastVerifiedAt: now,
        lastAppVersion: dto.app_version ?? license.lastAppVersion,
        lastPlatform: dto.platform ?? license.lastPlatform,
        lastIp: clientIp ?? license.lastIp,
      },
    });

    await this.recordVerifyLog({
      licenseId: updated.id,
      licenseKeyAttempt: maskLicenseKey(normalizedKey),
      hwid: normalizedHwid,
      appVersion: dto.app_version,
      platform: dto.platform,
      ipAddress: clientIp,
      success: true,
      errorCode: 'OK',
    });

    return this.buildResponse({
      license: updated,
      valid: true,
      errorCode: 'OK',
      requestHwid: normalizedHwid,
      message: license.activatedAt
        ? `License ${policy.labelVi} đang hoạt động.`
        : `Kích hoạt ${policy.labelVi} thành công và đã gắn với thiết bị này.`,
      resetQuota,
      now,
    });
  }

  /**
   * Self-service HWID transfer enforcing plan quotas atomically inside a DB transaction:
   * - MONTHLY: forbidden (must contact support)
   * - SIX_MONTH: max 2 user resets per 180-day rolling window
   * - LIFETIME: max 1 user reset per 60-day rolling window
   */
  async resetHwidByUser(
    dto: ResetStudioLicenseHwidDto,
    clientIp: string | null,
  ): Promise<StudioLicenseVerifyResponse> {
    const normalizedKey = normalizeLicenseKey(dto.license_key);
    const newHwid = normalizeHwid(dto.new_hwid);
    const now = new Date();

    const result = await this.prisma.$transaction(async (tx) => {
      const license = await tx.studioLicense.findUnique({
        where: { licenseKey: normalizedKey },
      });

      if (!license) {
        return {
          valid: false,
          error_code: 'INVALID_KEY' as StudioLicenseErrorCode,
          plan: 'none',
          plan_label: 'Chưa kích hoạt',
          status: 'INVALID',
          key_masked: maskLicenseKey(normalizedKey),
          hwid: newHwid,
          bound_hwid_masked: null,
          activated_at: null,
          expires_at: null,
          days_remaining: null,
          message: 'License key không tồn tại.',
          hwid_reset: null,
          threads_config: null,
        };
      }

      const policy = LICENSE_PLAN_POLICIES[license.plan];
      const resetQuota = await this.loadResetQuota(license, now, tx);

      if (license.status !== StudioLicenseStatus.ACTIVE) {
        const errorCode: StudioLicenseErrorCode =
          license.status === StudioLicenseStatus.REVOKED
            ? 'REVOKED'
            : 'SUSPENDED';
        return this.buildResponse({
          license,
          valid: false,
          errorCode,
          requestHwid: newHwid,
          message: 'License key không ở trạng thái hoạt động nên không thể đổi HWID.',
          resetQuota,
          now,
        });
      }

      if (license.expiresAt && license.expiresAt.getTime() <= now.getTime()) {
        return this.buildResponse({
          license,
          valid: false,
          errorCode: 'EXPIRED',
          requestHwid: newHwid,
          message: 'License key đã hết hạn sử dụng.',
          resetQuota,
          now,
        });
      }

      // If key is already bound to this exact machine or unbound, do not waste quota.
      if (!license.hwid || license.hwid === newHwid) {
        const nextActivatedAt = license.activatedAt ?? now;
        let nextExpiresAt = license.expiresAt;
        if (!license.activatedAt && !nextExpiresAt) {
          const effectiveDays =
            license.durationDays ?? policy.defaultDurationDays;
          if (effectiveDays && effectiveDays > 0) {
            nextExpiresAt = new Date(
              now.getTime() + effectiveDays * MS_PER_DAY,
            );
          }
        }
        const bound = await tx.studioLicense.update({
          where: { id: license.id },
          data: {
            hwid: newHwid,
            hwidBoundAt: license.hwidBoundAt ?? now,
            activatedAt: nextActivatedAt,
            expiresAt: nextExpiresAt,
            lastVerifiedAt: now,
            lastAppVersion: dto.app_version ?? license.lastAppVersion,
            lastPlatform: dto.platform ?? license.lastPlatform,
            lastIp: clientIp ?? license.lastIp,
          },
        });
        return this.buildResponse({
          license: bound,
          valid: true,
          errorCode: 'OK',
          requestHwid: newHwid,
          message: 'License đã gắn sẵn với thiết bị này (không trừ lượt đổi HWID).',
          resetQuota,
          now,
        });
      }

      if (!resetQuota.allowed) {
        return this.buildResponse({
          license,
          valid: false,
          errorCode: 'RESET_NOT_ALLOWED_FOR_PLAN',
          requestHwid: newHwid,
          message: resetQuota.policy_message,
          resetQuota,
          now,
        });
      }

      if (!resetQuota.can_reset_now) {
        return this.buildResponse({
          license,
          valid: false,
          errorCode: 'RESET_QUOTA_EXCEEDED',
          requestHwid: newHwid,
          message: `Bạn đã dùng hết ${resetQuota.limit} lượt tự đổi HWID trong chu kỳ ${resetQuota.window_days} ngày. Lượt tiếp theo mở vào ${this.formatDateVi(resetQuota.next_reset_at)}.`,
          resetQuota,
          now,
        });
      }

      await tx.studioLicenseHwidResetLog.create({
        data: {
          licenseId: license.id,
          previousHwid: license.hwid,
          newHwid,
          actor: StudioHwidResetActor.USER,
          reason: dto.reason?.trim() || 'User self-service HWID transfer',
          ipAddress: clientIp,
        },
      });

      const updated = await tx.studioLicense.update({
        where: { id: license.id },
        data: {
          hwid: newHwid,
          hwidBoundAt: now,
          lastVerifiedAt: now,
          lastAppVersion: dto.app_version ?? license.lastAppVersion,
          lastPlatform: dto.platform ?? license.lastPlatform,
          lastIp: clientIp ?? license.lastIp,
        },
      });

      const updatedQuota = await this.loadResetQuota(updated, now, tx);
      return this.buildResponse({
        license: updated,
        valid: true,
        errorCode: 'OK',
        requestHwid: newHwid,
        message: `Đã chuyển License (${policy.labelVi}) sang thiết bị mới thành công! Còn ${updatedQuota.remaining}/${updatedQuota.limit} lượt đổi HWID trong chu kỳ hiện tại.`,
        resetQuota: updatedQuota,
        now,
      });
    });

    return result;
  }

  /**
   * Admin: Generate one or a batch of new license keys for MONTHLY / SIX_MONTH / LIFETIME.
   */
  async adminGenerateLicenses(dto: AdminGenerateLicensesDto) {
    const quantity = dto.quantity ?? 1;
    const policy = LICENSE_PLAN_POLICIES[dto.plan];
    const fixedExpiry = dto.expires_at ? new Date(dto.expires_at) : null;
    const durationDays = fixedExpiry
      ? null
      : (dto.duration_days ?? policy.defaultDurationDays);

    const created: StudioLicense[] = [];
    for (let i = 0; i < quantity; i += 1) {
      let key = generateFormattedLicenseKey(dto.plan);
      // Guard against improbable key collision.
      while (
        await this.prisma.studioLicense.findUnique({
          where: { licenseKey: key },
          select: { id: true },
        })
      ) {
        key = generateFormattedLicenseKey(dto.plan);
      }

      const record = await this.prisma.studioLicense.create({
        data: {
          licenseKey: key,
          plan: dto.plan,
          status: StudioLicenseStatus.ACTIVE,
          durationDays,
          expiresAt: fixedExpiry,
          customerName: dto.customer_name?.trim() || null,
          customerEmail: dto.customer_email?.trim() || null,
          note: dto.note?.trim() || null,
        },
      });
      created.push(record);
    }

    return {
      count: created.length,
      plan: dto.plan,
      licenses: created.map((item) => ({
        id: item.id,
        license_key: item.licenseKey,
        plan: item.plan,
        status: item.status,
        duration_days: item.durationDays,
        expires_at: item.expiresAt?.toISOString() ?? null,
        customer_name: item.customerName,
        customer_email: item.customerEmail,
        note: item.note,
        created_at: item.createdAt.toISOString(),
      })),
    };
  }

  /**
   * Admin: Paginated list & search across all studio licenses.
   */
  async adminListLicenses(query: AdminListLicensesQueryDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const where: Prisma.StudioLicenseWhereInput = {};

    if (query.plan) where.plan = query.plan;
    if (query.status) where.status = query.status;
    if (query.search?.trim()) {
      const term = query.search.trim();
      where.OR = [
        { licenseKey: { contains: term, mode: 'insensitive' } },
        { hwid: { contains: term, mode: 'insensitive' } },
        { customerName: { contains: term, mode: 'insensitive' } },
        { customerEmail: { contains: term, mode: 'insensitive' } },
      ];
    }

    const [totalCount, rows] = await Promise.all([
      this.prisma.studioLicense.count({ where }),
      this.prisma.studioLicense.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          _count: {
            select: {
              hwidResetLogs: true,
              verifyLogs: true,
            },
          },
        },
      }),
    ]);

    return {
      items: rows.map((row) => ({
        id: row.id,
        license_key: row.licenseKey,
        plan: row.plan,
        status: row.status,
        hwid: row.hwid,
        hwid_bound_at: row.hwidBoundAt?.toISOString() ?? null,
        activated_at: row.activatedAt?.toISOString() ?? null,
        expires_at: row.expiresAt?.toISOString() ?? null,
        duration_days: row.durationDays,
        customer_name: row.customerName,
        customer_email: row.customerEmail,
        note: row.note,
        last_verified_at: row.lastVerifiedAt?.toISOString() ?? null,
        last_app_version: row.lastAppVersion,
        last_platform: row.lastPlatform,
        reset_count: row._count.hwidResetLogs,
        verify_count: row._count.verifyLogs,
        created_at: row.createdAt.toISOString(),
      })),
      totalCount,
      currentPage: page,
      pageSize,
    };
  }

  /**
   * Support / Admin: Reset or re-bind HWID (works for all plans including MONTHLY,
   * logged as SUPPORT so it does not consume user self-service reset quota).
   */
  async adminResetHwid(dto: AdminResetHwidDto, clientIp: string | null) {
    const normalizedKey = normalizeLicenseKey(dto.license_key);
    const nextHwid = dto.new_hwid?.trim() ? normalizeHwid(dto.new_hwid) : null;
    const now = new Date();

    const updated = await this.prisma.$transaction(async (tx) => {
      const license = await tx.studioLicense.findUnique({
        where: { licenseKey: normalizedKey },
      });
      if (!license) {
        throw new NotFoundException(`License key ${normalizedKey} not found.`);
      }

      await tx.studioLicenseHwidResetLog.create({
        data: {
          licenseId: license.id,
          previousHwid: license.hwid,
          newHwid: nextHwid,
          actor: StudioHwidResetActor.SUPPORT,
          reason: dto.reason?.trim() || 'Support manual HWID reset',
          ipAddress: clientIp,
        },
      });

      return tx.studioLicense.update({
        where: { id: license.id },
        data: {
          hwid: nextHwid,
          hwidBoundAt: nextHwid ? now : null,
        },
      });
    });

    return {
      license_key: updated.licenseKey,
      plan: updated.plan,
      hwid: updated.hwid,
      hwid_bound_at: updated.hwidBoundAt?.toISOString() ?? null,
      message: nextHwid
        ? `Support đã gắn lại HWID mới (${nextHwid}) cho key.`
        : 'Support đã xóa HWID cũ. Thiết bị tiếp theo kích hoạt sẽ tự gắn HWID mới.',
    };
  }

  /**
   * Admin: Update license status (ACTIVE / SUSPENDED / REVOKED), plan, expiry, or note.
   */
  async adminUpdateLicense(licenseKey: string, dto: AdminUpdateLicenseDto) {
    const normalizedKey = normalizeLicenseKey(licenseKey);
    const existing = await this.prisma.studioLicense.findUnique({
      where: { licenseKey: normalizedKey },
    });
    if (!existing) {
      throw new NotFoundException(`License key ${normalizedKey} not found.`);
    }

    const updated = await this.prisma.studioLicense.update({
      where: { id: existing.id },
      data: {
        status: dto.status ?? existing.status,
        plan: dto.plan ?? existing.plan,
        expiresAt: dto.clear_expiry
          ? null
          : dto.expires_at
            ? new Date(dto.expires_at)
            : existing.expiresAt,
        note: dto.note !== undefined ? dto.note.trim() || null : existing.note,
      },
    });

    return {
      id: updated.id,
      license_key: updated.licenseKey,
      plan: updated.plan,
      status: updated.status,
      expires_at: updated.expiresAt?.toISOString() ?? null,
      note: updated.note,
      updated_at: updated.updatedAt.toISOString(),
    };
  }

  private async loadResetQuota(
    license: StudioLicense,
    now: Date,
    tx?: Prisma.TransactionClient,
  ): Promise<HwidResetQuotaEvaluation> {
    const policy = LICENSE_PLAN_POLICIES[license.plan];
    if (!policy.selfResetAllowed || policy.resetWindowDays <= 0) {
      return evaluateHwidResetQuota(license.plan, [], now);
    }

    const client = tx ?? this.prisma;
    const cutoff = new Date(now.getTime() - policy.resetWindowDays * MS_PER_DAY);
    const logs = await client.studioLicenseHwidResetLog.findMany({
      where: {
        licenseId: license.id,
        actor: StudioHwidResetActor.USER,
        createdAt: { gte: cutoff },
      },
      select: { createdAt: true },
      orderBy: { createdAt: 'asc' },
    });

    return evaluateHwidResetQuota(
      license.plan,
      logs.map((row) => row.createdAt),
      now,
    );
  }

  private buildResponse(params: {
    license: StudioLicense;
    valid: boolean;
    errorCode: StudioLicenseErrorCode;
    requestHwid: string;
    message: string;
    resetQuota: HwidResetQuotaEvaluation;
    now: Date;
  }): StudioLicenseVerifyResponse {
    const { license, valid, errorCode, requestHwid, message, resetQuota, now } =
      params;
    const policy = LICENSE_PLAN_POLICIES[license.plan];
    const metadataObj =
      license.metadata &&
      typeof license.metadata === 'object' &&
      !Array.isArray(license.metadata)
        ? (license.metadata as Record<string, unknown>)
        : null;
    const threadsConfig =
      metadataObj &&
      typeof metadataObj.threads_config === 'object' &&
      metadataObj.threads_config !== null &&
      !Array.isArray(metadataObj.threads_config)
        ? (metadataObj.threads_config as Record<string, unknown>)
        : null;

    return {
      valid,
      error_code: errorCode,
      plan: policy.planCode,
      plan_label: policy.labelVi,
      status: license.status,
      key_masked: maskLicenseKey(license.licenseKey),
      hwid: requestHwid,
      bound_hwid_masked: license.hwid ? maskLicenseKey(license.hwid) : null,
      activated_at: license.activatedAt?.toISOString() ?? null,
      expires_at: license.expiresAt?.toISOString() ?? null,
      days_remaining: computeDaysRemaining(license.expiresAt, now),
      message,
      hwid_reset: resetQuota,
      threads_config: threadsConfig,
    };
  }

  private async recordVerifyLog(entry: {
    licenseId: string | null;
    licenseKeyAttempt: string;
    hwid: string;
    appVersion?: string;
    platform?: string;
    ipAddress: string | null;
    success: boolean;
    errorCode: StudioLicenseErrorCode;
  }): Promise<void> {
    try {
      await this.prisma.studioLicenseVerifyLog.create({
        data: {
          licenseId: entry.licenseId,
          licenseKeyAttempt: entry.licenseKeyAttempt,
          hwid: entry.hwid,
          appVersion: entry.appVersion ?? null,
          platform: entry.platform ?? null,
          ipAddress: entry.ipAddress,
          success: entry.success,
          errorCode: entry.errorCode,
        },
      });
    } catch (err) {
      this.logger.warn(`Failed to write studio license verify log: ${err}`);
    }
  }

  private formatDateVi(iso: string | null): string {
    if (!iso) return 'thời gian tới';
    try {
      const dt = new Date(iso);
      const dd = String(dt.getDate()).padStart(2, '0');
      const mm = String(dt.getMonth() + 1).padStart(2, '0');
      const yyyy = dt.getFullYear();
      return `${dd}/${mm}/${yyyy}`;
    } catch {
      return iso;
    }
  }
}
