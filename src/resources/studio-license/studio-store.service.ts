import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  StudioCloudObjectStatus,
  StudioStoreAsset,
  StudioStoreAssetCategory,
} from '@prisma/client';
import { randomBytes } from 'crypto';
import { PrismaService } from 'src/prisma/prisma.service';
import {
  AdminCompleteStoreAssetUploadDto,
  AdminInitStoreAssetUploadDto,
  AdminPatchStoreAssetDto,
  ListStoreAssetsQueryDto,
  MAX_STORE_ASSET_BYTES,
  StudioStoreCategoryWire,
} from 'src/resources/studio-license/dto/studio-store.dto';
import { StorjS3Service } from 'src/resources/studio-license/storj-s3.service';

const CATEGORY_TO_PRISMA: Record<
  StudioStoreCategoryWire,
  StudioStoreAssetCategory
> = {
  video_overlay: StudioStoreAssetCategory.VIDEO_OVERLAY,
  color_lut: StudioStoreAssetCategory.COLOR_LUT,
  sfx: StudioStoreAssetCategory.SFX,
  font: StudioStoreAssetCategory.FONT,
  camera_fx: StudioStoreAssetCategory.CAMERA_FX,
  transition: StudioStoreAssetCategory.TRANSITION,
  kinetic_text: StudioStoreAssetCategory.KINETIC_TEXT,
  motion: StudioStoreAssetCategory.MOTION,
};

const PRISMA_TO_CATEGORY: Record<
  StudioStoreAssetCategory,
  StudioStoreCategoryWire
> = {
  [StudioStoreAssetCategory.VIDEO_OVERLAY]: 'video_overlay',
  [StudioStoreAssetCategory.COLOR_LUT]: 'color_lut',
  [StudioStoreAssetCategory.SFX]: 'sfx',
  [StudioStoreAssetCategory.FONT]: 'font',
  [StudioStoreAssetCategory.CAMERA_FX]: 'camera_fx',
  [StudioStoreAssetCategory.TRANSITION]: 'transition',
  [StudioStoreAssetCategory.KINETIC_TEXT]: 'kinetic_text',
  [StudioStoreAssetCategory.MOTION]: 'motion',
};

export interface SerializedStudioStoreAsset {
  id: string;
  slug: string;
  preset_key: string | null;
  title: string;
  description: string;
  category: StudioStoreCategoryWire;
  sub_category: string;
  tags: string[];
  accent_color: string;
  file_name: string;
  preview_url: string | null;
  file_size_bytes: number;
  duration_sec: number | null;
  checksum_sha256: string;
  version: number;
  default_blend_mode: string | null;
  default_duration_sec: number | null;
  metadata: Record<string, unknown>;
  status: StudioCloudObjectStatus;
  is_featured: boolean;
  download_count: number;
  updated_at: string;
}

@Injectable()
export class StudioStoreService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storj: StorjS3Service,
  ) {}

  private sanitizeSlug(raw: string): string {
    const cleaned = (raw || '')
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 72);
    return cleaned || `asset-${Date.now().toString(36)}`;
  }

  private sanitizeFileName(raw: string): string {
    const base = (raw || 'asset.bin').split(/[\\/]/).pop() || 'asset.bin';
    const cleaned = base
      .replace(/[^a-zA-Z0-9._-]+/g, '_')
      .replace(/^\.+/, '')
      .slice(0, 120);
    return cleaned || 'asset.bin';
  }

  private sanitizeTags(raw: string[] | undefined): string[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of raw) {
      const cleaned = String(item || '')
        .trim()
        .slice(0, 48);
      if (!cleaned) continue;
      const key = cleaned.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(cleaned);
      if (out.length >= 16) break;
    }
    return out;
  }

  private async serializeAsset(
    row: StudioStoreAsset,
  ): Promise<SerializedStudioStoreAsset> {
    let previewUrl: string | null = null;
    if (this.storj.isConfigured()) {
      if (row.previewS3Key) {
        previewUrl = await this.storj.createPresignedGetUrl({
          key: row.previewS3Key,
          expiresSec: 3600,
          inlineContentType: 'image/jpeg',
        });
      } else if (row.category === StudioStoreAssetCategory.SFX) {
        // Allow direct inline audition of Cloud SFX packs before downloading.
        previewUrl = await this.storj.createPresignedGetUrl({
          key: row.s3Key,
          expiresSec: 3600,
          inlineContentType: row.mimeType || 'audio/wav',
        });
      }
    }

    const tags = Array.isArray(row.tags)
      ? row.tags.map((item) => String(item)).filter(Boolean)
      : [];
    const metadata =
      row.metadata &&
      typeof row.metadata === 'object' &&
      !Array.isArray(row.metadata)
        ? (row.metadata as Record<string, unknown>)
        : {};

    return {
      id: row.id,
      slug: row.slug,
      preset_key: row.presetKey,
      title: row.title,
      description: row.description,
      category: PRISMA_TO_CATEGORY[row.category],
      sub_category: row.subCategory,
      tags,
      accent_color: row.accentColor,
      file_name: row.fileName,
      preview_url: previewUrl,
      file_size_bytes: Number(row.fileSizeBytes),
      duration_sec: row.durationSec,
      checksum_sha256: row.checksumSha256,
      version: row.version,
      default_blend_mode: row.defaultBlendMode,
      default_duration_sec: row.defaultDurationSec,
      metadata,
      status: row.status,
      is_featured: row.isFeatured,
      download_count: row.downloadCount,
      updated_at: row.updatedAt.toISOString(),
    };
  }

  async listAssets(
    query: ListStoreAssetsQueryDto = {},
    options: { includePending?: boolean } = {},
  ): Promise<{ items: SerializedStudioStoreAsset[] }> {
    const where: Prisma.StudioStoreAssetWhereInput = options.includePending
      ? {
          status: {
            in: [
              StudioCloudObjectStatus.READY,
              StudioCloudObjectStatus.PENDING,
            ],
          },
        }
      : { status: StudioCloudObjectStatus.READY };

    if (query.category) {
      where.category = CATEGORY_TO_PRISMA[query.category];
    }

    const q = (query.q || '').trim();
    if (q) {
      where.OR = [
        { title: { contains: q, mode: 'insensitive' } },
        { description: { contains: q, mode: 'insensitive' } },
        { slug: { contains: q, mode: 'insensitive' } },
        { subCategory: { contains: q, mode: 'insensitive' } },
      ];
    }

    const rows = await this.prisma.studioStoreAsset.findMany({
      where,
      orderBy: [{ isFeatured: 'desc' }, { updatedAt: 'desc' }],
      take: 500,
    });

    const items = await Promise.all(
      rows.map((row) => this.serializeAsset(row)),
    );
    return { items };
  }

  async getDownloadUrl(assetId: string): Promise<{
    asset_id: string;
    download_url: string;
    file_name: string;
    file_size_bytes: number;
    checksum_sha256: string;
    version: number;
  }> {
    const row = await this.prisma.studioStoreAsset.findFirst({
      where: {
        id: assetId,
        status: StudioCloudObjectStatus.READY,
      },
    });
    if (!row) {
      throw new NotFoundException('Không tìm thấy tài nguyên trong kho S3.');
    }

    const downloadUrl = await this.storj.createPresignedGetUrl({
      key: row.s3Key,
      expiresSec: 3600,
      downloadFileName: row.fileName,
    });

    await this.prisma.studioStoreAsset.update({
      where: { id: row.id },
      data: { downloadCount: { increment: 1 } },
    });

    return {
      asset_id: row.id,
      download_url: downloadUrl,
      file_name: row.fileName,
      file_size_bytes: Number(row.fileSizeBytes),
      checksum_sha256: row.checksumSha256,
      version: row.version,
    };
  }

  async adminInitUpload(dto: AdminInitStoreAssetUploadDto): Promise<{
    asset_id: string;
    slug: string;
    upload_url: string;
    preview_upload_url: string | null;
    content_type: string;
  }> {
    const prismaCategory = CATEGORY_TO_PRISMA[dto.category];
    if (!prismaCategory) {
      throw new BadRequestException(`Danh mục không hợp lệ: ${dto.category}`);
    }
    if (
      !dto.file_size_bytes ||
      dto.file_size_bytes <= 0 ||
      dto.file_size_bytes > MAX_STORE_ASSET_BYTES
    ) {
      throw new BadRequestException(
        'Kích thước tệp tài nguyên phải nằm trong khoảng 1B - 500MB.',
      );
    }

    const baseSlug = this.sanitizeSlug(dto.slug || dto.title);
    const uniqueSuffix = `${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
    const slug = `${baseSlug}-${uniqueSuffix}`.slice(0, 96);
    const safeName = this.sanitizeFileName(dto.file_name);
    const s3Key = `studio-store/${dto.category}/${slug}/${safeName}`;
    const wantsPreview = Boolean(dto.has_preview);
    const previewS3Key = wantsPreview
      ? `studio-store/${dto.category}/${slug}/preview.jpg`
      : null;

    const uploadUrl = await this.storj.createPresignedPutUrl({
      key: s3Key,
      contentType: dto.mime_type.trim(),
      expiresSec: 1800,
    });

    const previewUploadUrl = previewS3Key
      ? await this.storj.createPresignedPutUrl({
          key: previewS3Key,
          contentType: 'image/jpeg',
          expiresSec: 1800,
        })
      : null;

    const created = await this.prisma.studioStoreAsset.create({
      data: {
        slug,
        presetKey: dto.preset_key?.trim().slice(0, 64) || null,
        title: dto.title.trim().slice(0, 160),
        description: (dto.description || '').trim().slice(0, 500),
        category: prismaCategory,
        subCategory: (dto.sub_category || 'featured').trim().slice(0, 64),
        tags: this.sanitizeTags(dto.tags),
        accentColor: (dto.accent_color || '#f59e0b').trim().slice(0, 24),
        fileName: safeName,
        mimeType: dto.mime_type.trim().slice(0, 120),
        s3Key,
        previewS3Key,
        fileSizeBytes: BigInt(dto.file_size_bytes),
        durationSec: dto.duration_sec ?? null,
        checksumSha256: dto.checksum_sha256.trim().slice(0, 64),
        defaultBlendMode: dto.default_blend_mode ?? null,
        defaultDurationSec:
          dto.default_duration_sec ?? dto.duration_sec ?? null,
        metadata: (dto.metadata ?? {}) as Prisma.InputJsonValue,
        isFeatured: Boolean(dto.is_featured),
        status: StudioCloudObjectStatus.PENDING,
      },
    });

    return {
      asset_id: created.id,
      slug: created.slug,
      upload_url: uploadUrl,
      preview_upload_url: previewUploadUrl,
      content_type: created.mimeType,
    };
  }

  async adminCompleteUpload(
    assetId: string,
    dto: AdminCompleteStoreAssetUploadDto,
  ): Promise<SerializedStudioStoreAsset> {
    const existing = await this.prisma.studioStoreAsset.findUnique({
      where: { id: assetId },
    });
    if (!existing) {
      throw new NotFoundException('Không tìm thấy tài nguyên chờ xác nhận.');
    }

    const actualSize = await this.storj.headObjectSize(existing.s3Key);
    if (actualSize === null || actualSize <= 0) {
      throw new BadRequestException(
        'Không tìm thấy tệp đã tải lên trên Storj S3. Vui lòng thử tải lên lại.',
      );
    }

    let resolvedPreviewKey = existing.previewS3Key;
    if (resolvedPreviewKey) {
      const previewSize = await this.storj.headObjectSize(resolvedPreviewKey);
      if (previewSize === null || previewSize <= 0) {
        resolvedPreviewKey = null;
      }
    }

    const updated = await this.prisma.studioStoreAsset.update({
      where: { id: existing.id },
      data: {
        status: StudioCloudObjectStatus.READY,
        fileSizeBytes: BigInt(actualSize),
        previewS3Key: resolvedPreviewKey,
        checksumSha256:
          dto.checksum_sha256?.trim().slice(0, 64) || existing.checksumSha256,
      },
    });

    return this.serializeAsset(updated);
  }

  async adminPatchAsset(
    assetId: string,
    dto: AdminPatchStoreAssetDto,
  ): Promise<SerializedStudioStoreAsset> {
    const existing = await this.prisma.studioStoreAsset.findUnique({
      where: { id: assetId },
    });
    if (!existing) {
      throw new NotFoundException('Không tìm thấy tài nguyên trong kho S3.');
    }

    const data: Prisma.StudioStoreAssetUpdateInput = {};
    if (dto.title !== undefined) data.title = dto.title.trim().slice(0, 160);
    if (dto.description !== undefined) {
      data.description = dto.description.trim().slice(0, 500);
    }
    if (dto.sub_category !== undefined) {
      data.subCategory = dto.sub_category.trim().slice(0, 64) || 'featured';
    }
    if (dto.tags !== undefined) {
      data.tags = this.sanitizeTags(dto.tags);
    }
    if (dto.accent_color !== undefined) {
      data.accentColor = dto.accent_color.trim().slice(0, 24) || '#f59e0b';
    }
    if (dto.default_blend_mode !== undefined) {
      data.defaultBlendMode = dto.default_blend_mode;
    }
    if (dto.default_duration_sec !== undefined) {
      data.defaultDurationSec = dto.default_duration_sec;
    }
    if (dto.is_featured !== undefined) {
      data.isFeatured = dto.is_featured;
    }

    const updated = await this.prisma.studioStoreAsset.update({
      where: { id: existing.id },
      data,
    });

    return this.serializeAsset(updated);
  }

  async adminDeleteAsset(assetId: string): Promise<{
    deleted: boolean;
    asset_id: string;
  }> {
    const existing = await this.prisma.studioStoreAsset.findUnique({
      where: { id: assetId },
    });
    if (!existing) {
      throw new NotFoundException('Không tìm thấy tài nguyên cần xóa.');
    }

    await Promise.all([
      this.storj.deleteObjectSafe(existing.s3Key),
      this.storj.deleteObjectSafe(existing.previewS3Key),
    ]);

    await this.prisma.studioStoreAsset.delete({
      where: { id: existing.id },
    });

    return { deleted: true, asset_id: existing.id };
  }
}
