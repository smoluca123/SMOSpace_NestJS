import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  StudioCloudWorkspace,
  StudioHwidResetActor,
  StudioLicense,
  StudioLicenseStatus,
  StudioTeamRole,
} from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import {
  AdminGenerateLicensesDto,
  AdminListLicensesQueryDto,
  AdminResetHwidDto,
  AdminUpdateLicenseDto,
  HeartbeatStudioLicenseDto,
  ResetStudioLicenseHwidDto,
  StudioLicenseErrorCode,
  StudioLicenseVerifyResponse,
  VerifyStudioLicenseDto,
} from 'src/resources/studio-license/dto/studio-license.dto';
import {
  computeKeyHwidHash,
  evaluateHwidFactorsCloneRisk,
  loadEd25519SigningKey,
  resolvePlanEntitlements,
  signLicenseAttestation,
  signOfflineLeaseToken,
} from 'src/resources/studio-license/studio-license-crypto';
import { StudioAdminActor } from 'src/resources/studio-license/guards/studio-license-admin.guard';
import { ensureWorkspaceForLicense } from 'src/resources/studio-license/guards/studio-license-auth.guard';
import {
  computeDaysRemaining,
  evaluateAdminHwidResetQuota,
  evaluateHwidResetQuota,
  gbToBytesBigInt,
  generateFormattedLicenseKey,
  HwidResetQuotaEvaluation,
  isTeamPlan,
  LICENSE_PLAN_POLICIES,
  maskLicenseKey,
  normalizeHwid,
  normalizeLicenseKey,
} from 'src/resources/studio-license/studio-license.policy';

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const CONCURRENT_SESSION_WINDOW_MS = 20 * 60 * 1000;

interface StoredSecurityMetadata {
  hwid_v2?: string | null;
  hwid_factors?: Record<string, string> | null;
  active_session?: {
    session_id: string;
    hwid_v2?: string | null;
    ip?: string | null;
    last_seen_at: string;
  } | null;
}

@Injectable()
export class StudioLicenseService {
  private readonly logger = new Logger(StudioLicenseService.name);
  private readonly signingKey = loadEd25519SigningKey();

  constructor(private readonly prisma: PrismaService) {
    if (this.signingKey) {
      this.logger.log(
        'Studio License Ed25519 asymmetric attestation & 24h offline lease signing ENABLED.',
      );
    } else {
      this.logger.warn(
        'STUDIO_LICENSE_ED25519_PRIVATE_KEY is not set — responses will be unsigned until configured.',
      );
    }
  }

  private readSecurityMeta(rawMeta: unknown): StoredSecurityMetadata {
    if (!rawMeta || typeof rawMeta !== 'object' || Array.isArray(rawMeta)) {
      return {};
    }
    const sec = (rawMeta as Record<string, unknown>).security;
    if (!sec || typeof sec !== 'object' || Array.isArray(sec)) {
      return {};
    }
    return sec as StoredSecurityMetadata;
  }

  private sanitizeHwidFactors(
    raw: Record<string, string> | undefined,
  ): Record<string, string> | null {
    if (!raw || typeof raw !== 'object') return null;
    const out: Record<string, string> = {};
    for (const key of ['guid', 'board', 'cpu', 'disk']) {
      const val = raw[key];
      if (typeof val === 'string' && /^[0-9a-f]{8,64}$/i.test(val.trim())) {
        out[key] = val.trim().toLowerCase();
      }
    }
    return Object.keys(out).length > 0 ? out : null;
  }

  private mergeSecurityMeta(
    rawMeta: unknown,
    patch: Partial<StoredSecurityMetadata>,
  ): Prisma.InputJsonValue {
    const base: Record<string, unknown> =
      rawMeta && typeof rawMeta === 'object' && !Array.isArray(rawMeta)
        ? { ...(rawMeta as Record<string, unknown>) }
        : {};
    const prevSec = this.readSecurityMeta(rawMeta);
    base.security = { ...prevSec, ...patch };
    return base as Prisma.InputJsonValue;
  }

  private buildNotFoundResponse(
    normalizedKey: string,
    hwid: string,
    message: string,
    nonce?: string,
    hwidV2?: string | null,
    now: Date = new Date(),
  ): StudioLicenseVerifyResponse {
    const { attestation, signature } = signLicenseAttestation(this.signingKey, {
      v: 1,
      valid: false,
      error_code: 'INVALID_KEY',
      key_hash: computeKeyHwidHash(normalizedKey, hwid),
      hwid,
      hwid_v2: hwidV2?.trim() || null,
      nonce: (nonce || '').trim(),
      plan: 'none',
      status: 'INVALID',
      is_admin: false,
      team_role: 'none',
      expires_at: null,
      server_time_utc: now.toISOString(),
      entitlements: null,
    });
    return {
      valid: false,
      error_code: 'INVALID_KEY',
      plan: 'none',
      plan_label: 'Chưa kích hoạt',
      status: 'INVALID',
      key_masked: maskLicenseKey(normalizedKey),
      hwid,
      bound_hwid_masked: null,
      activated_at: null,
      expires_at: null,
      days_remaining: null,
      message,
      hwid_reset: null,
      threads_config: null,
      is_admin: false,
      team_role: 'none',
      workspace_id: null,
      workspace_name: null,
      max_seats: 1,
      used_seats: 1,
      cloud_storage_limit_bytes: 0,
      cloud_storage_used_bytes: 0,
      member_label: null,
      parent_license_masked: null,
      server_time_utc: now.toISOString(),
      entitlements: null,
      attestation,
      signature,
      offline_lease_token: null,
    };
  }

  private async countUsedSeats(
    ownerLicenseId: string,
    client: PrismaService | Prisma.TransactionClient = this.prisma,
  ): Promise<number> {
    const activeMembers = await client.studioLicense.count({
      where: {
        parentLicenseId: ownerLicenseId,
        teamRole: StudioTeamRole.MEMBER,
        status: { not: StudioLicenseStatus.REVOKED },
      },
    });
    return 1 + activeMembers;
  }

  /**
   * Verify a Threads Studio license key against the requesting machine's HWID.
   * - Admin licenses (`isAdmin = true`) bypass HWID binding and work on any machine.
   * - Team MEMBER licenses inherit active status and expiry from their parent Owner license.
   * - Lazily provisions a Cloud Workspace upon valid verification.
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

      return this.buildNotFoundResponse(
        normalizedKey,
        normalizedHwid,
        'License key không tồn tại. Vui lòng kiểm tra lại.',
        dto.nonce,
        dto.hwid_v2,
        now,
      );
    }

    const parentLicense =
      license.teamRole === StudioTeamRole.MEMBER && license.parentLicenseId
        ? await this.prisma.studioLicense.findUnique({
            where: { id: license.parentLicenseId },
          })
        : null;

    const resetQuota = await this.loadResetQuota(license, now);
    const ownerForMeta = parentLicense ?? license;
    const existingWorkspace = await this.prisma.studioCloudWorkspace.findUnique(
      { where: { ownerLicenseId: ownerForMeta.id } },
    );
    const existingUsedSeats = await this.countUsedSeats(ownerForMeta.id);

    // 1. Check administrative revocation / suspension first.
    if (license.status !== StudioLicenseStatus.ACTIVE) {
      const errorCode: StudioLicenseErrorCode =
        license.status === StudioLicenseStatus.REVOKED
          ? 'REVOKED'
          : 'SUSPENDED';
      const message =
        errorCode === 'REVOKED'
          ? 'License key đã bị thu hồi. Vui lòng liên hệ Support hoặc Chủ Team.'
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
        parentLicense,
        workspace: existingWorkspace,
        usedSeats: existingUsedSeats,
        valid: false,
        errorCode,
        requestHwid: normalizedHwid,
        message,
        resetQuota,
        now,
        nonce: dto.nonce,
        hwidV2: dto.hwid_v2,
      });
    }

    // 1b. If Team MEMBER, verify parent Owner license is active and not expired.
    if (license.teamRole === StudioTeamRole.MEMBER) {
      const parentExpired =
        parentLicense?.expiresAt &&
        parentLicense.expiresAt.getTime() <= now.getTime();
      if (
        !parentLicense ||
        parentLicense.status !== StudioLicenseStatus.ACTIVE ||
        parentExpired
      ) {
        await this.recordVerifyLog({
          licenseId: license.id,
          licenseKeyAttempt: maskLicenseKey(normalizedKey),
          hwid: normalizedHwid,
          appVersion: dto.app_version,
          platform: dto.platform,
          ipAddress: clientIp,
          success: false,
          errorCode: 'PARENT_LICENSE_INACTIVE',
        });

        return this.buildResponse({
          license,
          parentLicense,
          workspace: existingWorkspace,
          usedSeats: existingUsedSeats,
          valid: false,
          errorCode: 'PARENT_LICENSE_INACTIVE',
          requestHwid: normalizedHwid,
          message:
            'License gói Team gốc đã hết hạn hoặc bị tạm khóa. Vui lòng liên hệ Chủ Team.',
          resetQuota,
          now,
          nonce: dto.nonce,
          hwidV2: dto.hwid_v2,
        });
      }
    }

    // 2. Check expiration (inheriting parent expiry for Team MEMBER keys).
    const effectiveExpiresAt =
      license.teamRole === StudioTeamRole.MEMBER && parentLicense
        ? (parentLicense.expiresAt ?? license.expiresAt)
        : license.expiresAt;

    if (effectiveExpiresAt && effectiveExpiresAt.getTime() <= now.getTime()) {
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
        parentLicense,
        workspace: existingWorkspace,
        usedSeats: existingUsedSeats,
        valid: false,
        errorCode: 'EXPIRED',
        requestHwid: normalizedHwid,
        message:
          'License key đã hết hạn sử dụng. Vui lòng gia hạn để tiếp tục.',
        resetQuota,
        now,
        nonce: dto.nonce,
        hwidV2: dto.hwid_v2,
      });
    }

    // 3. Enforce HWID binding + multi-factor HWID v2 clone detection for non-admin licenses.
    const storedSecMeta = this.readSecurityMeta(license.metadata);
    const incomingFactors = this.sanitizeHwidFactors(dto.hwid_factors);
    const cloneCheck =
      !license.isAdmin && license.hwid && license.hwid === normalizedHwid
        ? evaluateHwidFactorsCloneRisk(storedSecMeta.hwid_factors, incomingFactors)
        : { suspiciousClone: false, matchedHardwareFactors: 0, comparedHardwareFactors: 0 };

    if (
      !license.isAdmin &&
      license.hwid &&
      (license.hwid !== normalizedHwid || cloneCheck.suspiciousClone)
    ) {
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

      const mismatchMsg = cloneCheck.suspiciousClone
        ? 'Phát hiện dấu hiệu sao chép HWID từ máy tính khác. Vui lòng sử dụng chức năng Đổi thiết bị (HWID Reset) chính thức.'
        : resetQuota.can_reset_now
          ? `License key đang gắn với thiết bị khác. Bạn có thể tự đổi HWID sang máy này (còn ${resetQuota.remaining}/${resetQuota.limit} lần).`
          : !resetQuota.allowed
            ? `License key đang gắn với thiết bị khác. ${resetQuota.policy_message}`
            : `License key đang gắn với thiết bị khác và đã hết lượt tự đổi HWID. Lượt tiếp theo mở vào ${this.formatDateVi(resetQuota.next_reset_at)}.`;

      return this.buildResponse({
        license,
        parentLicense,
        workspace: existingWorkspace,
        usedSeats: existingUsedSeats,
        valid: false,
        errorCode: 'HWID_MISMATCH',
        requestHwid: normalizedHwid,
        message: mismatchMsg,
        resetQuota,
        now,
        nonce: dto.nonce,
        hwidV2: dto.hwid_v2,
      });
    }

    // 4. First activation or valid recurring check -> persist telemetry & ensure Cloud Workspace.
    const policy = LICENSE_PLAN_POLICIES[license.plan];
    const nextActivatedAt = license.activatedAt ?? now;
    let nextExpiresAt = effectiveExpiresAt;
    if (
      !license.activatedAt &&
      !nextExpiresAt &&
      license.teamRole !== StudioTeamRole.MEMBER
    ) {
      const metaObj =
        license.metadata &&
        typeof license.metadata === 'object' &&
        !Array.isArray(license.metadata)
          ? (license.metadata as Record<string, unknown>)
          : null;
      const effectiveDays = metaObj?.no_expiry
        ? null
        : (license.durationDays ?? policy.defaultDurationDays);
      if (effectiveDays && effectiveDays > 0) {
        nextExpiresAt = new Date(now.getTime() + effectiveDays * MS_PER_DAY);
      }
    }

    const nextMeta =
      !license.isAdmin && (dto.hwid_v2 || incomingFactors || dto.session_id)
        ? this.mergeSecurityMeta(license.metadata, {
            ...(dto.hwid_v2?.trim() && !storedSecMeta.hwid_v2
              ? { hwid_v2: dto.hwid_v2.trim() }
              : {}),
            ...(incomingFactors && !storedSecMeta.hwid_factors
              ? { hwid_factors: incomingFactors }
              : {}),
            ...(dto.session_id?.trim()
              ? {
                  active_session: {
                    session_id: dto.session_id.trim(),
                    hwid_v2: dto.hwid_v2?.trim() || storedSecMeta.hwid_v2 || null,
                    ip: clientIp,
                    last_seen_at: now.toISOString(),
                  },
                }
              : {}),
          })
        : undefined;

    const updated = await this.prisma.studioLicense.update({
      where: { id: license.id },
      data: {
        // Admin keys never lock to a single HWID so they run on unlimited devices.
        hwid: license.isAdmin ? license.hwid : normalizedHwid,
        hwidBoundAt: license.isAdmin
          ? license.hwidBoundAt
          : license.hwid
            ? license.hwidBoundAt
            : now,
        activatedAt: nextActivatedAt,
        expiresAt: nextExpiresAt,
        lastVerifiedAt: now,
        lastAppVersion: dto.app_version ?? license.lastAppVersion,
        lastPlatform: dto.platform ?? license.lastPlatform,
        lastIp: clientIp ?? license.lastIp,
        ...(nextMeta !== undefined ? { metadata: nextMeta } : {}),
      },
    });

    const workspace = await ensureWorkspaceForLicense(
      this.prisma,
      updated,
      parentLicense,
    );
    const usedSeats = await this.countUsedSeats(ownerForMeta.id);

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

    const okMessage = updated.isAdmin
      ? `License Admin (${policy.labelVi}) đang hoạt động (không giới hạn thiết bị).`
      : license.activatedAt
        ? `License ${policy.labelVi} đang hoạt động.`
        : `Kích hoạt ${policy.labelVi} thành công và đã gắn với thiết bị này.`;

    return this.buildResponse({
      license: updated,
      parentLicense,
      workspace,
      usedSeats,
      valid: true,
      errorCode: 'OK',
      requestHwid: normalizedHwid,
      message: okMessage,
      resetQuota,
      now,
      nonce: dto.nonce,
      hwidV2: dto.hwid_v2,
    });
  }

  /**
   * Periodic session heartbeat: detects revoked/expired keys & concurrent multi-PC key sharing,
   * and returns a refreshed Ed25519-signed 24h offline grace lease.
   */
  async heartbeatLicense(
    dto: HeartbeatStudioLicenseDto,
    clientIp: string | null,
  ): Promise<StudioLicenseVerifyResponse> {
    const normalizedKey = normalizeLicenseKey(dto.license_key);
    const normalizedHwid = normalizeHwid(dto.hwid);
    const sessionId = dto.session_id.trim();
    const now = new Date();

    const license = await this.prisma.studioLicense.findUnique({
      where: { licenseKey: normalizedKey },
    });
    if (!license) {
      return this.buildNotFoundResponse(
        normalizedKey,
        normalizedHwid,
        'License key không tồn tại.',
        dto.nonce,
        dto.hwid_v2,
        now,
      );
    }

    const parentLicense =
      license.teamRole === StudioTeamRole.MEMBER && license.parentLicenseId
        ? await this.prisma.studioLicense.findUnique({
            where: { id: license.parentLicenseId },
          })
        : null;
    const ownerForMeta = parentLicense ?? license;
    const workspace = await this.prisma.studioCloudWorkspace.findUnique({
      where: { ownerLicenseId: ownerForMeta.id },
    });
    const usedSeats = await this.countUsedSeats(ownerForMeta.id);
    const resetQuota = await this.loadResetQuota(license, now);

    if (license.status !== StudioLicenseStatus.ACTIVE) {
      const errorCode: StudioLicenseErrorCode =
        license.status === StudioLicenseStatus.REVOKED ? 'REVOKED' : 'SUSPENDED';
      return this.buildResponse({
        license,
        parentLicense,
        workspace,
        usedSeats,
        valid: false,
        errorCode,
        requestHwid: normalizedHwid,
        message: 'License key đã bị thu hồi hoặc tạm khóa.',
        resetQuota,
        now,
        nonce: dto.nonce,
        hwidV2: dto.hwid_v2,
      });
    }

    if (license.teamRole === StudioTeamRole.MEMBER) {
      const parentExpired =
        parentLicense?.expiresAt &&
        parentLicense.expiresAt.getTime() <= now.getTime();
      if (
        !parentLicense ||
        parentLicense.status !== StudioLicenseStatus.ACTIVE ||
        parentExpired
      ) {
        return this.buildResponse({
          license,
          parentLicense,
          workspace,
          usedSeats,
          valid: false,
          errorCode: 'PARENT_LICENSE_INACTIVE',
          requestHwid: normalizedHwid,
          message: 'License gói Team gốc đã hết hạn hoặc bị khóa.',
          resetQuota,
          now,
          nonce: dto.nonce,
          hwidV2: dto.hwid_v2,
        });
      }
    }

    const effectiveExpiresAt =
      license.teamRole === StudioTeamRole.MEMBER && parentLicense
        ? (parentLicense.expiresAt ?? license.expiresAt)
        : license.expiresAt;
    if (effectiveExpiresAt && effectiveExpiresAt.getTime() <= now.getTime()) {
      return this.buildResponse({
        license,
        parentLicense,
        workspace,
        usedSeats,
        valid: false,
        errorCode: 'EXPIRED',
        requestHwid: normalizedHwid,
        message: 'License key đã hết hạn sử dụng.',
        resetQuota,
        now,
        nonce: dto.nonce,
        hwidV2: dto.hwid_v2,
      });
    }

    if (!license.isAdmin && license.hwid && license.hwid !== normalizedHwid) {
      return this.buildResponse({
        license,
        parentLicense,
        workspace,
        usedSeats,
        valid: false,
        errorCode: 'HWID_MISMATCH',
        requestHwid: normalizedHwid,
        message: 'License key đang gắn với thiết bị khác.',
        resetQuota,
        now,
        nonce: dto.nonce,
        hwidV2: dto.hwid_v2,
      });
    }

    // Detect concurrent active sessions on different physical machines / IPs for non-admin keys.
    const secMeta = this.readSecurityMeta(license.metadata);
    if (!license.isAdmin && secMeta.active_session) {
      const prev = secMeta.active_session;
      const prevSeenMs = Date.parse(prev.last_seen_at);
      const isRecentOtherSession =
        prev.session_id !== sessionId &&
        Number.isFinite(prevSeenMs) &&
        now.getTime() - prevSeenMs < CONCURRENT_SESSION_WINDOW_MS;
      const distinctDevice =
        (dto.hwid_v2?.trim() &&
          prev.hwid_v2 &&
          dto.hwid_v2.trim() !== prev.hwid_v2) ||
        (clientIp && prev.ip && clientIp !== prev.ip);
      if (isRecentOtherSession && distinctDevice) {
        await this.recordVerifyLog({
          licenseId: license.id,
          licenseKeyAttempt: maskLicenseKey(normalizedKey),
          hwid: normalizedHwid,
          appVersion: dto.app_version,
          platform: dto.platform,
          ipAddress: clientIp,
          success: false,
          errorCode: 'CONCURRENT_SESSION',
        });
        return this.buildResponse({
          license,
          parentLicense,
          workspace,
          usedSeats,
          valid: false,
          errorCode: 'CONCURRENT_SESSION',
          requestHwid: normalizedHwid,
          message:
            'Phát hiện License đang được sử dụng song song trên thiết bị khác. Phiên hiện tại đã bị ngắt.',
          resetQuota,
          now,
          nonce: dto.nonce,
          hwidV2: dto.hwid_v2,
        });
      }
    }

    const updated = await this.prisma.studioLicense.update({
      where: { id: license.id },
      data: {
        lastVerifiedAt: now,
        lastIp: clientIp ?? license.lastIp,
        ...(!license.isAdmin
          ? {
              metadata: this.mergeSecurityMeta(license.metadata, {
                active_session: {
                  session_id: sessionId,
                  hwid_v2: dto.hwid_v2?.trim() || secMeta.hwid_v2 || null,
                  ip: clientIp,
                  last_seen_at: now.toISOString(),
                },
              }),
            }
          : {}),
      },
    });

    return this.buildResponse({
      license: updated,
      parentLicense,
      workspace,
      usedSeats,
      valid: true,
      errorCode: 'OK',
      requestHwid: normalizedHwid,
      message: 'Phiên bản quyền hợp lệ.',
      resetQuota,
      now,
      nonce: dto.nonce,
      hwidV2: dto.hwid_v2,
    });
  }

  /**
   * Self-service HWID transfer enforcing plan quotas atomically inside a DB transaction.
   * Admin licenses bypass limits and never consume quota.
   */
  async resetHwidByUser(
    dto: ResetStudioLicenseHwidDto,
    clientIp: string | null,
  ): Promise<StudioLicenseVerifyResponse> {
    const normalizedKey = normalizeLicenseKey(dto.license_key);
    const newHwid = normalizeHwid(dto.new_hwid);
    const now = new Date();

    return this.prisma.$transaction(async (tx) => {
      const license = await tx.studioLicense.findUnique({
        where: { licenseKey: normalizedKey },
      });

      if (!license) {
        return this.buildNotFoundResponse(
          normalizedKey,
          newHwid,
          'License key không tồn tại.',
          dto.nonce,
          dto.hwid_v2,
          now,
        );
      }

      const parentLicense =
        license.teamRole === StudioTeamRole.MEMBER && license.parentLicenseId
          ? await tx.studioLicense.findUnique({
              where: { id: license.parentLicenseId },
            })
          : null;
      const ownerForMeta = parentLicense ?? license;
      const existingWorkspace = await tx.studioCloudWorkspace.findUnique({
        where: { ownerLicenseId: ownerForMeta.id },
      });
      const usedSeats = await this.countUsedSeats(ownerForMeta.id, tx);

      const policy = LICENSE_PLAN_POLICIES[license.plan];
      const resetQuota = await this.loadResetQuota(license, now, tx);

      if (license.status !== StudioLicenseStatus.ACTIVE) {
        const errorCode: StudioLicenseErrorCode =
          license.status === StudioLicenseStatus.REVOKED
            ? 'REVOKED'
            : 'SUSPENDED';
        return this.buildResponse({
          license,
          parentLicense,
          workspace: existingWorkspace,
          usedSeats,
          valid: false,
          errorCode,
          requestHwid: newHwid,
          message:
            'License key không ở trạng thái hoạt động nên không thể đổi HWID.',
          resetQuota,
          now,
          nonce: dto.nonce,
          hwidV2: dto.hwid_v2,
        });
      }

      if (license.teamRole === StudioTeamRole.MEMBER) {
        const parentExpired =
          parentLicense?.expiresAt &&
          parentLicense.expiresAt.getTime() <= now.getTime();
        if (
          !parentLicense ||
          parentLicense.status !== StudioLicenseStatus.ACTIVE ||
          parentExpired
        ) {
          return this.buildResponse({
            license,
            parentLicense,
            workspace: existingWorkspace,
            usedSeats,
            valid: false,
            errorCode: 'PARENT_LICENSE_INACTIVE',
            requestHwid: newHwid,
            message:
              'License gói Team gốc đã hết hạn hoặc bị khóa nên không thể đổi HWID.',
            resetQuota,
            now,
            nonce: dto.nonce,
            hwidV2: dto.hwid_v2,
          });
        }
      }

      const effectiveExpiresAt =
        license.teamRole === StudioTeamRole.MEMBER && parentLicense
          ? (parentLicense.expiresAt ?? license.expiresAt)
          : license.expiresAt;

      if (effectiveExpiresAt && effectiveExpiresAt.getTime() <= now.getTime()) {
        return this.buildResponse({
          license,
          parentLicense,
          workspace: existingWorkspace,
          usedSeats,
          valid: false,
          errorCode: 'EXPIRED',
          requestHwid: newHwid,
          message: 'License key đã hết hạn sử dụng.',
          resetQuota,
          now,
          nonce: dto.nonce,
          hwidV2: dto.hwid_v2,
        });
      }

      // Admin license: unlimited devices, never burns quota or locks HWID.
      if (license.isAdmin) {
        const updated = await tx.studioLicense.update({
          where: { id: license.id },
          data: {
            activatedAt: license.activatedAt ?? now,
            lastVerifiedAt: now,
            lastAppVersion: dto.app_version ?? license.lastAppVersion,
            lastPlatform: dto.platform ?? license.lastPlatform,
            lastIp: clientIp ?? license.lastIp,
          },
        });
        const workspace = await ensureWorkspaceForLicense(
          tx,
          updated,
          parentLicense,
        );
        return this.buildResponse({
          license: updated,
          parentLicense,
          workspace,
          usedSeats,
          valid: true,
          errorCode: 'OK',
          requestHwid: newHwid,
          message:
            'License Admin không bị khóa HWID và có thể sử dụng trên mọi thiết bị.',
          resetQuota: evaluateAdminHwidResetQuota(),
          now,
          nonce: dto.nonce,
          hwidV2: dto.hwid_v2,
        });
      }

      // If key is already bound to this exact machine or unbound, do not waste quota.
      if (!license.hwid || license.hwid === newHwid) {
        const nextActivatedAt = license.activatedAt ?? now;
        let nextExpiresAt = effectiveExpiresAt;
        if (
          !license.activatedAt &&
          !nextExpiresAt &&
          license.teamRole !== StudioTeamRole.MEMBER
        ) {
          const metaObj =
            license.metadata &&
            typeof license.metadata === 'object' &&
            !Array.isArray(license.metadata)
              ? (license.metadata as Record<string, unknown>)
              : null;
          const effectiveDays = metaObj?.no_expiry
            ? null
            : (license.durationDays ?? policy.defaultDurationDays);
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
        const workspace = await ensureWorkspaceForLicense(
          tx,
          bound,
          parentLicense,
        );
        return this.buildResponse({
          license: bound,
          parentLicense,
          workspace,
          usedSeats,
          valid: true,
          errorCode: 'OK',
          requestHwid: newHwid,
          message:
            'License đã gắn sẵn với thiết bị này (không trừ lượt đổi HWID).',
          resetQuota,
          now,
          nonce: dto.nonce,
          hwidV2: dto.hwid_v2,
        });
      }

      if (!resetQuota.allowed) {
        return this.buildResponse({
          license,
          parentLicense,
          workspace: existingWorkspace,
          usedSeats,
          valid: false,
          errorCode: 'RESET_NOT_ALLOWED_FOR_PLAN',
          requestHwid: newHwid,
          message: resetQuota.policy_message,
          resetQuota,
          now,
          nonce: dto.nonce,
          hwidV2: dto.hwid_v2,
        });
      }

      if (!resetQuota.can_reset_now) {
        return this.buildResponse({
          license,
          parentLicense,
          workspace: existingWorkspace,
          usedSeats,
          valid: false,
          errorCode: 'RESET_QUOTA_EXCEEDED',
          requestHwid: newHwid,
          message: `Bạn đã dùng hết ${resetQuota.limit} lượt tự đổi HWID trong chu kỳ ${resetQuota.window_days} ngày. Lượt tiếp theo mở vào ${this.formatDateVi(resetQuota.next_reset_at)}.`,
          resetQuota,
          now,
          nonce: dto.nonce,
          hwidV2: dto.hwid_v2,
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

      const incomingFactors = this.sanitizeHwidFactors(dto.hwid_factors);
      const updated = await tx.studioLicense.update({
        where: { id: license.id },
        data: {
          hwid: newHwid,
          hwidBoundAt: now,
          lastVerifiedAt: now,
          lastAppVersion: dto.app_version ?? license.lastAppVersion,
          lastPlatform: dto.platform ?? license.lastPlatform,
          lastIp: clientIp ?? license.lastIp,
          metadata: this.mergeSecurityMeta(license.metadata, {
            hwid_v2: dto.hwid_v2?.trim() || null,
            hwid_factors: incomingFactors,
            active_session: dto.session_id?.trim()
              ? {
                  session_id: dto.session_id.trim(),
                  hwid_v2: dto.hwid_v2?.trim() || null,
                  ip: clientIp,
                  last_seen_at: now.toISOString(),
                }
              : null,
          }),
        },
      });

      const workspace = await ensureWorkspaceForLicense(
        tx,
        updated,
        parentLicense,
      );
      const updatedQuota = await this.loadResetQuota(updated, now, tx);
      return this.buildResponse({
        license: updated,
        parentLicense,
        workspace,
        usedSeats,
        valid: true,
        errorCode: 'OK',
        requestHwid: newHwid,
        message: `Đã chuyển License (${policy.labelVi}) sang thiết bị mới thành công! Còn ${updatedQuota.remaining}/${updatedQuota.limit} lượt đổi HWID trong chu kỳ hiện tại.`,
        resetQuota: updatedQuota,
        now,
        nonce: dto.nonce,
        hwidV2: dto.hwid_v2,
      });
    });
  }

  /**
   * Admin: Generate one or a batch of license keys (including TEAM, ENTERPRISE, and Admin keys)
   * and initialize each key's dedicated Cloud Workspace.
   */
  async adminGenerateLicenses(dto: AdminGenerateLicensesDto) {
    const quantity = dto.quantity ?? 1;
    const policy = LICENSE_PLAN_POLICIES[dto.plan];
    const isAdmin = Boolean(dto.is_admin);
    const fixedExpiry = dto.expires_at ? new Date(dto.expires_at) : null;
    const explicitNoExpiry = !fixedExpiry && dto.duration_days === null;
    const durationDays =
      fixedExpiry || explicitNoExpiry
        ? null
        : (dto.duration_days ?? policy.defaultDurationDays);
    const initialMetadata: Prisma.InputJsonValue | undefined =
      explicitNoExpiry && policy.defaultDurationDays !== null
        ? ({ no_expiry: true } as Prisma.InputJsonValue)
        : undefined;
    const teamPackage = isTeamPlan(dto.plan);
    const maxSeats = teamPackage
      ? Math.max(2, dto.max_seats ?? policy.defaultSeats)
      : Math.max(1, dto.max_seats ?? 1);
    const teamRole =
      teamPackage || maxSeats > 1 ? StudioTeamRole.OWNER : StudioTeamRole.NONE;
    const storageLimitBytes =
      dto.cloud_storage_limit_gb !== undefined
        ? gbToBytesBigInt(dto.cloud_storage_limit_gb)
        : policy.defaultStorageBytes;

    const created: Array<{
      license: StudioLicense;
      workspace: StudioCloudWorkspace;
    }> = [];

    for (let i = 0; i < quantity; i += 1) {
      let key = generateFormattedLicenseKey(dto.plan, isAdmin);
      while (
        await this.prisma.studioLicense.findUnique({
          where: { licenseKey: key },
          select: { id: true },
        })
      ) {
        key = generateFormattedLicenseKey(dto.plan, isAdmin);
      }

      const item = await this.prisma.$transaction(async (tx) => {
        const record = await tx.studioLicense.create({
          data: {
            licenseKey: key,
            plan: dto.plan,
            status: StudioLicenseStatus.ACTIVE,
            isAdmin,
            teamRole,
            maxSeats,
            cloudStorageLimitBytes: storageLimitBytes,
            durationDays,
            expiresAt: fixedExpiry,
            customerName: dto.customer_name?.trim() || null,
            customerEmail: dto.customer_email?.trim() || null,
            note: dto.note?.trim() || null,
            ...(initialMetadata !== undefined
              ? { metadata: initialMetadata }
              : {}),
          },
        });

        const wsName =
          dto.workspace_name?.trim() ||
          (dto.customer_name?.trim()
            ? `${dto.customer_name.trim()} Workspace`
            : `Workspace ${maskLicenseKey(record.licenseKey)}`);

        const workspace = await tx.studioCloudWorkspace.create({
          data: {
            name:
              quantity > 1 && dto.workspace_name?.trim()
                ? `${wsName} #${i + 1}`
                : wsName,
            ownerLicenseId: record.id,
            storageLimitBytes,
            storageUsedBytes: BigInt(0),
            maxSeats,
          },
        });

        const linked = await tx.studioLicense.update({
          where: { id: record.id },
          data: { workspaceId: workspace.id },
        });

        return { license: linked, workspace };
      });

      created.push(item);
    }

    return {
      count: created.length,
      plan: dto.plan,
      licenses: created.map(({ license, workspace }) => ({
        id: license.id,
        license_key: license.licenseKey,
        plan: license.plan,
        status: license.status,
        is_admin: license.isAdmin,
        team_role: license.teamRole,
        max_seats: license.maxSeats,
        cloud_storage_limit_bytes: Number(license.cloudStorageLimitBytes),
        workspace_id: workspace.id,
        workspace_name: workspace.name,
        duration_days: license.durationDays,
        expires_at: license.expiresAt?.toISOString() ?? null,
        customer_name: license.customerName,
        customer_email: license.customerEmail,
        note: license.note,
        created_at: license.createdAt.toISOString(),
      })),
    };
  }

  /**
   * Admin: Paginated list & multi-facet search across all studio licenses.
   */
  async adminListLicenses(query: AdminListLicensesQueryDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 25;
    const where: Prisma.StudioLicenseWhereInput = {};

    if (query.plan) where.plan = query.plan;
    if (query.status) where.status = query.status;
    if (query.team_role) where.teamRole = query.team_role;
    if (query.workspace_id?.trim())
      where.workspaceId = query.workspace_id.trim();
    if (query.is_admin === 'true') where.isAdmin = true;
    else if (query.is_admin === 'false') where.isAdmin = false;

    if (query.search?.trim()) {
      const term = query.search.trim();
      where.OR = [
        { licenseKey: { contains: term, mode: 'insensitive' } },
        { hwid: { contains: term, mode: 'insensitive' } },
        { customerName: { contains: term, mode: 'insensitive' } },
        { customerEmail: { contains: term, mode: 'insensitive' } },
        { memberLabel: { contains: term, mode: 'insensitive' } },
        { note: { contains: term, mode: 'insensitive' } },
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
          workspace: {
            select: {
              id: true,
              name: true,
              storageLimitBytes: true,
              storageUsedBytes: true,
              maxSeats: true,
            },
          },
          _count: {
            select: {
              hwidResetLogs: true,
              verifyLogs: true,
            },
          },
        },
      }),
    ]);

    // Count active (non-REVOKED) members for every owner license in this page in a single groupBy query.
    const ownerIds = rows
      .filter((r) => r.teamRole === StudioTeamRole.OWNER || r.maxSeats > 1)
      .map((r) => r.id);
    const seatCounts = new Map<string, number>();
    if (ownerIds.length > 0) {
      const grouped = await this.prisma.studioLicense.groupBy({
        by: ['parentLicenseId'],
        where: {
          parentLicenseId: { in: ownerIds },
          teamRole: StudioTeamRole.MEMBER,
          status: { not: StudioLicenseStatus.REVOKED },
        },
        _count: { id: true },
      });
      for (const g of grouped) {
        if (g.parentLicenseId) {
          seatCounts.set(g.parentLicenseId, g._count.id);
        }
      }
    }

    return {
      items: rows.map((row) => {
        const isOwner =
          row.teamRole === StudioTeamRole.OWNER || row.maxSeats > 1;
        const usedSeats = isOwner ? 1 + (seatCounts.get(row.id) ?? 0) : 1;
        const limitBytes = row.workspace
          ? row.workspace.storageLimitBytes
          : row.cloudStorageLimitBytes;
        const usedBytes = row.workspace
          ? row.workspace.storageUsedBytes
          : BigInt(0);

        return {
          id: row.id,
          license_key: row.licenseKey,
          plan: row.plan,
          status: row.status,
          is_admin: row.isAdmin,
          team_role: row.teamRole,
          max_seats: row.workspace ? row.workspace.maxSeats : row.maxSeats,
          used_seats: usedSeats,
          cloud_storage_limit_bytes: Number(limitBytes),
          cloud_storage_used_bytes: Number(usedBytes),
          workspace_id: row.workspaceId,
          member_label: row.memberLabel,
          hwid: row.hwid,
          hwid_bound_at: row.hwidBoundAt?.toISOString() ?? null,
          activated_at: row.activatedAt?.toISOString() ?? null,
          expires_at: row.expiresAt?.toISOString() ?? null,
          duration_days: row.durationDays,
          customer_name: row.customerName,
          customer_email: row.customerEmail,
          note: row.note,
          metadata:
            row.metadata && typeof row.metadata === 'object'
              ? (row.metadata as Record<string, unknown>)
              : null,
          last_verified_at: row.lastVerifiedAt?.toISOString() ?? null,
          last_app_version: row.lastAppVersion,
          last_platform: row.lastPlatform,
          reset_count: row._count.hwidResetLogs,
          verify_count: row._count.verifyLogs,
          created_at: row.createdAt.toISOString(),
        };
      }),
      total: totalCount,
      totalCount,
      currentPage: page,
      pageSize,
      totalPage: Math.max(1, Math.ceil(totalCount / pageSize)),
      total_pages: Math.max(1, Math.ceil(totalCount / pageSize)),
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
          metadata: this.mergeSecurityMeta(license.metadata, {
            hwid_v2: null,
            hwid_factors: null,
            active_session: null,
          }),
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
   * Admin: Update status, plan, admin flag, seats, cloud storage quota, expiry, customer info,
   * or dynamic threads_config. Enforces self-protection so an Admin cannot lock themselves out.
   */
  async adminUpdateLicense(
    licenseKey: string,
    dto: AdminUpdateLicenseDto,
    actor?: StudioAdminActor,
  ) {
    const normalizedKey = normalizeLicenseKey(licenseKey);
    const existing = await this.prisma.studioLicense.findUnique({
      where: { licenseKey: normalizedKey },
    });
    if (!existing) {
      throw new NotFoundException(`License key ${normalizedKey} not found.`);
    }

    // Self-protection: prevent an Admin authenticated via license key from revoking/demoting themselves.
    if (actor && !actor.viaSecret && actor.license?.id === existing.id) {
      if (dto.is_admin === false) {
        throw new BadRequestException(
          'Không thể tự gỡ quyền Admin của chính License Key bạn đang sử dụng.',
        );
      }
      if (dto.status && dto.status !== StudioLicenseStatus.ACTIVE) {
        throw new BadRequestException(
          'Không thể tự khóa hoặc thu hồi chính License Key Admin đang đăng nhập.',
        );
      }
    }

    const nextPlan = dto.plan ?? existing.plan;
    const nextMaxSeats =
      dto.max_seats !== undefined
        ? Math.max(1, dto.max_seats)
        : existing.maxSeats;
    let nextTeamRole = existing.teamRole;
    if (
      existing.teamRole === StudioTeamRole.NONE &&
      (isTeamPlan(nextPlan) || nextMaxSeats > 1)
    ) {
      nextTeamRole = StudioTeamRole.OWNER;
    }

    const nextStorageLimitBytes =
      dto.cloud_storage_limit_gb !== undefined
        ? gbToBytesBigInt(dto.cloud_storage_limit_gb)
        : existing.cloudStorageLimitBytes;

    const nextExpiresAt = dto.clear_expiry
      ? null
      : dto.expires_at
        ? new Date(dto.expires_at)
        : existing.expiresAt;

    let nextMetadata: Prisma.InputJsonValue | undefined;
    if (dto.threads_config !== undefined) {
      const baseMeta =
        existing.metadata &&
        typeof existing.metadata === 'object' &&
        !Array.isArray(existing.metadata)
          ? { ...(existing.metadata as Record<string, unknown>) }
          : {};
      baseMeta.threads_config = dto.threads_config;
      nextMetadata = baseMeta as Prisma.InputJsonValue;
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.studioLicense.update({
        where: { id: existing.id },
        data: {
          status: dto.status ?? existing.status,
          plan: nextPlan,
          isAdmin: dto.is_admin !== undefined ? dto.is_admin : existing.isAdmin,
          teamRole: nextTeamRole,
          maxSeats: nextMaxSeats,
          cloudStorageLimitBytes: nextStorageLimitBytes,
          expiresAt: nextExpiresAt,
          customerName:
            dto.customer_name !== undefined
              ? dto.customer_name.trim() || null
              : existing.customerName,
          customerEmail:
            dto.customer_email !== undefined
              ? dto.customer_email.trim() || null
              : existing.customerEmail,
          note:
            dto.note !== undefined ? dto.note.trim() || null : existing.note,
          ...(nextMetadata !== undefined ? { metadata: nextMetadata } : {}),
        },
      });

      // Keep owned Cloud Workspace quota & seats synchronized.
      if (saved.teamRole !== StudioTeamRole.MEMBER) {
        const ownedWs = await tx.studioCloudWorkspace.findUnique({
          where: { ownerLicenseId: saved.id },
        });
        if (ownedWs) {
          await tx.studioCloudWorkspace.update({
            where: { id: ownedWs.id },
            data: {
              storageLimitBytes: nextStorageLimitBytes,
              maxSeats: nextMaxSeats,
            },
          });
        }
        // Propagate updated quota and expiry to active Team MEMBER seats.
        if (saved.teamRole === StudioTeamRole.OWNER) {
          await tx.studioLicense.updateMany({
            where: {
              parentLicenseId: saved.id,
              teamRole: StudioTeamRole.MEMBER,
              status: { not: StudioLicenseStatus.REVOKED },
            },
            data: {
              plan: saved.plan,
              cloudStorageLimitBytes: nextStorageLimitBytes,
              expiresAt: nextExpiresAt,
            },
          });
        }
      }

      return saved;
    });

    return {
      id: updated.id,
      license_key: updated.licenseKey,
      plan: updated.plan,
      status: updated.status,
      is_admin: updated.isAdmin,
      team_role: updated.teamRole,
      max_seats: updated.maxSeats,
      cloud_storage_limit_bytes: Number(updated.cloudStorageLimitBytes),
      expires_at: updated.expiresAt?.toISOString() ?? null,
      customer_name: updated.customerName,
      customer_email: updated.customerEmail,
      note: updated.note,
      updated_at: updated.updatedAt.toISOString(),
    };
  }

  /**
   * Admin: Fetch verify logs and HWID reset audit trail for a specific license key.
   */
  async adminGetLicenseLogs(licenseKey: string) {
    const normalizedKey = normalizeLicenseKey(licenseKey);
    const license = await this.prisma.studioLicense.findUnique({
      where: { licenseKey: normalizedKey },
      select: { id: true, licenseKey: true },
    });
    if (!license) {
      throw new NotFoundException(`License key ${normalizedKey} not found.`);
    }

    const [verifyLogs, hwidResetLogs] = await Promise.all([
      this.prisma.studioLicenseVerifyLog.findMany({
        where: { licenseId: license.id },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
      this.prisma.studioLicenseHwidResetLog.findMany({
        where: { licenseId: license.id },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
    ]);

    return {
      license_key: license.licenseKey,
      verify_logs: verifyLogs.map((l) => ({
        id: l.id,
        hwid: l.hwid,
        app_version: l.appVersion,
        platform: l.platform,
        ip_address: l.ipAddress,
        success: l.success,
        error_code: l.errorCode,
        created_at: l.createdAt.toISOString(),
      })),
      hwid_reset_logs: hwidResetLogs.map((r) => ({
        id: r.id,
        previous_hwid: r.previousHwid,
        new_hwid: r.newHwid,
        actor: r.actor,
        reason: r.reason,
        ip_address: r.ipAddress,
        created_at: r.createdAt.toISOString(),
      })),
    };
  }

  private async loadResetQuota(
    license: StudioLicense,
    now: Date,
    tx?: Prisma.TransactionClient,
  ): Promise<HwidResetQuotaEvaluation> {
    if (license.isAdmin) {
      return evaluateAdminHwidResetQuota();
    }

    const policy = LICENSE_PLAN_POLICIES[license.plan];
    if (!policy.selfResetAllowed || policy.resetWindowDays <= 0) {
      return evaluateHwidResetQuota(license.plan, [], now, false);
    }

    const client = tx ?? this.prisma;
    const cutoff = new Date(
      now.getTime() - policy.resetWindowDays * MS_PER_DAY,
    );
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
      false,
    );
  }

  private buildResponse(params: {
    license: StudioLicense;
    parentLicense: StudioLicense | null;
    workspace: StudioCloudWorkspace | null;
    usedSeats: number;
    valid: boolean;
    errorCode: StudioLicenseErrorCode;
    requestHwid: string;
    message: string;
    resetQuota: HwidResetQuotaEvaluation;
    now: Date;
    nonce?: string;
    hwidV2?: string | null;
  }): StudioLicenseVerifyResponse {
    const {
      license,
      parentLicense,
      workspace,
      usedSeats,
      valid,
      errorCode,
      requestHwid,
      message,
      resetQuota,
      now,
      nonce,
      hwidV2,
    } = params;
    const ownerForPlan = parentLicense ?? license;
    const policy = LICENSE_PLAN_POLICIES[ownerForPlan.plan];
    const effectiveExpiresAt =
      license.teamRole === StudioTeamRole.MEMBER && parentLicense
        ? (parentLicense.expiresAt ?? license.expiresAt)
        : license.expiresAt;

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

    const teamRoleLower =
      license.teamRole === StudioTeamRole.OWNER
        ? 'owner'
        : license.teamRole === StudioTeamRole.MEMBER
          ? 'member'
          : 'none';

    const maxSeats = workspace
      ? Math.max(1, workspace.maxSeats)
      : Math.max(1, ownerForPlan.maxSeats);
    const storageLimitBytes = workspace
      ? Number(workspace.storageLimitBytes)
      : Number(ownerForPlan.cloudStorageLimitBytes);
    const storageUsedBytes = workspace ? Number(workspace.storageUsedBytes) : 0;
    const entitlements = valid
      ? resolvePlanEntitlements(policy.planCode, license.isAdmin)
      : null;

    const { attestation, signature } = signLicenseAttestation(this.signingKey, {
      v: 1,
      valid,
      error_code: errorCode,
      key_hash: computeKeyHwidHash(license.licenseKey, requestHwid),
      hwid: requestHwid,
      hwid_v2: hwidV2?.trim() || null,
      nonce: (nonce || '').trim(),
      plan: policy.planCode,
      status: license.status,
      is_admin: license.isAdmin,
      team_role: teamRoleLower,
      expires_at: effectiveExpiresAt?.toISOString() ?? null,
      server_time_utc: now.toISOString(),
      entitlements,
    });

    const offlineLeaseToken =
      valid && entitlements
        ? signOfflineLeaseToken(this.signingKey, {
            normalizedKey: license.licenseKey,
            hwid: requestHwid,
            hwidV2: hwidV2 ?? null,
            now,
            expiresAt: effectiveExpiresAt ?? null,
            plan: policy.planCode,
            planLabel: policy.labelVi,
            status: license.status,
            isAdmin: license.isAdmin,
            teamRole: teamRoleLower,
            keyMasked: maskLicenseKey(license.licenseKey),
            workspaceId: workspace?.id ?? license.workspaceId ?? null,
            workspaceName: workspace?.name ?? null,
            maxSeats,
            usedSeats: Math.max(1, usedSeats),
            cloudStorageLimitBytes: storageLimitBytes,
            cloudStorageUsedBytes: storageUsedBytes,
            entitlements,
          })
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
      expires_at: effectiveExpiresAt?.toISOString() ?? null,
      days_remaining: computeDaysRemaining(effectiveExpiresAt, now),
      message,
      hwid_reset: resetQuota,
      threads_config: threadsConfig,
      is_admin: license.isAdmin,
      team_role: teamRoleLower,
      workspace_id: workspace?.id ?? license.workspaceId ?? null,
      workspace_name: workspace?.name ?? null,
      max_seats: maxSeats,
      used_seats: Math.max(1, usedSeats),
      cloud_storage_limit_bytes: storageLimitBytes,
      cloud_storage_used_bytes: storageUsedBytes,
      member_label: license.memberLabel ?? null,
      parent_license_masked: parentLicense
        ? maskLicenseKey(parentLicense.licenseKey)
        : null,
      server_time_utc: now.toISOString(),
      entitlements,
      attestation,
      signature,
      offline_lease_token: offlineLeaseToken,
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
