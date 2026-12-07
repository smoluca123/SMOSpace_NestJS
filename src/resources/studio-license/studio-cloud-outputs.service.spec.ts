import { ForbiddenException } from '@nestjs/common';
import {
  StudioCloudObjectStatus,
  StudioLicense,
  StudioLicensePlan,
  StudioLicenseStatus,
  StudioTeamRole,
} from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import {
  assertCanDeleteCloudOutput,
  canDeleteCloudOutput,
  StudioAuthContext,
} from 'src/resources/studio-license/guards/studio-license-auth.guard';
import { StorjS3Service } from 'src/resources/studio-license/storj-s3.service';
import { StudioCloudFolderService } from 'src/resources/studio-license/studio-cloud-folder.service';
import { StudioCloudService } from 'src/resources/studio-license/studio-cloud.service';

function makeContext(
  overrides: Partial<StudioLicense> = {},
  ownerLicenseId = 'lic-owner',
): StudioAuthContext {
  const now = new Date('2026-12-07T00:00:00.000Z');
  const license: StudioLicense = {
    id: ownerLicenseId,
    licenseKey: 'TS-TEAM-AAAA-BBBB-CCCC',
    plan: StudioLicensePlan.TEAM,
    status: StudioLicenseStatus.ACTIVE,
    hwid: 'HWID-1',
    hwidBoundAt: now,
    activatedAt: now,
    expiresAt: null,
    durationDays: 180,
    customerName: 'Team Owner',
    customerEmail: 'owner@team.vn',
    note: null,
    lastVerifiedAt: now,
    lastAppVersion: '1.0.0',
    lastPlatform: 'win32',
    lastIp: '127.0.0.1',
    metadata: null,
    isAdmin: false,
    teamRole: StudioTeamRole.OWNER,
    maxSeats: 5,
    parentLicenseId: null,
    memberLabel: null,
    workspaceId: 'ws-team-1',
    cloudStorageLimitBytes: BigInt(50 * 1024 * 1024 * 1024),
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
  return {
    license,
    parentLicense: null,
    workspace: {
      id: 'ws-team-1',
      name: 'Agency Team',
      ownerLicenseId,
      storageLimitBytes: BigInt(50 * 1024 * 1024 * 1024),
      storageUsedBytes: BigInt(100 * 1024 * 1024),
      maxSeats: 5,
      createdAt: now,
      updatedAt: now,
    },
    hwid: 'HWID-1',
  };
}

describe('StudioCloudService — Cloud Finished Outputs & Team Owner-Only Delete RBAC', () => {
  const storjMock = {
    isConfigured: jest.fn(() => true),
    createPresignedGetUrl: jest.fn(async () => 'https://storj.test/get'),
    createPresignedPutUrl: jest.fn(async () => 'https://storj.test/put'),
    initMultipartUpload: jest.fn(),
    completeMultipartUpload: jest.fn(),
    headObjectSize: jest.fn(async () => 12_345_678),
    deleteObjectSafe: jest.fn(async () => undefined),
    abortMultipartUploadSafe: jest.fn(async () => undefined),
  } as unknown as StorjS3Service;

  const folderServiceMock = {
    resolveAndValidateFolder: jest.fn(async () => null),
  } as unknown as StudioCloudFolderService;

  const txMock = {
    studioCloudWorkspace: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    studioCloudOutput: {
      delete: jest.fn(),
      update: jest.fn(),
    },
  };

  const prismaMock = {
    studioCloudWorkspace: {
      findUnique: jest.fn(),
    },
    studioCloudOutput: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      delete: jest.fn(),
    },
    $transaction: jest.fn(async (cb: (tx: typeof txMock) => Promise<unknown>) =>
      cb(txMock),
    ),
  } as unknown as PrismaService;

  const service = new StudioCloudService(
    prismaMock,
    storjMock,
    folderServiceMock,
  );

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('denies Team MEMBER from deleting Cloud Outputs even if uploaded by themselves', async () => {
    const memberCtx = makeContext(
      {
        id: 'lic-member-1',
        licenseKey: 'TS-MEMB-1111-2222-3333',
        teamRole: StudioTeamRole.MEMBER,
        parentLicenseId: 'lic-owner',
        memberLabel: 'Editor 1',
      },
      'lic-owner',
    );

    expect(canDeleteCloudOutput(memberCtx)).toBe(false);
    expect(() => assertCanDeleteCloudOutput(memberCtx)).toThrow(
      ForbiddenException,
    );

    await expect(service.deleteOutput(memberCtx, 'out-1')).rejects.toThrow(
      ForbiddenException,
    );
    expect(prismaMock.studioCloudOutput.findFirst).not.toHaveBeenCalled();
    expect(storjMock.deleteObjectSafe).not.toHaveBeenCalled();
  });

  it('allows Team OWNER to delete any Cloud Output in the workspace and reclaims quota', async () => {
    const ownerCtx = makeContext();
    expect(canDeleteCloudOutput(ownerCtx)).toBe(true);

    (prismaMock.studioCloudOutput.findFirst as jest.Mock).mockResolvedValueOnce(
      {
        id: 'out-1',
        workspaceId: 'ws-team-1',
        storageKey: 'workspaces/ws-team-1/outputs/out-1/video.mp4',
        thumbnailKey: 'workspaces/ws-team-1/outputs/out-1/thumb.jpg',
        sizeBytes: BigInt(10_000_000),
        thumbnailSizeBytes: BigInt(50_000),
        status: StudioCloudObjectStatus.READY,
        createdByLicenseId: 'lic-member-1',
      },
    );
    txMock.studioCloudOutput.delete.mockResolvedValueOnce({ id: 'out-1' });
    txMock.studioCloudWorkspace.findUnique.mockResolvedValueOnce(
      ownerCtx.workspace,
    );
    txMock.studioCloudWorkspace.update.mockResolvedValueOnce({
      ...ownerCtx.workspace,
      storageUsedBytes: BigInt(94_807_600),
    });

    const res = await service.deleteOutput(ownerCtx, 'out-1');
    expect(res.deleted).toBe(true);
    expect(txMock.studioCloudOutput.delete).toHaveBeenCalledWith({
      where: { id: 'out-1' },
    });
    expect(storjMock.deleteObjectSafe).toHaveBeenCalledTimes(2);
  });

  it('marks can_delete=false for Team MEMBER and can_delete=true for Team OWNER in listOutputs', async () => {
    const now = new Date('2026-12-07T00:00:00.000Z');
    const row = {
      id: 'out-member-1',
      workspaceId: 'ws-team-1',
      folderId: null,
      folder: null,
      title: 'Video Drama #1',
      fileName: 'drama_1.mp4',
      sourceUrl: 'https://www.threads.com/@a/post/abc',
      postCode: 'abc',
      aspectRatio: '9:16',
      resolution: '1080x1920',
      fps: 30,
      durationSec: 42.5,
      boxCount: 5,
      storageKey: 'workspaces/ws-team-1/outputs/out-member-1/drama_1.mp4',
      thumbnailKey: null,
      sizeBytes: BigInt(8_000_000),
      thumbnailSizeBytes: BigInt(0),
      checksumSha256: 'deadbeef',
      status: StudioCloudObjectStatus.READY,
      createdByLicenseId: 'lic-member-1',
      createdByLabel: 'Editor 1',
      createdByLicense: { licenseKey: 'TS-MEMB-1111-2222-3333' },
      createdAt: now,
      updatedAt: now,
    };

    const memberCtx = makeContext(
      {
        id: 'lic-member-1',
        teamRole: StudioTeamRole.MEMBER,
        parentLicenseId: 'lic-owner',
      },
      'lic-owner',
    );
    const ownerCtx = makeContext();

    (prismaMock.studioCloudOutput.findMany as jest.Mock).mockResolvedValueOnce([
      row,
    ]);
    const memberList = await service.listOutputs(memberCtx, {});
    expect(memberList[0].can_delete).toBe(false);
    expect(memberList[0].can_edit).toBe(true);

    (prismaMock.studioCloudOutput.findMany as jest.Mock).mockResolvedValueOnce([
      row,
    ]);
    const ownerList = await service.listOutputs(ownerCtx, {});
    expect(ownerList[0].can_delete).toBe(true);
  });
});
