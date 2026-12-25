import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  StudioCloudObjectStatus,
  StudioStoreAsset,
  StudioStoreAssetCategory,
} from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PrismaService } from 'src/prisma/prisma.service';
import {
  AdminInitStoreAssetUploadDto,
  MAX_STORE_ASSET_BYTES,
} from 'src/resources/studio-license/dto/studio-store.dto';
import { StorjS3Service } from 'src/resources/studio-license/storj-s3.service';
import { StudioStoreService } from 'src/resources/studio-license/studio-store.service';

function makeStoreAsset(
  overrides: Partial<StudioStoreAsset> = {},
): StudioStoreAsset {
  const now = new Date('2026-12-26T00:00:00.000Z');
  return {
    id: 'asset-uuid-1',
    slug: 'warm-light-leak-abc123',
    presetKey: null,
    title: 'Light Leak Nắng Ấm',
    description: 'Phủ ánh sáng film điện ảnh 4K',
    category: StudioStoreAssetCategory.VIDEO_OVERLAY,
    subCategory: 'light_leaks',
    tags: ['light leak', 'cinema'],
    accentColor: '#f59e0b',
    fileName: 'warm_light_leak.mp4',
    mimeType: 'video/mp4',
    s3Key:
      'studio-store/video_overlay/warm-light-leak-abc123/warm_light_leak.mp4',
    previewS3Key:
      'studio-store/video_overlay/warm-light-leak-abc123/preview.jpg',
    fileSizeBytes: BigInt(4_200_000),
    durationSec: 4.5,
    checksumSha256: 'a'.repeat(64),
    version: 1,
    defaultBlendMode: 'screen',
    defaultDurationSec: 4.5,
    metadata: {},
    status: StudioCloudObjectStatus.READY,
    isFeatured: true,
    downloadCount: 3,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('StudioStoreService — S3 On-Demand Assets Store', () => {
  const storjMock = {
    isConfigured: jest.fn(() => true),
    createPresignedPutUrl: jest.fn(
      async ({ key }: { key: string }) => `https://storj.test/put/${key}`,
    ),
    createPresignedGetUrl: jest.fn(
      async ({ key }: { key: string }) => `https://storj.test/get/${key}`,
    ),
    headObjectSize: jest.fn(async () => 4_200_000),
    deleteObjectSafe: jest.fn(async () => undefined),
  } as unknown as StorjS3Service;

  const prismaMock = {
    studioStoreAsset: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
  } as unknown as PrismaService;

  const service = new StudioStoreService(prismaMock, storjMock);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('lists READY assets filtered by category & query with presigned preview URLs', async () => {
    const row = makeStoreAsset();
    (prismaMock.studioStoreAsset.findMany as jest.Mock).mockResolvedValueOnce([
      row,
    ]);

    const res = await service.listAssets({
      category: 'video_overlay',
      q: 'Light Leak',
    });

    expect(prismaMock.studioStoreAsset.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: StudioCloudObjectStatus.READY,
          category: StudioStoreAssetCategory.VIDEO_OVERLAY,
        }),
      }),
    );
    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toMatchObject({
      id: row.id,
      category: 'video_overlay',
      file_size_bytes: 4_200_000,
      default_blend_mode: 'screen',
      preview_url: `https://storj.test/get/${row.previewS3Key}`,
    });
  });

  it('generates presigned download URL and increments downloadCount', async () => {
    const row = makeStoreAsset();
    (prismaMock.studioStoreAsset.findFirst as jest.Mock).mockResolvedValueOnce(
      row,
    );
    (prismaMock.studioStoreAsset.update as jest.Mock).mockResolvedValueOnce({
      ...row,
      downloadCount: 4,
    });

    const res = await service.getDownloadUrl(row.id);

    expect(res.download_url).toBe(`https://storj.test/get/${row.s3Key}`);
    expect(res.checksum_sha256).toBe(row.checksumSha256);
    expect(prismaMock.studioStoreAsset.update).toHaveBeenCalledWith({
      where: { id: row.id },
      data: { downloadCount: { increment: 1 } },
    });
  });

  it('throws NotFoundException when requesting download URL for unknown asset', async () => {
    (prismaMock.studioStoreAsset.findFirst as jest.Mock).mockResolvedValueOnce(
      null,
    );
    await expect(service.getDownloadUrl('missing-id')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('initializes Admin presigned PUT upload with optional preview thumbnail', async () => {
    (prismaMock.studioStoreAsset.create as jest.Mock).mockImplementationOnce(
      async ({ data }: { data: Record<string, unknown> }) =>
        makeStoreAsset({
          id: 'new-asset-1',
          slug: String(data.slug),
          s3Key: String(data.s3Key),
          previewS3Key: (data.previewS3Key as string | null) ?? null,
          status: StudioCloudObjectStatus.PENDING,
        }),
    );

    const res = await service.adminInitUpload({
      slug: 'film-burn-01',
      title: 'Film Burn 35mm',
      category: 'video_overlay',
      file_name: 'film burn (4K).mp4',
      mime_type: 'video/mp4',
      file_size_bytes: 2_500_000,
      checksum_sha256: 'b'.repeat(64),
      default_blend_mode: 'screen',
      has_preview: true,
    });

    expect(res.asset_id).toBe('new-asset-1');
    expect(res.upload_url).toContain(
      'studio-store/video_overlay/film-burn-01-',
    );
    expect(res.preview_upload_url).toContain('/preview.jpg');
    expect(storjMock.createPresignedPutUrl).toHaveBeenCalledTimes(2);
  });

  it('verifies S3 object on complete and clears missing previewS3Key gracefully', async () => {
    const pending = makeStoreAsset({
      status: StudioCloudObjectStatus.PENDING,
    });
    (prismaMock.studioStoreAsset.findUnique as jest.Mock).mockResolvedValueOnce(
      pending,
    );
    (storjMock.headObjectSize as jest.Mock)
      .mockResolvedValueOnce(4_199_999)
      .mockResolvedValueOnce(null);
    (prismaMock.studioStoreAsset.update as jest.Mock).mockResolvedValueOnce({
      ...pending,
      status: StudioCloudObjectStatus.READY,
      fileSizeBytes: BigInt(4_199_999),
      previewS3Key: null,
    });

    const published = await service.adminCompleteUpload(pending.id, {
      checksum_sha256: 'c'.repeat(64),
    });

    expect(published.status).toBe(StudioCloudObjectStatus.READY);
    expect(published.file_size_bytes).toBe(4_199_999);
    expect(published.preview_url).toBeNull();
  });

  it('rejects adminCompleteUpload when S3 object is missing', async () => {
    const pending = makeStoreAsset({ status: StudioCloudObjectStatus.PENDING });
    (prismaMock.studioStoreAsset.findUnique as jest.Mock).mockResolvedValueOnce(
      pending,
    );
    (storjMock.headObjectSize as jest.Mock).mockResolvedValueOnce(null);

    await expect(service.adminCompleteUpload(pending.id, {})).rejects.toThrow(
      BadRequestException,
    );
  });

  it('deletes both asset & preview objects from Storj S3 and removes DB row', async () => {
    const row = makeStoreAsset();
    (prismaMock.studioStoreAsset.findUnique as jest.Mock).mockResolvedValueOnce(
      row,
    );
    (prismaMock.studioStoreAsset.delete as jest.Mock).mockResolvedValueOnce(
      row,
    );

    const res = await service.adminDeleteAsset(row.id);

    expect(res).toEqual({ deleted: true, asset_id: row.id });
    expect(storjMock.deleteObjectSafe).toHaveBeenCalledWith(row.s3Key);
    expect(storjMock.deleteObjectSafe).toHaveBeenCalledWith(row.previewS3Key);
    expect(prismaMock.studioStoreAsset.delete).toHaveBeenCalledWith({
      where: { id: row.id },
    });
  });

  it('validates AdminInitStoreAssetUploadDto constraints cleanly', async () => {
    const validDto = plainToInstance(AdminInitStoreAssetUploadDto, {
      slug: 'warm-lut',
      title: 'Warm Cinema LUT',
      category: 'color_lut',
      file_name: 'warm.cube',
      mime_type: 'application/octet-stream',
      file_size_bytes: 120_000,
      checksum_sha256: 'd'.repeat(64),
    });
    expect(await validate(validDto)).toHaveLength(0);

    const invalidDto = plainToInstance(AdminInitStoreAssetUploadDto, {
      slug: 'bad',
      title: 'Too Big',
      category: 'invalid_cat',
      file_name: 'huge.mp4',
      mime_type: 'video/mp4',
      file_size_bytes: MAX_STORE_ASSET_BYTES + 1,
      checksum_sha256: 'd'.repeat(64),
    });
    expect((await validate(invalidDto)).length).toBeGreaterThanOrEqual(2);
  });
});
