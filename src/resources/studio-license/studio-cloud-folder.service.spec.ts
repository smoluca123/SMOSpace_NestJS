import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  StudioCloudFolderScope,
  StudioLicense,
  StudioLicensePlan,
  StudioLicenseStatus,
  StudioTeamRole,
} from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { StudioAuthContext } from './guards/studio-license-auth.guard';
import { StudioCloudFolderService } from './studio-cloud-folder.service';

function makeAuthCtx(): StudioAuthContext {
  const now = new Date();
  const license: StudioLicense = {
    id: 'lic-owner',
    licenseKey: 'TS-TEAM-1111-2222-3333',
    plan: StudioLicensePlan.TEAM,
    status: StudioLicenseStatus.ACTIVE,
    hwid: 'HWID-1',
    hwidBoundAt: now,
    activatedAt: now,
    expiresAt: null,
    durationDays: null,
    customerName: 'Owner',
    customerEmail: 'owner@team.com',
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
    workspaceId: 'ws-1',
    cloudStorageLimitBytes: BigInt(50 * 1024 * 1024 * 1024),
    createdAt: now,
    updatedAt: now,
  };
  return {
    license,
    parentLicense: null,
    workspace: {
      id: 'ws-1',
      name: 'Team Alpha',
      ownerLicenseId: 'lic-owner',
      storageLimitBytes: BigInt(50 * 1024 * 1024 * 1024),
      storageUsedBytes: BigInt(0),
      maxSeats: 5,
      createdAt: now,
      updatedAt: now,
    },
    hwid: 'HWID-1',
  };
}

describe('StudioCloudFolderService', () => {
  const prismaMock = {
    studioCloudFolder: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      delete: jest.fn(),
    },
    studioCloudMediaAsset: {
      findMany: jest.fn(),
      updateMany: jest.fn(),
    },
    studioCloudPreset: { updateMany: jest.fn() },
    studioCloudProject: { updateMany: jest.fn() },
    studioCloudPreviewVideo: { updateMany: jest.fn() },
    $transaction: jest.fn(),
  } as unknown as PrismaService;

  const service = new StudioCloudFolderService(prismaMock);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('rejects duplicate sibling folder names within the same parent', async () => {
    (prismaMock.studioCloudFolder.findFirst as jest.Mock).mockResolvedValueOnce(
      { id: 'existing-1' },
    );

    await expect(
      service.createFolder(makeAuthCtx(), {
        scope: StudioCloudFolderScope.BACKGROUND_VIDEO,
        name: 'Minecraft',
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('prevents moving a folder into itself or its own descendant', async () => {
    const folderA = {
      id: 'fld-a',
      workspaceId: 'ws-1',
      scope: StudioCloudFolderScope.BACKGROUND_VIDEO,
      name: 'RootA',
      parentId: null,
      createdByLicenseId: 'lic-owner',
    };
    const folderB = {
      id: 'fld-b',
      workspaceId: 'ws-1',
      scope: StudioCloudFolderScope.BACKGROUND_VIDEO,
      name: 'ChildB',
      parentId: 'fld-a',
      createdByLicenseId: 'lic-owner',
    };

    // Moving folderA into itself
    (prismaMock.studioCloudFolder.findFirst as jest.Mock).mockResolvedValueOnce(
      folderA,
    );
    await expect(
      service.patchFolder(makeAuthCtx(), 'fld-a', { parent_id: 'fld-a' }),
    ).rejects.toThrow(BadRequestException);

    // Moving folderA into its child folderB (cycle)
    (prismaMock.studioCloudFolder.findFirst as jest.Mock)
      .mockResolvedValueOnce(folderA)
      .mockResolvedValueOnce(folderB);
    await expect(
      service.patchFolder(makeAuthCtx(), 'fld-a', { parent_id: 'fld-b' }),
    ).rejects.toThrow(BadRequestException);
  });
});
