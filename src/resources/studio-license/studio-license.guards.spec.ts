import {
  BadRequestException,
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  StudioLicense,
  StudioLicensePlan,
  StudioLicenseStatus,
  StudioTeamRole,
} from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import {
  StudioAdminRequest,
  StudioLicenseAdminGuard,
} from './guards/studio-license-admin.guard';
import {
  assertCanMutateWorkspaceObject,
  canMutateWorkspaceObject,
  StudioAuthContext,
} from './guards/studio-license-auth.guard';
import { StudioLicenseService } from './studio-license.service';

function makeFakeLicense(
  overrides: Partial<StudioLicense> = {},
): StudioLicense {
  const now = new Date();
  return {
    id: 'lic-1',
    licenseKey: 'TS-ADMN-AAAA-BBBB-CCCC',
    plan: StudioLicensePlan.LIFETIME,
    status: StudioLicenseStatus.ACTIVE,
    hwid: null,
    hwidBoundAt: null,
    activatedAt: now,
    expiresAt: null,
    durationDays: null,
    customerName: 'Admin User',
    customerEmail: 'admin@example.com',
    note: null,
    lastVerifiedAt: now,
    lastAppVersion: '1.0.0',
    lastPlatform: 'win32',
    lastIp: '127.0.0.1',
    metadata: null,
    isAdmin: true,
    teamRole: StudioTeamRole.OWNER,
    maxSeats: 5,
    parentLicenseId: null,
    memberLabel: null,
    workspaceId: 'ws-1',
    cloudStorageLimitBytes: BigInt(10 * 1024 * 1024 * 1024),
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeExecutionContext(headers: Record<string, string>): {
  ctx: ExecutionContext;
  req: StudioAdminRequest;
} {
  const req = { headers } as unknown as StudioAdminRequest;
  const ctx = {
    switchToHttp: () => ({
      getRequest: () => req,
    }),
  } as unknown as ExecutionContext;
  return { ctx, req };
}

describe('StudioLicenseAdminGuard & Workspace Permissions', () => {
  const configMock = {
    get: jest.fn((key: string) =>
      key === 'LICENSE_ADMIN_SECRET' ? 'super-secret-admin-key' : undefined,
    ),
  } as unknown as ConfigService;

  const prismaMock = {
    studioLicense: {
      findUnique: jest.fn(),
    },
  } as unknown as PrismaService;

  const guard = new StudioLicenseAdminGuard(configMock, prismaMock);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('authorizes via valid x-license-admin-key secret', async () => {
    const { ctx, req } = makeExecutionContext({
      'x-license-admin-key': 'super-secret-admin-key',
    });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(req.studioAdminActor).toEqual({ viaSecret: true, license: null });
  });

  it('rejects invalid x-license-admin-key secret', async () => {
    const { ctx } = makeExecutionContext({
      'x-license-admin-key': 'wrong-secret',
    });
    await expect(guard.canActivate(ctx)).rejects.toThrow(UnauthorizedException);
  });

  it('authorizes via active Admin StudioLicense key', async () => {
    const adminLic = makeFakeLicense({ isAdmin: true });
    (prismaMock.studioLicense.findUnique as jest.Mock).mockResolvedValueOnce(
      adminLic,
    );

    const { ctx, req } = makeExecutionContext({
      'x-studio-license-key': 'ts-admn-aaaa-bbbb-cccc',
    });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(req.studioAdminActor?.viaSecret).toBe(false);
    expect(req.studioAdminActor?.license?.id).toBe(adminLic.id);
  });

  it('rejects non-admin StudioLicense key with ForbiddenException', async () => {
    const regularLic = makeFakeLicense({ isAdmin: false });
    (prismaMock.studioLicense.findUnique as jest.Mock).mockResolvedValueOnce(
      regularLic,
    );

    const { ctx } = makeExecutionContext({
      'x-studio-license-key': 'TS-LIFE-1111-2222-3333',
    });
    await expect(guard.canActivate(ctx)).rejects.toThrow(ForbiddenException);
  });

  it('enforces Owner vs Member mutation permissions accurately', () => {
    const ownerCtx = {
      license: makeFakeLicense({
        id: 'owner-1',
        isAdmin: false,
        teamRole: StudioTeamRole.OWNER,
      }),
    } as StudioAuthContext;

    const memberCtx = {
      license: makeFakeLicense({
        id: 'member-1',
        isAdmin: false,
        teamRole: StudioTeamRole.MEMBER,
      }),
    } as StudioAuthContext;

    expect(canMutateWorkspaceObject(ownerCtx, 'member-2')).toBe(true);
    expect(canMutateWorkspaceObject(memberCtx, 'member-1')).toBe(true);
    expect(canMutateWorkspaceObject(memberCtx, 'member-2')).toBe(false);
    expect(() => assertCanMutateWorkspaceObject(memberCtx, 'member-2')).toThrow(
      ForbiddenException,
    );
  });

  it('blocks an Admin from revoking or demoting their own active license key', async () => {
    const selfAdmin = makeFakeLicense({ id: 'admin-self', isAdmin: true });
    (prismaMock.studioLicense.findUnique as jest.Mock).mockResolvedValue(
      selfAdmin,
    );
    const service = new StudioLicenseService(prismaMock);

    await expect(
      service.adminUpdateLicense(
        selfAdmin.licenseKey,
        { is_admin: false },
        { viaSecret: false, license: selfAdmin },
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.adminUpdateLicense(
        selfAdmin.licenseKey,
        { status: StudioLicenseStatus.REVOKED },
        { viaSecret: false, license: selfAdmin },
      ),
    ).rejects.toThrow(BadRequestException);
  });
});
