import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import {
  StudioLicense,
  StudioLicensePlan,
  StudioLicenseStatus,
  StudioTeamRole,
} from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PrismaService } from 'src/prisma/prisma.service';
import { AdminGenerateLicensesDto } from 'src/resources/studio-license/dto/studio-license.dto';
import { StorjS3Service } from 'src/resources/studio-license/storj-s3.service';
import { StudioAdminService } from 'src/resources/studio-license/studio-admin.service';

function makeLicense(overrides: Partial<StudioLicense> = {}): StudioLicense {
  const now = new Date('2026-12-06T00:00:00.000Z');
  return {
    id: 'lic-owner-1',
    licenseKey: 'TS-TEAM-AAAA-BBBB-CCCC',
    plan: StudioLicensePlan.TEAM,
    status: StudioLicenseStatus.ACTIVE,
    hwid: null,
    hwidBoundAt: null,
    activatedAt: now,
    expiresAt: null,
    durationDays: 180,
    customerName: 'Agency Owner',
    customerEmail: 'owner@agency.vn',
    note: null,
    lastVerifiedAt: now,
    lastAppVersion: '1.0.0',
    lastPlatform: 'win32',
    lastIp: '127.0.0.1',
    metadata: null,
    isAdmin: false,
    teamRole: StudioTeamRole.OWNER,
    maxSeats: 3,
    parentLicenseId: null,
    memberLabel: null,
    workspaceId: 'ws-1',
    cloudStorageLimitBytes: BigInt(50 * 1024 * 1024 * 1024),
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('StudioAdminService — Delete License, Team Members & Pagination', () => {
  const storjMock = {
    isConfigured: jest.fn(() => true),
    deleteObjectSafe: jest.fn(async () => undefined),
  } as unknown as StorjS3Service;

  const txMock = {
    studioLicense: {
      findUnique: jest.fn(),
      count: jest.fn(),
      create: jest.fn(),
      deleteMany: jest.fn(),
      delete: jest.fn(),
    },
    studioCloudWorkspace: {
      findUnique: jest.fn(),
    },
  };

  const prismaMock = {
    studioLicense: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
    },
    studioCloudWorkspace: {
      findUnique: jest.fn(),
    },
    $transaction: jest.fn(async (cb: (tx: typeof txMock) => Promise<unknown>) =>
      cb(txMock),
    ),
  } as unknown as PrismaService;

  const service = new StudioAdminService(prismaMock, storjMock);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('rejects self-deletion when an Admin tries to delete their own active key', async () => {
    const selfAdmin = makeLicense({
      id: 'lic-admin-self',
      licenseKey: 'TS-ADMN-SELF-0000-0001',
      isAdmin: true,
    });
    (prismaMock.studioLicense.findUnique as jest.Mock).mockResolvedValueOnce({
      ...selfAdmin,
      ownedWorkspace: null,
    });

    await expect(
      service.deleteLicense('ts-admn-self-0000-0001', {
        viaSecret: false,
        license: selfAdmin,
      }),
    ).rejects.toThrow(BadRequestException);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it('throws NotFoundException when deleting a non-existent license key', async () => {
    (prismaMock.studioLicense.findUnique as jest.Mock).mockResolvedValueOnce(
      null,
    );

    await expect(
      service.deleteLicense('TS-NONE-0000-0000-0000'),
    ).rejects.toThrow(NotFoundException);
  });

  it('deletes an OWNER license, removes child member keys, and cleans up Storj S3 objects', async () => {
    const owner = makeLicense();
    (prismaMock.studioLicense.findUnique as jest.Mock).mockResolvedValueOnce({
      ...owner,
      ownedWorkspace: {
        id: 'ws-1',
        presets: [{ storageKey: 'workspaces/ws-1/presets/p1.json' }],
        projects: [{ storageKey: 'workspaces/ws-1/projects/pr1.tsproj' }],
        mediaAssets: [
          {
            storageKey: 'workspaces/ws-1/media/m1.mp4',
            thumbnailKey: 'workspaces/ws-1/media/m1.jpg',
          },
        ],
        previewVideos: [
          {
            storageKey: 'workspaces/ws-1/previews/v1.mp4',
            thumbnailKey: null,
          },
        ],
        outputs: [
          {
            storageKey: 'workspaces/ws-1/outputs/o1/final.mp4',
            thumbnailKey: 'workspaces/ws-1/outputs/o1/thumb.jpg',
          },
        ],
      },
    });
    txMock.studioLicense.deleteMany.mockResolvedValueOnce({ count: 2 });
    txMock.studioLicense.delete.mockResolvedValueOnce(owner);

    const res = await service.deleteLicense(owner.licenseKey, {
      viaSecret: true,
      license: null,
    });

    expect(res).toEqual({
      deleted: true,
      license_key: owner.licenseKey,
      deleted_member_keys: 2,
      deleted_storage_objects: 7,
    });
    expect(txMock.studioLicense.deleteMany).toHaveBeenCalledTimes(1);
    expect(txMock.studioLicense.delete).toHaveBeenCalledWith({
      where: { id: owner.id },
    });
    expect(storjMock.deleteObjectSafe).toHaveBeenCalledTimes(7);
  });

  it('deletes a MEMBER license cleanly without deleting workspace S3 objects', async () => {
    const member = makeLicense({
      id: 'lic-memb-1',
      licenseKey: 'TS-MEMB-1111-2222-3333',
      teamRole: StudioTeamRole.MEMBER,
      parentLicenseId: 'lic-owner-1',
      maxSeats: 1,
    });
    (prismaMock.studioLicense.findUnique as jest.Mock).mockResolvedValueOnce({
      ...member,
      ownedWorkspace: null,
    });
    txMock.studioLicense.delete.mockResolvedValueOnce(member);

    const res = await service.deleteLicense(member.licenseKey, {
      viaSecret: true,
      license: null,
    });

    expect(res).toEqual({
      deleted: true,
      license_key: member.licenseKey,
      deleted_member_keys: 0,
      deleted_storage_objects: 0,
    });
    expect(txMock.studioLicense.deleteMany).not.toHaveBeenCalled();
    expect(storjMock.deleteObjectSafe).not.toHaveBeenCalled();
  });

  it('returns paginated workspace members with total and total_pages metadata', async () => {
    const m1 = makeLicense({
      id: 'm-1',
      licenseKey: 'TS-MEMB-AAAA-1111-2222',
      teamRole: StudioTeamRole.MEMBER,
      memberLabel: 'Editor A',
    });
    (
      prismaMock.studioCloudWorkspace.findUnique as jest.Mock
    ).mockResolvedValueOnce({ id: 'ws-1', ownerLicenseId: 'lic-owner-1' });
    (prismaMock.studioLicense.count as jest.Mock).mockResolvedValueOnce(14);
    (prismaMock.studioLicense.findMany as jest.Mock).mockResolvedValueOnce([
      m1,
    ]);

    const res = await service.listWorkspaceMembers('ws-1', {
      page: 2,
      pageSize: 5,
      status: StudioLicenseStatus.ACTIVE,
      search: 'Editor',
    });

    expect(res.total).toBe(14);
    expect(res.totalPage).toBe(3);
    expect(res.total_pages).toBe(3);
    expect(res.currentPage).toBe(2);
    expect(res.items).toHaveLength(1);
    expect(res.items[0].member_label).toBe('Editor A');
  });

  it('enforces seat limit and creates new Team MEMBER keys for a workspace', async () => {
    const owner = makeLicense({ maxSeats: 3 });
    const ws = {
      id: 'ws-1',
      maxSeats: 3,
      storageLimitBytes: BigInt(50 * 1024 * 1024 * 1024),
      ownerLicense: owner,
    };

    // Case 1: Seat limit reached (1 owner + 2 active members === 3 maxSeats)
    txMock.studioCloudWorkspace.findUnique.mockResolvedValueOnce(ws);
    txMock.studioLicense.count.mockResolvedValueOnce(2);

    await expect(
      service.createWorkspaceMemberKey('ws-1', { member_label: 'Editor C' }),
    ).rejects.toThrow(ConflictException);

    // Case 2: Seat available (1 owner + 1 active member < 3 maxSeats)
    txMock.studioCloudWorkspace.findUnique.mockResolvedValueOnce(ws);
    txMock.studioLicense.count.mockResolvedValueOnce(1);
    txMock.studioLicense.findUnique.mockResolvedValueOnce(null);
    txMock.studioLicense.create.mockImplementationOnce(
      async ({ data }: { data: Record<string, unknown> }) => ({
        ...makeLicense({
          id: 'lic-memb-new',
          licenseKey: String(data.licenseKey),
          teamRole: StudioTeamRole.MEMBER,
          memberLabel: String(data.memberLabel),
          maxSeats: 1,
        }),
      }),
    );

    const created = await service.createWorkspaceMemberKey('ws-1', {
      member_label: 'Editor B',
      customer_email: 'b@agency.vn',
    });

    expect(created.license_key).toMatch(/^TS-MEMB-/);
    expect(created.used_seats).toBe(3);
    expect(created.max_seats).toBe(3);
    expect(created.available_seats).toBe(0);
  });

  it('accepts explicit duration_days: null (lifetime) and rejects 0 in AdminGenerateLicensesDto', async () => {
    const lifetimeTeamDto = plainToInstance(AdminGenerateLicensesDto, {
      plan: StudioLicensePlan.TEAM,
      quantity: 1,
      max_seats: 5,
      duration_days: null,
    });
    expect(lifetimeTeamDto.duration_days).toBeNull();
    expect(await validate(lifetimeTeamDto)).toHaveLength(0);

    const invalidZeroDto = plainToInstance(AdminGenerateLicensesDto, {
      plan: StudioLicensePlan.TEAM,
      duration_days: 0,
    });
    expect((await validate(invalidZeroDto)).length).toBeGreaterThan(0);
  });
});
