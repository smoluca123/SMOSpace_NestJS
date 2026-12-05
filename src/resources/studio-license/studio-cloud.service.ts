import {
  BadRequestException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import {
  Prisma,
  StudioCloudMediaAsset,
  StudioCloudMediaCategory,
  StudioCloudObjectStatus,
  StudioCloudPreset,
  StudioCloudPreviewVideo,
  StudioCloudProject,
  StudioCloudWorkspace,
} from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { PrismaService } from 'src/prisma/prisma.service';
import {
  CommitCloudMediaUploadDto,
  CommitCloudProjectUploadDto,
  InitCloudMediaUploadDto,
  InitCloudPreviewUploadDto,
  InitCloudProjectUploadDto,
  ListCloudMediaQueryDto,
  PatchCloudMediaDto,
  PatchCloudPreviewDto,
  UpsertCloudPresetDto,
} from 'src/resources/studio-license/dto/studio-cloud.dto';
import {
  assertCanMutateWorkspaceObject,
  canMutateWorkspaceObject,
  StudioAuthContext,
} from 'src/resources/studio-license/guards/studio-license-auth.guard';
import { StorjS3Service } from 'src/resources/studio-license/storj-s3.service';
import {
  formatLicenseActorLabel,
  generateShareToken,
} from 'src/resources/studio-license/studio-license.policy';

const MULTIPART_THRESHOLD_BYTES = 50 * 1024 * 1024; // 50 MiB

function sanitizeStorageFileName(raw: string, fallback = 'file.bin'): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 120);
  return cleaned || fallback;
}

function mediaCategoryFolder(category: StudioCloudMediaCategory): string {
  if (category === StudioCloudMediaCategory.BACKGROUND_VIDEO)
    return 'backgrounds';
  if (category === StudioCloudMediaCategory.BGM_AUDIO) return 'bgm';
  return 'memes';
}

function formatGb(bytes: bigint): string {
  return (Number(bytes) / (1024 * 1024 * 1024)).toFixed(2);
}

@Injectable()
export class StudioCloudService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storj: StorjS3Service,
  ) {}

  private assertQuotaAvailable(
    workspace: StudioCloudWorkspace,
    additionalBytes: bigint,
  ): void {
    if (additionalBytes <= BigInt(0)) return;
    const projected = workspace.storageUsedBytes + additionalBytes;
    if (
      workspace.storageLimitBytes <= BigInt(0) ||
      projected > workspace.storageLimitBytes
    ) {
      throw new PayloadTooLargeException({
        error_code: 'STORAGE_QUOTA_EXCEEDED',
        message: `Dung lượng Cloud Workspace không đủ (${formatGb(workspace.storageUsedBytes)} / ${formatGb(workspace.storageLimitBytes)} GB). Hãy xóa bớt tệp cũ hoặc nâng cấp dung lượng.`,
      });
    }
  }

  private async adjustWorkspaceUsage(
    tx: Prisma.TransactionClient,
    workspaceId: string,
    deltaBytes: bigint,
    enforceLimit = false,
  ): Promise<StudioCloudWorkspace> {
    const ws = await tx.studioCloudWorkspace.findUnique({
      where: { id: workspaceId },
    });
    if (!ws) {
      throw new NotFoundException('Cloud Workspace không tồn tại.');
    }
    if (enforceLimit && deltaBytes > BigInt(0)) {
      this.assertQuotaAvailable(ws, deltaBytes);
    }
    const nextUsed =
      ws.storageUsedBytes + deltaBytes < BigInt(0)
        ? BigInt(0)
        : ws.storageUsedBytes + deltaBytes;

    return tx.studioCloudWorkspace.update({
      where: { id: workspaceId },
      data: { storageUsedBytes: nextUsed },
    });
  }

  // ==================== QUOTA & BREAKDOWN ====================

  async getQuota(ctx: StudioAuthContext) {
    const wsId = ctx.workspace.id;
    const [
      workspace,
      presetsAgg,
      projectsAgg,
      bgAgg,
      memeAgg,
      bgmAgg,
      previewsAgg,
    ] = await Promise.all([
      this.prisma.studioCloudWorkspace.findUnique({ where: { id: wsId } }),
      this.prisma.studioCloudPreset.aggregate({
        where: { workspaceId: wsId },
        _count: { id: true },
        _sum: { sizeBytes: true },
      }),
      this.prisma.studioCloudProject.aggregate({
        where: { workspaceId: wsId, status: StudioCloudObjectStatus.READY },
        _count: { id: true },
        _sum: { sizeBytes: true },
      }),
      this.prisma.studioCloudMediaAsset.aggregate({
        where: {
          workspaceId: wsId,
          status: StudioCloudObjectStatus.READY,
          category: StudioCloudMediaCategory.BACKGROUND_VIDEO,
        },
        _count: { id: true },
        _sum: { sizeBytes: true, thumbnailSizeBytes: true },
      }),
      this.prisma.studioCloudMediaAsset.aggregate({
        where: {
          workspaceId: wsId,
          status: StudioCloudObjectStatus.READY,
          category: StudioCloudMediaCategory.MEME_VIDEO,
        },
        _count: { id: true },
        _sum: { sizeBytes: true, thumbnailSizeBytes: true },
      }),
      this.prisma.studioCloudMediaAsset.aggregate({
        where: {
          workspaceId: wsId,
          status: StudioCloudObjectStatus.READY,
          category: StudioCloudMediaCategory.BGM_AUDIO,
        },
        _count: { id: true },
        _sum: { sizeBytes: true, thumbnailSizeBytes: true },
      }),
      this.prisma.studioCloudPreviewVideo.aggregate({
        where: { workspaceId: wsId, status: StudioCloudObjectStatus.READY },
        _count: { id: true },
        _sum: { sizeBytes: true, thumbnailSizeBytes: true },
      }),
    ]);

    const activeWs = workspace ?? ctx.workspace;
    return {
      workspace_id: activeWs.id,
      workspace_name: activeWs.name,
      storage_used_bytes: Number(activeWs.storageUsedBytes),
      storage_limit_bytes: Number(activeWs.storageLimitBytes),
      breakdown: {
        presets_bytes: Number(presetsAgg._sum.sizeBytes ?? BigInt(0)),
        presets_count: presetsAgg._count.id,
        projects_bytes: Number(projectsAgg._sum.sizeBytes ?? BigInt(0)),
        projects_count: projectsAgg._count.id,
        backgrounds_bytes: Number(
          (bgAgg._sum.sizeBytes ?? BigInt(0)) +
            (bgAgg._sum.thumbnailSizeBytes ?? BigInt(0)),
        ),
        backgrounds_count: bgAgg._count.id,
        memes_bytes: Number(
          (memeAgg._sum.sizeBytes ?? BigInt(0)) +
            (memeAgg._sum.thumbnailSizeBytes ?? BigInt(0)),
        ),
        memes_count: memeAgg._count.id,
        bgm_bytes: Number(
          (bgmAgg._sum.sizeBytes ?? BigInt(0)) +
            (bgmAgg._sum.thumbnailSizeBytes ?? BigInt(0)),
        ),
        bgm_count: bgmAgg._count.id,
        previews_bytes: Number(
          (previewsAgg._sum.sizeBytes ?? BigInt(0)) +
            (previewsAgg._sum.thumbnailSizeBytes ?? BigInt(0)),
        ),
        previews_count: previewsAgg._count.id,
      },
    };
  }

  // ==================== CLOUD PRESETS ====================

  private mapPreset(row: StudioCloudPreset, ctx: StudioAuthContext) {
    return {
      id: row.id,
      name: row.name,
      config:
        row.configJson && typeof row.configJson === 'object'
          ? (row.configJson as Record<string, unknown>)
          : {},
      cloud_refs:
        row.cloudRefsJson && typeof row.cloudRefsJson === 'object'
          ? (row.cloudRefsJson as Record<string, unknown>)
          : null,
      size_bytes: Number(row.sizeBytes),
      checksum_sha256: row.checksumSha256,
      version: row.version,
      created_by_label: row.createdByLabel || '',
      can_delete: canMutateWorkspaceObject(ctx, row.createdByLicenseId),
      created_at: row.createdAt.toISOString(),
      updated_at: row.updatedAt.toISOString(),
    };
  }

  async listPresets(ctx: StudioAuthContext) {
    const rows = await this.prisma.studioCloudPreset.findMany({
      where: { workspaceId: ctx.workspace.id },
      orderBy: { updatedAt: 'desc' },
    });
    return rows.map((row) => this.mapPreset(row, ctx));
  }

  async upsertPreset(ctx: StudioAuthContext, dto: UpsertCloudPresetDto) {
    const wsId = ctx.workspace.id;
    const serialized = Buffer.from(
      JSON.stringify({
        name: dto.name.trim(),
        config: dto.config,
        cloud_refs: dto.cloud_refs ?? null,
      }),
      'utf8',
    );
    const computedChecksum =
      dto.checksum_sha256?.trim() ||
      createHash('sha256').update(serialized).digest('hex');

    let existing: StudioCloudPreset | null = null;
    if (dto.cloud_id?.trim()) {
      existing = await this.prisma.studioCloudPreset.findFirst({
        where: { id: dto.cloud_id.trim(), workspaceId: wsId },
      });
      if (existing) {
        assertCanMutateWorkspaceObject(ctx, existing.createdByLicenseId);
      }
    }

    const presetId = existing?.id ?? randomUUID();
    const storageKey = `workspaces/${wsId}/presets/${presetId}.json`;

    // Check quota before writing backup to Storj.
    const estimatedDelta =
      BigInt(serialized.byteLength) - (existing?.sizeBytes ?? BigInt(0));
    if (estimatedDelta > BigInt(0)) {
      const currentWs =
        (await this.prisma.studioCloudWorkspace.findUnique({
          where: { id: wsId },
        })) ?? ctx.workspace;
      this.assertQuotaAvailable(currentWs, estimatedDelta);
    }

    let finalSizeBytes = serialized.byteLength;
    let persistedStorageKey: string | null = existing?.storageKey ?? null;
    if (this.storj.isConfigured()) {
      finalSizeBytes = await this.storj.putJsonObject(storageKey, {
        id: presetId,
        name: dto.name.trim(),
        config: dto.config,
        cloud_refs: dto.cloud_refs ?? null,
        checksum_sha256: computedChecksum,
        updated_at: new Date().toISOString(),
      });
      persistedStorageKey = storageKey;
    }

    const actorLabel = formatLicenseActorLabel(ctx.license);
    const { saved, workspace } = await this.prisma.$transaction(async (tx) => {
      const delta = BigInt(finalSizeBytes) - (existing?.sizeBytes ?? BigInt(0));
      const updatedWs = await this.adjustWorkspaceUsage(
        tx,
        wsId,
        delta,
        delta > BigInt(0),
      );

      const row = existing
        ? await tx.studioCloudPreset.update({
            where: { id: existing.id },
            data: {
              name: dto.name.trim(),
              configJson: dto.config as Prisma.InputJsonValue,
              cloudRefsJson: dto.cloud_refs
                ? (dto.cloud_refs as Prisma.InputJsonValue)
                : Prisma.JsonNull,
              storageKey: persistedStorageKey,
              sizeBytes: BigInt(finalSizeBytes),
              checksumSha256: computedChecksum,
              version: existing.version + 1,
            },
          })
        : await tx.studioCloudPreset.create({
            data: {
              id: presetId,
              workspaceId: wsId,
              name: dto.name.trim(),
              configJson: dto.config as Prisma.InputJsonValue,
              cloudRefsJson: dto.cloud_refs
                ? (dto.cloud_refs as Prisma.InputJsonValue)
                : Prisma.JsonNull,
              storageKey: persistedStorageKey,
              sizeBytes: BigInt(finalSizeBytes),
              checksumSha256: computedChecksum,
              version: 1,
              createdByLicenseId: ctx.license.id,
              createdByLabel: actorLabel,
            },
          });

      return { saved: row, workspace: updatedWs };
    });

    return {
      item: this.mapPreset(saved, ctx),
      storage_used_bytes: Number(workspace.storageUsedBytes),
      storage_limit_bytes: Number(workspace.storageLimitBytes),
    };
  }

  async deletePreset(ctx: StudioAuthContext, presetId: string) {
    const existing = await this.prisma.studioCloudPreset.findFirst({
      where: { id: presetId, workspaceId: ctx.workspace.id },
    });
    if (!existing) {
      throw new NotFoundException('Preset không tồn tại trên Cloud Workspace.');
    }
    assertCanMutateWorkspaceObject(ctx, existing.createdByLicenseId);

    const workspace = await this.prisma.$transaction(async (tx) => {
      await tx.studioCloudPreset.delete({ where: { id: existing.id } });
      return this.adjustWorkspaceUsage(
        tx,
        ctx.workspace.id,
        -existing.sizeBytes,
      );
    });

    await this.storj.deleteObjectSafe(existing.storageKey);

    return {
      deleted: true,
      storage_used_bytes: Number(workspace.storageUsedBytes),
      storage_limit_bytes: Number(workspace.storageLimitBytes),
    };
  }

  // ==================== CLOUD PROJECTS (.tsproj) ====================

  private mapProject(row: StudioCloudProject, ctx: StudioAuthContext) {
    return {
      id: row.id,
      name: row.name,
      source_url: row.sourceUrl,
      post_code: row.postCode,
      box_count: row.boxCount,
      bundle_external_media: row.bundleExternalMedia,
      size_bytes: Number(row.sizeBytes),
      checksum_sha256: row.checksumSha256,
      version: row.version,
      schema_version: row.schemaVersion,
      created_by_label: row.createdByLabel || '',
      can_delete: canMutateWorkspaceObject(ctx, row.createdByLicenseId),
      created_at: row.createdAt.toISOString(),
      updated_at: row.updatedAt.toISOString(),
    };
  }

  async listProjects(ctx: StudioAuthContext) {
    const rows = await this.prisma.studioCloudProject.findMany({
      where: {
        workspaceId: ctx.workspace.id,
        status: StudioCloudObjectStatus.READY,
      },
      orderBy: { updatedAt: 'desc' },
    });
    return rows.map((row) => this.mapProject(row, ctx));
  }

  async initProjectUpload(
    ctx: StudioAuthContext,
    dto: InitCloudProjectUploadDto,
  ) {
    const wsId = ctx.workspace.id;
    const workspace =
      (await this.prisma.studioCloudWorkspace.findUnique({
        where: { id: wsId },
      })) ?? ctx.workspace;

    let existing: StudioCloudProject | null = null;
    if (dto.cloud_id?.trim()) {
      existing = await this.prisma.studioCloudProject.findFirst({
        where: { id: dto.cloud_id.trim(), workspaceId: wsId },
      });
      if (existing) {
        assertCanMutateWorkspaceObject(ctx, existing.createdByLicenseId);
      }
    }

    const oldBytes =
      existing && existing.status === StudioCloudObjectStatus.READY
        ? existing.sizeBytes
        : BigInt(0);
    const delta = BigInt(dto.size_bytes) - oldBytes;
    if (delta > BigInt(0)) {
      this.assertQuotaAvailable(workspace, delta);
    }

    const objectId = existing?.id ?? randomUUID();
    const nextVersion = existing ? existing.version + 1 : 1;
    const storageKey = `workspaces/${wsId}/projects/${objectId}/v${nextVersion}_${Date.now()}.tsproj`;

    if (!existing) {
      await this.prisma.studioCloudProject.create({
        data: {
          id: objectId,
          workspaceId: wsId,
          name: dto.name.trim(),
          sourceUrl: dto.source_url?.trim() || null,
          postCode: dto.post_code?.trim() || null,
          boxCount: dto.box_count ?? 0,
          bundleExternalMedia: dto.bundle_external_media ?? false,
          storageKey,
          sizeBytes: BigInt(dto.size_bytes),
          checksumSha256: dto.checksum_sha256.trim(),
          version: 1,
          schemaVersion: dto.schema_version ?? 1,
          status: StudioCloudObjectStatus.PENDING,
          createdByLicenseId: ctx.license.id,
          createdByLabel: formatLicenseActorLabel(ctx.license),
        },
      });
    }

    if (dto.size_bytes > MULTIPART_THRESHOLD_BYTES) {
      const mp = await this.storj.initMultipartUpload({
        key: storageKey,
        contentType: 'application/zip',
        totalSizeBytes: dto.size_bytes,
      });
      return {
        object_id: objectId,
        storage_key: storageKey,
        version: nextVersion,
        upload_mode: 'multipart',
        upload_id: mp.upload_id,
        part_size_bytes: mp.part_size_bytes,
        parts: mp.parts,
      };
    }

    const uploadUrl = await this.storj.createPresignedPutUrl({
      key: storageKey,
      contentType: 'application/zip',
    });

    return {
      object_id: objectId,
      storage_key: storageKey,
      version: nextVersion,
      upload_mode: 'single',
      upload_url: uploadUrl,
    };
  }

  async commitProjectUpload(
    ctx: StudioAuthContext,
    projectId: string,
    dto: CommitCloudProjectUploadDto,
  ) {
    const wsId = ctx.workspace.id;
    const project = await this.prisma.studioCloudProject.findFirst({
      where: { id: projectId, workspaceId: wsId },
    });
    if (!project) {
      throw new NotFoundException('Không tìm thấy phiên upload Project.');
    }
    assertCanMutateWorkspaceObject(ctx, project.createdByLicenseId);

    const expectedPrefix = `workspaces/${wsId}/projects/${projectId}/`;
    if (!dto.storage_key.startsWith(expectedPrefix)) {
      throw new BadRequestException(
        'storage_key không hợp lệ cho Project này.',
      );
    }

    if (dto.upload_id && dto.parts && dto.parts.length > 0) {
      await this.storj.completeMultipartUpload({
        key: dto.storage_key,
        uploadId: dto.upload_id,
        parts: dto.parts,
      });
    }

    const actualSize = await this.storj.headObjectSize(dto.storage_key);
    if (actualSize === null) {
      throw new BadRequestException(
        'Tệp Project chưa tồn tại trên Storj S3. Vui lòng thử tải lại.',
      );
    }

    const previousStorageKey = project.storageKey;
    const wasReady = project.status === StudioCloudObjectStatus.READY;
    const delta =
      BigInt(actualSize) - (wasReady ? project.sizeBytes : BigInt(0));

    const { updated, workspace } = await this.prisma.$transaction(
      async (tx) => {
        const ws = await this.adjustWorkspaceUsage(
          tx,
          wsId,
          delta,
          delta > BigInt(0),
        );
        const row = await tx.studioCloudProject.update({
          where: { id: project.id },
          data: {
            name: dto.name?.trim() || project.name,
            sourceUrl:
              dto.source_url !== undefined
                ? dto.source_url?.trim() || null
                : project.sourceUrl,
            postCode:
              dto.post_code !== undefined
                ? dto.post_code?.trim() || null
                : project.postCode,
            boxCount: dto.box_count ?? project.boxCount,
            bundleExternalMedia:
              dto.bundle_external_media ?? project.bundleExternalMedia,
            storageKey: dto.storage_key,
            sizeBytes: BigInt(actualSize),
            checksumSha256:
              dto.checksum_sha256?.trim() || project.checksumSha256,
            version: dto.version ?? project.version,
            status: StudioCloudObjectStatus.READY,
          },
        });
        return { updated: row, workspace: ws };
      },
    );

    if (previousStorageKey && previousStorageKey !== dto.storage_key) {
      await this.storj.deleteObjectSafe(previousStorageKey);
    }

    return {
      item: this.mapProject(updated, ctx),
      storage_used_bytes: Number(workspace.storageUsedBytes),
      storage_limit_bytes: Number(workspace.storageLimitBytes),
    };
  }

  async getProjectDownloadUrl(ctx: StudioAuthContext, projectId: string) {
    const project = await this.prisma.studioCloudProject.findFirst({
      where: {
        id: projectId,
        workspaceId: ctx.workspace.id,
        status: StudioCloudObjectStatus.READY,
      },
    });
    if (!project) {
      throw new NotFoundException(
        'Project không tồn tại trên Cloud Workspace.',
      );
    }

    const safeFileName = `${sanitizeStorageFileName(project.name, 'project')}.tsproj`;
    const downloadUrl = await this.storj.createPresignedGetUrl({
      key: project.storageKey,
      downloadFileName: safeFileName,
    });

    return {
      download_url: downloadUrl,
      name: project.name,
      version: project.version,
      checksum_sha256: project.checksumSha256,
      size_bytes: Number(project.sizeBytes),
    };
  }

  async deleteProject(ctx: StudioAuthContext, projectId: string) {
    const project = await this.prisma.studioCloudProject.findFirst({
      where: { id: projectId, workspaceId: ctx.workspace.id },
    });
    if (!project) {
      throw new NotFoundException(
        'Project không tồn tại trên Cloud Workspace.',
      );
    }
    assertCanMutateWorkspaceObject(ctx, project.createdByLicenseId);

    const reclaim =
      project.status === StudioCloudObjectStatus.READY
        ? -project.sizeBytes
        : BigInt(0);

    const workspace = await this.prisma.$transaction(async (tx) => {
      await tx.studioCloudProject.delete({ where: { id: project.id } });
      return this.adjustWorkspaceUsage(tx, ctx.workspace.id, reclaim);
    });

    await this.storj.deleteObjectSafe(project.storageKey);

    return {
      deleted: true,
      storage_used_bytes: Number(workspace.storageUsedBytes),
      storage_limit_bytes: Number(workspace.storageLimitBytes),
    };
  }

  // ==================== CLOUD MEDIA ASSETS ====================

  private async mapMedia(row: StudioCloudMediaAsset, ctx: StudioAuthContext) {
    let thumbnailUrl: string | null = null;
    if (row.thumbnailKey && this.storj.isConfigured()) {
      try {
        thumbnailUrl = await this.storj.createPresignedGetUrl({
          key: row.thumbnailKey,
          expiresSec: 3600,
          inlineContentType: 'image/jpeg',
        });
      } catch {
        thumbnailUrl = null;
      }
    }

    return {
      id: row.id,
      category: row.category,
      title: row.title,
      file_name: row.fileName,
      folder_tag: row.folderTag,
      mime_type: row.mimeType,
      size_bytes: Number(row.sizeBytes),
      duration_sec: row.durationSec,
      width: row.width,
      height: row.height,
      has_audio: row.hasAudio,
      checksum_sha256: row.checksumSha256,
      thumbnail_url: thumbnailUrl,
      created_by_label: row.createdByLabel || '',
      can_delete: canMutateWorkspaceObject(ctx, row.createdByLicenseId),
      created_at: row.createdAt.toISOString(),
      updated_at: row.updatedAt.toISOString(),
    };
  }

  async listMedia(ctx: StudioAuthContext, query: ListCloudMediaQueryDto) {
    const where: Prisma.StudioCloudMediaAssetWhereInput = {
      workspaceId: ctx.workspace.id,
      status: StudioCloudObjectStatus.READY,
    };
    if (query.category) {
      where.category = query.category;
    }
    if (query.folder_tag?.trim()) {
      where.folderTag = query.folder_tag.trim();
    }
    if (query.q?.trim()) {
      const term = query.q.trim();
      where.OR = [
        { title: { contains: term, mode: 'insensitive' } },
        { fileName: { contains: term, mode: 'insensitive' } },
        { folderTag: { contains: term, mode: 'insensitive' } },
      ];
    }

    const rows = await this.prisma.studioCloudMediaAsset.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 500,
    });

    return Promise.all(rows.map((row) => this.mapMedia(row, ctx)));
  }

  async initMediaUpload(ctx: StudioAuthContext, dto: InitCloudMediaUploadDto) {
    const wsId = ctx.workspace.id;
    const checksum = dto.checksum_sha256.trim().toLowerCase();

    // Workspace-level SHA-256 deduplication per category avoids wasting Storj space.
    const duplicate = await this.prisma.studioCloudMediaAsset.findFirst({
      where: {
        workspaceId: wsId,
        category: dto.category,
        checksumSha256: checksum,
        status: StudioCloudObjectStatus.READY,
      },
    });
    if (duplicate) {
      return {
        duplicate: true,
        existing_item: await this.mapMedia(duplicate, ctx),
      };
    }

    const workspace =
      (await this.prisma.studioCloudWorkspace.findUnique({
        where: { id: wsId },
      })) ?? ctx.workspace;
    const requestedThumbBytes = dto.has_thumbnail
      ? Math.max(0, dto.thumbnail_size_bytes ?? 0)
      : 0;
    this.assertQuotaAvailable(
      workspace,
      BigInt(dto.size_bytes) + BigInt(requestedThumbBytes),
    );

    const objectId = randomUUID();
    const safeName = sanitizeStorageFileName(dto.file_name, `${objectId}.bin`);
    const folder = mediaCategoryFolder(dto.category);
    const storageKey = `workspaces/${wsId}/media/${folder}/${objectId}_${safeName}`;
    const thumbnailKey = dto.has_thumbnail
      ? `workspaces/${wsId}/media/thumbs/${objectId}.jpg`
      : null;

    await this.prisma.studioCloudMediaAsset.create({
      data: {
        id: objectId,
        workspaceId: wsId,
        category: dto.category,
        title: dto.title.trim(),
        fileName: dto.file_name.trim(),
        folderTag: (dto.folder_tag ?? '').trim(),
        mimeType: dto.mime_type.trim(),
        storageKey,
        thumbnailKey,
        sizeBytes: BigInt(dto.size_bytes),
        thumbnailSizeBytes: BigInt(requestedThumbBytes),
        durationSec: dto.duration_sec ?? null,
        width: dto.width ?? null,
        height: dto.height ?? null,
        hasAudio: dto.has_audio ?? false,
        checksumSha256: checksum,
        status: StudioCloudObjectStatus.PENDING,
        createdByLicenseId: ctx.license.id,
        createdByLabel: formatLicenseActorLabel(ctx.license),
      },
    });

    const thumbnailUploadUrl = thumbnailKey
      ? await this.storj.createPresignedPutUrl({
          key: thumbnailKey,
          contentType: 'image/jpeg',
        })
      : null;

    if (dto.size_bytes > MULTIPART_THRESHOLD_BYTES) {
      const mp = await this.storj.initMultipartUpload({
        key: storageKey,
        contentType: dto.mime_type.trim(),
        totalSizeBytes: dto.size_bytes,
      });
      return {
        duplicate: false,
        object_id: objectId,
        storage_key: storageKey,
        upload_mode: 'multipart',
        upload_id: mp.upload_id,
        part_size_bytes: mp.part_size_bytes,
        parts: mp.parts,
        thumbnail_upload_url: thumbnailUploadUrl,
      };
    }

    const uploadUrl = await this.storj.createPresignedPutUrl({
      key: storageKey,
      contentType: dto.mime_type.trim(),
    });

    return {
      duplicate: false,
      object_id: objectId,
      storage_key: storageKey,
      upload_mode: 'single',
      upload_url: uploadUrl,
      thumbnail_upload_url: thumbnailUploadUrl,
    };
  }

  async commitMediaUpload(
    ctx: StudioAuthContext,
    assetId: string,
    dto: CommitCloudMediaUploadDto,
  ) {
    const wsId = ctx.workspace.id;
    const asset = await this.prisma.studioCloudMediaAsset.findFirst({
      where: { id: assetId, workspaceId: wsId },
    });
    if (!asset) {
      throw new NotFoundException('Không tìm thấy phiên upload Media.');
    }
    assertCanMutateWorkspaceObject(ctx, asset.createdByLicenseId);

    if (dto.upload_id && dto.parts && dto.parts.length > 0) {
      await this.storj.completeMultipartUpload({
        key: asset.storageKey,
        uploadId: dto.upload_id,
        parts: dto.parts,
      });
    }

    const actualSize = await this.storj.headObjectSize(asset.storageKey);
    if (actualSize === null) {
      throw new BadRequestException(
        'Tệp Media chưa tồn tại trên Storj S3. Vui lòng thử tải lại.',
      );
    }

    let actualThumbSize = 0;
    let verifiedThumbKey = asset.thumbnailKey;
    if (asset.thumbnailKey) {
      const headThumb = await this.storj.headObjectSize(asset.thumbnailKey);
      if (headThumb !== null) {
        actualThumbSize = headThumb;
      } else {
        verifiedThumbKey = null;
      }
    }

    const wasReady = asset.status === StudioCloudObjectStatus.READY;
    const nextTotal = BigInt(actualSize) + BigInt(actualThumbSize);
    const prevTotal = wasReady
      ? asset.sizeBytes + asset.thumbnailSizeBytes
      : BigInt(0);
    const delta = nextTotal - prevTotal;

    const { updated, workspace } = await this.prisma.$transaction(
      async (tx) => {
        const ws = await this.adjustWorkspaceUsage(
          tx,
          wsId,
          delta,
          delta > BigInt(0),
        );
        const row = await tx.studioCloudMediaAsset.update({
          where: { id: asset.id },
          data: {
            sizeBytes: BigInt(actualSize),
            thumbnailSizeBytes: BigInt(actualThumbSize),
            thumbnailKey: verifiedThumbKey,
            status: StudioCloudObjectStatus.READY,
          },
        });
        return { updated: row, workspace: ws };
      },
    );

    return {
      item: await this.mapMedia(updated, ctx),
      storage_used_bytes: Number(workspace.storageUsedBytes),
      storage_limit_bytes: Number(workspace.storageLimitBytes),
    };
  }

  async getMediaDownloadUrl(ctx: StudioAuthContext, assetId: string) {
    const asset = await this.prisma.studioCloudMediaAsset.findFirst({
      where: {
        id: assetId,
        workspaceId: ctx.workspace.id,
        status: StudioCloudObjectStatus.READY,
      },
    });
    if (!asset) {
      throw new NotFoundException('Tệp Media không tồn tại trên Cloud.');
    }

    const downloadUrl = await this.storj.createPresignedGetUrl({
      key: asset.storageKey,
      downloadFileName: sanitizeStorageFileName(asset.fileName),
    });

    return {
      download_url: downloadUrl,
      category: asset.category,
      file_name: asset.fileName,
      folder_tag: asset.folderTag,
      checksum_sha256: asset.checksumSha256,
      size_bytes: Number(asset.sizeBytes),
    };
  }

  async patchMedia(
    ctx: StudioAuthContext,
    assetId: string,
    dto: PatchCloudMediaDto,
  ) {
    const asset = await this.prisma.studioCloudMediaAsset.findFirst({
      where: {
        id: assetId,
        workspaceId: ctx.workspace.id,
        status: StudioCloudObjectStatus.READY,
      },
    });
    if (!asset) {
      throw new NotFoundException('Tệp Media không tồn tại trên Cloud.');
    }
    assertCanMutateWorkspaceObject(ctx, asset.createdByLicenseId);

    const updated = await this.prisma.studioCloudMediaAsset.update({
      where: { id: asset.id },
      data: {
        title: dto.title !== undefined ? dto.title.trim() : asset.title,
        folderTag:
          dto.folder_tag !== undefined
            ? dto.folder_tag.trim()
            : asset.folderTag,
      },
    });

    return this.mapMedia(updated, ctx);
  }

  async deleteMedia(ctx: StudioAuthContext, assetId: string) {
    const asset = await this.prisma.studioCloudMediaAsset.findFirst({
      where: { id: assetId, workspaceId: ctx.workspace.id },
    });
    if (!asset) {
      throw new NotFoundException('Tệp Media không tồn tại trên Cloud.');
    }
    assertCanMutateWorkspaceObject(ctx, asset.createdByLicenseId);

    const reclaim =
      asset.status === StudioCloudObjectStatus.READY
        ? -(asset.sizeBytes + asset.thumbnailSizeBytes)
        : BigInt(0);

    const workspace = await this.prisma.$transaction(async (tx) => {
      await tx.studioCloudMediaAsset.delete({ where: { id: asset.id } });
      return this.adjustWorkspaceUsage(tx, ctx.workspace.id, reclaim);
    });

    await Promise.all([
      this.storj.deleteObjectSafe(asset.storageKey),
      this.storj.deleteObjectSafe(asset.thumbnailKey),
    ]);

    return {
      deleted: true,
      storage_used_bytes: Number(workspace.storageUsedBytes),
      storage_limit_bytes: Number(workspace.storageLimitBytes),
    };
  }

  // ==================== CLOUD PREVIEW VIDEOS (720p · 30fps) ====================

  private async mapPreview(
    row: StudioCloudPreviewVideo,
    ctx: StudioAuthContext,
  ) {
    let thumbnailUrl: string | null = null;
    if (row.thumbnailKey && this.storj.isConfigured()) {
      try {
        thumbnailUrl = await this.storj.createPresignedGetUrl({
          key: row.thumbnailKey,
          expiresSec: 3600,
          inlineContentType: 'image/jpeg',
        });
      } catch {
        thumbnailUrl = this.storj.buildPreviewThumbUrl(row.shareToken);
      }
    }

    return {
      id: row.id,
      share_token: row.shareToken,
      share_url: this.storj.buildPreviewShareUrl(row.shareToken),
      title: row.title,
      post_code: row.postCode,
      aspect_ratio: row.aspectRatio,
      resolution: row.resolution,
      fps: row.fps,
      duration_sec: row.durationSec,
      size_bytes: Number(row.sizeBytes),
      view_count: row.viewCount,
      is_public: row.isPublic,
      thumbnail_url: thumbnailUrl,
      created_by_label: row.createdByLabel || '',
      can_delete: canMutateWorkspaceObject(ctx, row.createdByLicenseId),
      created_at: row.createdAt.toISOString(),
      expires_at: row.expiresAt?.toISOString() ?? null,
    };
  }

  async listPreviews(ctx: StudioAuthContext) {
    const rows = await this.prisma.studioCloudPreviewVideo.findMany({
      where: {
        workspaceId: ctx.workspace.id,
        status: StudioCloudObjectStatus.READY,
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return Promise.all(rows.map((row) => this.mapPreview(row, ctx)));
  }

  async initPreviewUpload(
    ctx: StudioAuthContext,
    dto: InitCloudPreviewUploadDto,
  ) {
    const wsId = ctx.workspace.id;
    const workspace =
      (await this.prisma.studioCloudWorkspace.findUnique({
        where: { id: wsId },
      })) ?? ctx.workspace;
    const thumbBytes = dto.has_thumbnail
      ? Math.max(0, dto.thumbnail_size_bytes ?? 0)
      : 0;
    this.assertQuotaAvailable(
      workspace,
      BigInt(dto.size_bytes) + BigInt(thumbBytes),
    );

    const objectId = randomUUID();
    let shareToken = generateShareToken();
    while (
      await this.prisma.studioCloudPreviewVideo.findUnique({
        where: { shareToken },
        select: { id: true },
      })
    ) {
      shareToken = generateShareToken();
    }

    const storageKey = `workspaces/${wsId}/previews/${objectId}.mp4`;
    const thumbnailKey = dto.has_thumbnail
      ? `workspaces/${wsId}/previews/${objectId}.jpg`
      : null;

    await this.prisma.studioCloudPreviewVideo.create({
      data: {
        id: objectId,
        workspaceId: wsId,
        shareToken,
        title: dto.title.trim(),
        postCode: dto.post_code?.trim() || null,
        aspectRatio: dto.aspect_ratio?.trim() || '9:16',
        resolution: dto.resolution?.trim() || '720x1280',
        fps: dto.fps ?? 30,
        durationSec: dto.duration_sec ?? 0,
        storageKey,
        thumbnailKey,
        sizeBytes: BigInt(dto.size_bytes),
        thumbnailSizeBytes: BigInt(thumbBytes),
        status: StudioCloudObjectStatus.PENDING,
        isPublic: true,
        createdByLicenseId: ctx.license.id,
        createdByLabel: formatLicenseActorLabel(ctx.license),
      },
    });

    const [uploadUrl, thumbnailUploadUrl] = await Promise.all([
      this.storj.createPresignedPutUrl({
        key: storageKey,
        contentType: 'video/mp4',
      }),
      thumbnailKey
        ? this.storj.createPresignedPutUrl({
            key: thumbnailKey,
            contentType: 'image/jpeg',
          })
        : Promise.resolve(null),
    ]);

    return {
      object_id: objectId,
      share_token: shareToken,
      share_url: this.storj.buildPreviewShareUrl(shareToken),
      storage_key: storageKey,
      upload_url: uploadUrl,
      thumbnail_upload_url: thumbnailUploadUrl,
    };
  }

  async commitPreviewUpload(ctx: StudioAuthContext, previewId: string) {
    const wsId = ctx.workspace.id;
    const preview = await this.prisma.studioCloudPreviewVideo.findFirst({
      where: { id: previewId, workspaceId: wsId },
    });
    if (!preview) {
      throw new NotFoundException('Không tìm thấy phiên upload Preview.');
    }
    assertCanMutateWorkspaceObject(ctx, preview.createdByLicenseId);

    const actualSize = await this.storj.headObjectSize(preview.storageKey);
    if (actualSize === null) {
      throw new BadRequestException(
        'Video Preview chưa tồn tại trên Storj S3. Vui lòng thử xuất lại.',
      );
    }

    let actualThumbSize = 0;
    let verifiedThumbKey = preview.thumbnailKey;
    if (preview.thumbnailKey) {
      const headThumb = await this.storj.headObjectSize(preview.thumbnailKey);
      if (headThumb !== null) {
        actualThumbSize = headThumb;
      } else {
        verifiedThumbKey = null;
      }
    }

    const wasReady = preview.status === StudioCloudObjectStatus.READY;
    const nextTotal = BigInt(actualSize) + BigInt(actualThumbSize);
    const prevTotal = wasReady
      ? preview.sizeBytes + preview.thumbnailSizeBytes
      : BigInt(0);
    const delta = nextTotal - prevTotal;

    const { updated, workspace } = await this.prisma.$transaction(
      async (tx) => {
        const ws = await this.adjustWorkspaceUsage(
          tx,
          wsId,
          delta,
          delta > BigInt(0),
        );
        const row = await tx.studioCloudPreviewVideo.update({
          where: { id: preview.id },
          data: {
            sizeBytes: BigInt(actualSize),
            thumbnailSizeBytes: BigInt(actualThumbSize),
            thumbnailKey: verifiedThumbKey,
            status: StudioCloudObjectStatus.READY,
          },
        });
        return { updated: row, workspace: ws };
      },
    );

    return {
      item: await this.mapPreview(updated, ctx),
      storage_used_bytes: Number(workspace.storageUsedBytes),
      storage_limit_bytes: Number(workspace.storageLimitBytes),
    };
  }

  async patchPreview(
    ctx: StudioAuthContext,
    previewId: string,
    dto: PatchCloudPreviewDto,
  ) {
    const preview = await this.prisma.studioCloudPreviewVideo.findFirst({
      where: {
        id: previewId,
        workspaceId: ctx.workspace.id,
        status: StudioCloudObjectStatus.READY,
      },
    });
    if (!preview) {
      throw new NotFoundException('Video Preview không tồn tại trên Cloud.');
    }
    assertCanMutateWorkspaceObject(ctx, preview.createdByLicenseId);

    const updated = await this.prisma.studioCloudPreviewVideo.update({
      where: { id: preview.id },
      data: {
        title: dto.title !== undefined ? dto.title.trim() : preview.title,
        isPublic:
          dto.is_public !== undefined ? dto.is_public : preview.isPublic,
      },
    });

    return this.mapPreview(updated, ctx);
  }

  async deletePreview(ctx: StudioAuthContext, previewId: string) {
    const preview = await this.prisma.studioCloudPreviewVideo.findFirst({
      where: { id: previewId, workspaceId: ctx.workspace.id },
    });
    if (!preview) {
      throw new NotFoundException('Video Preview không tồn tại trên Cloud.');
    }
    assertCanMutateWorkspaceObject(ctx, preview.createdByLicenseId);

    const reclaim =
      preview.status === StudioCloudObjectStatus.READY
        ? -(preview.sizeBytes + preview.thumbnailSizeBytes)
        : BigInt(0);

    const workspace = await this.prisma.$transaction(async (tx) => {
      await tx.studioCloudPreviewVideo.delete({ where: { id: preview.id } });
      return this.adjustWorkspaceUsage(tx, ctx.workspace.id, reclaim);
    });

    await Promise.all([
      this.storj.deleteObjectSafe(preview.storageKey),
      this.storj.deleteObjectSafe(preview.thumbnailKey),
    ]);

    return {
      deleted: true,
      storage_used_bytes: Number(workspace.storageUsedBytes),
      storage_limit_bytes: Number(workspace.storageLimitBytes),
    };
  }
}
