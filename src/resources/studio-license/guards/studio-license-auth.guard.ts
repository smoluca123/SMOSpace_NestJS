import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import {
  Prisma,
  StudioCloudWorkspace,
  StudioLicense,
  StudioLicenseStatus,
  StudioTeamRole,
} from '@prisma/client';
import { Request } from 'express';
import { PrismaService } from 'src/prisma/prisma.service';
import {
  LICENSE_PLAN_POLICIES,
  maskLicenseKey,
  normalizeHwid,
  normalizeLicenseKey,
} from 'src/resources/studio-license/studio-license.policy';

export interface StudioAuthContext {
  license: StudioLicense;
  parentLicense: StudioLicense | null;
  workspace: StudioCloudWorkspace;
  hwid: string;
}

export interface StudioAuthenticatedRequest extends Request {
  studioContext?: StudioAuthContext;
}

/**
 * Ensures that a license has an associated StudioCloudWorkspace:
 * - For TEAM MEMBER licenses, resolves or lazily initializes the parent OWNER's workspace.
 * - For OWNER or solo licenses, lazily creates their own workspace if missing.
 */
export async function ensureWorkspaceForLicense(
  prisma: PrismaService | Prisma.TransactionClient,
  license: StudioLicense,
  parentLicense?: StudioLicense | null,
): Promise<StudioCloudWorkspace> {
  const ownerLicense =
    license.teamRole === StudioTeamRole.MEMBER && parentLicense
      ? parentLicense
      : license;

  const existing = await prisma.studioCloudWorkspace.findUnique({
    where: { ownerLicenseId: ownerLicense.id },
  });

  if (existing) {
    if (license.workspaceId !== existing.id) {
      await prisma.studioLicense.update({
        where: { id: license.id },
        data: { workspaceId: existing.id },
      });
    }
    return existing;
  }

  const policy = LICENSE_PLAN_POLICIES[ownerLicense.plan];
  const storageLimitBytes =
    ownerLicense.cloudStorageLimitBytes > BigInt(0)
      ? ownerLicense.cloudStorageLimitBytes
      : policy.defaultStorageBytes;
  const maxSeats = Math.max(1, ownerLicense.maxSeats || policy.defaultSeats);
  const defaultName = ownerLicense.customerName?.trim()
    ? `${ownerLicense.customerName.trim()} Workspace`
    : `Workspace ${maskLicenseKey(ownerLicense.licenseKey)}`;

  const created = await prisma.studioCloudWorkspace.upsert({
    where: { ownerLicenseId: ownerLicense.id },
    create: {
      name: defaultName,
      ownerLicenseId: ownerLicense.id,
      storageLimitBytes,
      storageUsedBytes: BigInt(0),
      maxSeats,
    },
    update: {},
  });

  await prisma.studioLicense.update({
    where: { id: ownerLicense.id },
    data: { workspaceId: created.id },
  });

  if (license.id !== ownerLicense.id && license.workspaceId !== created.id) {
    await prisma.studioLicense.update({
      where: { id: license.id },
      data: { workspaceId: created.id },
    });
  }

  return created;
}

/**
 * Returns true if the authenticated license may edit/delete a workspace object:
 * - Admin license: always allowed
 * - Workspace OWNER or solo license: always allowed across the workspace
 * - Team MEMBER: allowed only for objects created by their own license
 */
export function canMutateWorkspaceObject(
  ctx: StudioAuthContext,
  createdByLicenseId: string | null | undefined,
): boolean {
  if (ctx.license.isAdmin) return true;
  if (ctx.license.teamRole !== StudioTeamRole.MEMBER) return true;
  return Boolean(createdByLicenseId && createdByLicenseId === ctx.license.id);
}

export function assertCanMutateWorkspaceObject(
  ctx: StudioAuthContext,
  createdByLicenseId: string | null | undefined,
): void {
  if (!canMutateWorkspaceObject(ctx, createdByLicenseId)) {
    throw new ForbiddenException(
      'Thành viên Team chỉ có thể chỉnh sửa hoặc xóa tài nguyên do chính mình tải lên. Vui lòng nhờ Chủ Team thực hiện.',
    );
  }
}

/**
 * Returns true if the authenticated license may delete a Cloud Finished Output:
 * - Admin license: always allowed
 * - Team MEMBER: STRICTLY DENIED (even for outputs uploaded by themselves)
 * - Workspace OWNER (Team Owner or Personal Workspace Owner): allowed
 */
export function canDeleteCloudOutput(ctx: StudioAuthContext): boolean {
  if (ctx.license.isAdmin) return true;
  if (ctx.license.teamRole === StudioTeamRole.MEMBER) return false;
  return (
    ctx.license.teamRole === StudioTeamRole.OWNER ||
    ctx.workspace.ownerLicenseId === ctx.license.id
  );
}

export function assertCanDeleteCloudOutput(ctx: StudioAuthContext): void {
  if (!canDeleteCloudOutput(ctx)) {
    throw new ForbiddenException({
      error_code: 'TEAM_OWNER_ONLY_DELETE_OUTPUT',
      message:
        'Chỉ Chủ nhóm (Team Owner) mới có quyền xóa video thành phẩm trên Cloud.',
    });
  }
}

/**
 * Protects /studio-license/cloud/* and /studio-license/team/* endpoints.
 * Authenticates via `x-studio-license-key` + `x-studio-hwid`, enforcing:
 * - ACTIVE status & expiry
 * - Parent Owner status & expiry for Team MEMBER keys
 * - HWID match (bypassed automatically when `isAdmin = true`)
 * - Lazy Cloud Workspace provisioning attached to `request.studioContext`
 */
@Injectable()
export class StudioLicenseAuthGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  private extractHeader(req: Request, name: string): string {
    const raw = req.headers[name];
    if (Array.isArray(raw)) return (raw[0] || '').trim();
    return typeof raw === 'string' ? raw.trim() : '';
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context
      .switchToHttp()
      .getRequest<StudioAuthenticatedRequest>();

    const rawKey = this.extractHeader(request, 'x-studio-license-key');
    const rawHwid = this.extractHeader(request, 'x-studio-hwid');

    if (!rawKey) {
      throw new UnauthorizedException({
        error_code: 'NOT_ACTIVATED',
        message: 'Thiếu header x-studio-license-key.',
      });
    }

    const normalizedKey = normalizeLicenseKey(rawKey);
    const normalizedHwid = rawHwid ? normalizeHwid(rawHwid) : '';
    const now = new Date();

    const license = await this.prisma.studioLicense.findUnique({
      where: { licenseKey: normalizedKey },
    });

    if (!license) {
      throw new UnauthorizedException({
        error_code: 'INVALID_KEY',
        message: 'License key không tồn tại.',
      });
    }

    if (license.status !== StudioLicenseStatus.ACTIVE) {
      throw new ForbiddenException({
        error_code:
          license.status === StudioLicenseStatus.REVOKED
            ? 'REVOKED'
            : 'SUSPENDED',
        message:
          license.status === StudioLicenseStatus.REVOKED
            ? 'License key đã bị thu hồi.'
            : 'License key đang bị tạm khóa.',
      });
    }

    if (license.expiresAt && license.expiresAt.getTime() <= now.getTime()) {
      throw new ForbiddenException({
        error_code: 'EXPIRED',
        message: 'License key đã hết hạn sử dụng.',
      });
    }

    let parentLicense: StudioLicense | null = null;
    if (license.teamRole === StudioTeamRole.MEMBER) {
      if (!license.parentLicenseId) {
        throw new ForbiddenException({
          error_code: 'PARENT_LICENSE_INACTIVE',
          message: 'License thành viên không liên kết với gói Team hợp lệ.',
        });
      }
      parentLicense = await this.prisma.studioLicense.findUnique({
        where: { id: license.parentLicenseId },
      });
      if (
        !parentLicense ||
        parentLicense.status !== StudioLicenseStatus.ACTIVE ||
        (parentLicense.expiresAt &&
          parentLicense.expiresAt.getTime() <= now.getTime())
      ) {
        throw new ForbiddenException({
          error_code: 'PARENT_LICENSE_INACTIVE',
          message:
            'License gói Team gốc đã hết hạn hoặc bị khóa. Vui lòng liên hệ Chủ Team.',
        });
      }
    }

    // Enforce HWID match for non-admin licenses.
    if (!license.isAdmin) {
      if (!normalizedHwid) {
        throw new UnauthorizedException({
          error_code: 'HWID_REQUIRED',
          message: 'Thiếu header x-studio-hwid.',
        });
      }
      if (license.hwid && license.hwid !== normalizedHwid) {
        throw new ForbiddenException({
          error_code: 'HWID_MISMATCH',
          message: 'License key đang gắn với thiết bị khác.',
        });
      }
    }

    const workspace = await ensureWorkspaceForLicense(
      this.prisma,
      license,
      parentLicense,
    );

    request.studioContext = {
      license,
      parentLicense,
      workspace,
      hwid: normalizedHwid,
    };

    return true;
  }
}
