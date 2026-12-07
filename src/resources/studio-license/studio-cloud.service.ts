import {
  BadRequestException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import {
  Prisma,
  StudioCloudFolderScope,
  StudioCloudMediaAsset,
  StudioCloudMediaCategory,
  StudioCloudObjectStatus,
  StudioCloudOutput,
  StudioCloudPreset,
  StudioCloudPreviewVideo,
  StudioCloudProject,
  StudioCloudWorkspace,
} from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { PrismaService } from 'src/prisma/prisma.service';
import {
  AbortMultipartUploadDto,
  CloudSortBy,
  CommitCloudMediaUploadDto,
  CommitCloudOutputUploadDto,
  CommitCloudPreviewUploadDto,
  CommitCloudProjectUploadDto,
  InitCloudMediaUploadDto,
  InitCloudOutputUploadDto,
  InitCloudPreviewUploadDto,
  InitCloudProjectUploadDto,
  ListCloudMediaQueryDto,
  ListCloudOutputsQueryDto,
  ListCloudPresetsQueryDto,
  ListCloudPreviewsQueryDto,
  ListCloudProjectsQueryDto,
  PatchCloudMediaDto,
  PatchCloudOutputDto,
  PatchCloudPresetDto,
  PatchCloudPreviewDto,
  PatchCloudProjectDto,
  UpsertCloudPresetDto,
} from 'src/resources/studio-license/dto/studio-cloud.dto';
import {
  assertCanDeleteCloudOutput,
  assertCanMutateWorkspaceObject,
  canDeleteCloudOutput,
  canMutateWorkspaceObject,
  StudioAuthContext,
} from 'src/resources/studio-license/guards/studio-license-auth.guard';
import { StorjS3Service } from 'src/resources/studio-license/storj-s3.service';
import {
  mediaCategoryToFolderScope,
  StudioCloudFolderService,
} from 'src/resources/studio-license/studio-cloud-folder.service';
import {
  formatLicenseActorLabel,
  generateShareToken,
  maskLicenseKey,
} from 'src/resources/studio-license/studio-license.policy';

const MULTIPART_THRESHOLD_BYTES = 20 * 1024 * 1024; // 20 MiB

type WithFolderAndLicense<T> = T & {
  folder?: { id: string; name: string } | null;
  createdByLicense?: { licenseKey: string } | null;
};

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
  if (category === StudioCloudMediaCategory.BRANDING_ASSET) return 'branding';
  return 'memes';
}

function formatGb(bytes: bigint): string {
  return (Number(bytes) / (1024 * 1024 * 1024)).toFixed(2);
}

const ITEM_RELATIONS_INCLUDE = {
  folder: { select: { id: true, name: true } },
  createdByLicense: { select: { licenseKey: true } },
} as const;

@Injectable()
export class StudioCloudService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storj: StorjS3Service,
    private readonly folderService: StudioCloudFolderService,
  ) {}

  private resolveUploaderFilter(
    ctx: StudioAuthContext,
    raw?: string,
  ): string | undefined {
    const cleaned = raw?.trim();
    if (!cleaned) return undefined;
    if (cleaned === 'me') return ctx.license.id;
    return cleaned;
  }

  private resolveFolderFilter(raw?: string): string | null | undefined {
    const cleaned = raw?.trim();
    if (!cleaned) return undefined;
    return cleaned === 'root' ? null : cleaned;
  }

  private resolveSortOrder(
    sortBy: CloudSortBy | undefined,
    nameField: 'name' | 'title',
    dateField: 'createdAt' | 'updatedAt',
    allowViews = false,
  ): Record<string, 'asc' | 'desc'> {
    switch (sortBy) {
      case 'oldest':
        return { [dateField]: 'asc' };
      case 'name_asc':
        return { [nameField]: 'asc' };
      case 'name_desc':
        return { [nameField]: 'desc' };
      case 'size_desc':
        return { sizeBytes: 'desc' };
      case 'size_asc':
        return { sizeBytes: 'asc' };
      case 'views_desc':
        return allowViews ? { viewCount: 'desc' } : { [dateField]: 'desc' };
      case 'newest':
      default:
        return { [dateField]: 'desc' };
    }
  }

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

  // ==================== QUOTA & MULTIPART ABORT ====================

  async getQuota(ctx: StudioAuthContext) {
    const wsId = ctx.workspace.id;
    const [
      workspace,
      presetsAgg,
      projectsAgg,
      bgAgg,
      memeAgg,
      bgmAgg,
      brandingAgg,
      previewsAgg,
      outputsAgg,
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
      this.prisma.studioCloudMediaAsset.aggregate({
        where: {
          workspaceId: wsId,
          status: StudioCloudObjectStatus.READY,
          category: StudioCloudMediaCategory.BRANDING_ASSET,
        },
        _count: { id: true },
        _sum: { sizeBytes: true, thumbnailSizeBytes: true },
      }),
      this.prisma.studioCloudPreviewVideo.aggregate({
        where: { workspaceId: wsId, status: StudioCloudObjectStatus.READY },
        _count: { id: true },
        _sum: { sizeBytes: true, thumbnailSizeBytes: true },
      }),
      this.prisma.studioCloudOutput.aggregate({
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
        branding_bytes: Number(
          (brandingAgg._sum.sizeBytes ?? BigInt(0)) +
            (brandingAgg._sum.thumbnailSizeBytes ?? BigInt(0)),
        ),
        branding_count: brandingAgg._count.id,
        previews_bytes: Number(
          (previewsAgg._sum.sizeBytes ?? BigInt(0)) +
            (previewsAgg._sum.thumbnailSizeBytes ?? BigInt(0)),
        ),
        previews_count: previewsAgg._count.id,
        outputs_bytes: Number(
          (outputsAgg._sum.sizeBytes ?? BigInt(0)) +
            (outputsAgg._sum.thumbnailSizeBytes ?? BigInt(0)),
        ),
        outputs_count: outputsAgg._count.id,
      },
    };
  }

  async abortMultipartUpload(
    ctx: StudioAuthContext,
    dto: AbortMultipartUploadDto,
  ) {
    const wsId = ctx.workspace.id;
    const expectedPrefix = `workspaces/${wsId}/`;
    if (!dto.storage_key.startsWith(expectedPrefix)) {
      throw new BadRequestException('storage_key không thuộc Workspace này.');
    }

    if (dto.upload_id?.trim()) {
      await this.storj.abortMultipartUploadSafe(
        dto.storage_key,
        dto.upload_id.trim(),
      );
    }

    if (dto.item_type === 'project') {
      const pending = await this.prisma.studioCloudProject.findFirst({
        where: {
          id: dto.object_id,
          workspaceId: wsId,
          status: StudioCloudObjectStatus.PENDING,
        },
      });
      if (pending) {
        await this.prisma.studioCloudProject.delete({
          where: { id: pending.id },
        });
      }
    } else if (dto.item_type === 'media') {
      const pending = await this.prisma.studioCloudMediaAsset.findFirst({
        where: {
          id: dto.object_id,
          workspaceId: wsId,
          status: StudioCloudObjectStatus.PENDING,
        },
      });
      if (pending) {
        await this.storj.deleteObjectSafe(pending.thumbnailKey);
        await this.prisma.studioCloudMediaAsset.delete({
          where: { id: pending.id },
        });
      }
    } else if (dto.item_type === 'preview') {
      const pending = await this.prisma.studioCloudPreviewVideo.findFirst({
        where: {
          id: dto.object_id,
          workspaceId: wsId,
          status: StudioCloudObjectStatus.PENDING,
        },
      });
      if (pending) {
        await this.storj.deleteObjectSafe(pending.thumbnailKey);
        await this.prisma.studioCloudPreviewVideo.delete({
          where: { id: pending.id },
        });
      }
    } else if (dto.item_type === 'output') {
      // Only PENDING incomplete uploads belonging to the caller (or Team Owner) may be aborted;
      // READY finished outputs can NEVER be deleted through abortMultipartUpload.
      const pending = await this.prisma.studioCloudOutput.findFirst({
        where: {
          id: dto.object_id,
          workspaceId: wsId,
          status: StudioCloudObjectStatus.PENDING,
        },
      });
      if (pending) {
        assertCanMutateWorkspaceObject(ctx, pending.createdByLicenseId);
        await this.storj.deleteObjectSafe(pending.thumbnailKey);
        await this.prisma.studioCloudOutput.delete({
          where: { id: pending.id },
        });
      }
    }

    return { aborted: true };
  }

  // ==================== CLOUD PRESETS ====================

  private mapPreset(
    row: WithFolderAndLicense<StudioCloudPreset>,
    ctx: StudioAuthContext,
  ) {
    return {
      id: row.id,
      folder_id: row.folderId ?? null,
      folder_name: row.folder?.name ?? null,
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
      created_by_license_id: row.createdByLicenseId ?? null,
      created_by_label: row.createdByLabel || '',
      created_by_key_masked: row.createdByLicense?.licenseKey
        ? maskLicenseKey(row.createdByLicense.licenseKey)
        : null,
      can_delete: canMutateWorkspaceObject(ctx, row.createdByLicenseId),
      created_at: row.createdAt.toISOString(),
      updated_at: row.updatedAt.toISOString(),
    };
  }

  async listPresets(
    ctx: StudioAuthContext,
    query: ListCloudPresetsQueryDto = {},
  ) {
    const where: Prisma.StudioCloudPresetWhereInput = {
      workspaceId: ctx.workspace.id,
    };
    const folderFilter = this.resolveFolderFilter(query.folder_id);
    if (folderFilter !== undefined) {
      where.folderId = folderFilter;
    }
    const uploaderId = this.resolveUploaderFilter(
      ctx,
      query.created_by_license_id,
    );
    if (uploaderId) {
      where.createdByLicenseId = uploaderId;
    }
    if (query.q?.trim()) {
      const term = query.q.trim();
      where.OR = [
        { name: { contains: term, mode: 'insensitive' } },
        { createdByLabel: { contains: term, mode: 'insensitive' } },
      ];
    }

    const rows = await this.prisma.studioCloudPreset.findMany({
      where,
      orderBy: this.resolveSortOrder(query.sort_by, 'name', 'updatedAt'),
      include: ITEM_RELATIONS_INCLUDE,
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

    let nextFolderId = existing?.folderId ?? null;
    if (dto.folder_id !== undefined) {
      const folder = await this.folderService.resolveAndValidateFolder(
        wsId,
        StudioCloudFolderScope.PRESET,
        dto.folder_id,
      );
      nextFolderId = folder?.id ?? null;
    }

    const presetId = existing?.id ?? randomUUID();
    const storageKey = `workspaces/${wsId}/presets/${presetId}.json`;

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
              folderId: nextFolderId,
              configJson: dto.config as Prisma.InputJsonValue,
              cloudRefsJson: dto.cloud_refs
                ? (dto.cloud_refs as Prisma.InputJsonValue)
                : Prisma.JsonNull,
              storageKey: persistedStorageKey,
              sizeBytes: BigInt(finalSizeBytes),
              checksumSha256: computedChecksum,
              version: existing.version + 1,
            },
            include: ITEM_RELATIONS_INCLUDE,
          })
        : await tx.studioCloudPreset.create({
            data: {
              id: presetId,
              workspaceId: wsId,
              folderId: nextFolderId,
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
            include: ITEM_RELATIONS_INCLUDE,
          });

      return { saved: row, workspace: updatedWs };
    });

    return {
      item: this.mapPreset(saved, ctx),
      storage_used_bytes: Number(workspace.storageUsedBytes),
      storage_limit_bytes: Number(workspace.storageLimitBytes),
    };
  }

  async patchPreset(
    ctx: StudioAuthContext,
    presetId: string,
    dto: PatchCloudPresetDto,
  ) {
    const existing = await this.prisma.studioCloudPreset.findFirst({
      where: { id: presetId, workspaceId: ctx.workspace.id },
    });
    if (!existing) {
      throw new NotFoundException('Preset không tồn tại trên Cloud Workspace.');
    }
    assertCanMutateWorkspaceObject(ctx, existing.createdByLicenseId);

    let nextFolderId = existing.folderId;
    if (dto.folder_id !== undefined) {
      const folder = await this.folderService.resolveAndValidateFolder(
        ctx.workspace.id,
        StudioCloudFolderScope.PRESET,
        dto.folder_id,
      );
      nextFolderId = folder?.id ?? null;
    }

    const updated = await this.prisma.studioCloudPreset.update({
      where: { id: existing.id },
      data: {
        name: dto.name !== undefined ? dto.name.trim() : existing.name,
        folderId: nextFolderId,
      },
      include: ITEM_RELATIONS_INCLUDE,
    });
    return this.mapPreset(updated, ctx);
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

  private mapProject(
    row: WithFolderAndLicense<StudioCloudProject>,
    ctx: StudioAuthContext,
  ) {
    return {
      id: row.id,
      folder_id: row.folderId ?? null,
      folder_name: row.folder?.name ?? null,
      name: row.name,
      source_url: row.sourceUrl,
      post_code: row.postCode,
      box_count: row.boxCount,
      bundle_external_media: row.bundleExternalMedia,
      size_bytes: Number(row.sizeBytes),
      checksum_sha256: row.checksumSha256,
      version: row.version,
      schema_version: row.schemaVersion,
      created_by_license_id: row.createdByLicenseId ?? null,
      created_by_label: row.createdByLabel || '',
      created_by_key_masked: row.createdByLicense?.licenseKey
        ? maskLicenseKey(row.createdByLicense.licenseKey)
        : null,
      can_delete: canMutateWorkspaceObject(ctx, row.createdByLicenseId),
      created_at: row.createdAt.toISOString(),
      updated_at: row.updatedAt.toISOString(),
    };
  }

  async listProjects(
    ctx: StudioAuthContext,
    query: ListCloudProjectsQueryDto = {},
  ) {
    const where: Prisma.StudioCloudProjectWhereInput = {
      workspaceId: ctx.workspace.id,
      status: StudioCloudObjectStatus.READY,
    };
    const folderFilter = this.resolveFolderFilter(query.folder_id);
    if (folderFilter !== undefined) {
      where.folderId = folderFilter;
    }
    const uploaderId = this.resolveUploaderFilter(
      ctx,
      query.created_by_license_id,
    );
    if (uploaderId) {
      where.createdByLicenseId = uploaderId;
    }
    if (query.q?.trim()) {
      const term = query.q.trim();
      where.OR = [
        { name: { contains: term, mode: 'insensitive' } },
        { postCode: { contains: term, mode: 'insensitive' } },
        { sourceUrl: { contains: term, mode: 'insensitive' } },
        { createdByLabel: { contains: term, mode: 'insensitive' } },
      ];
    }

    const rows = await this.prisma.studioCloudProject.findMany({
      where,
      orderBy: this.resolveSortOrder(query.sort_by, 'name', 'updatedAt'),
      include: ITEM_RELATIONS_INCLUDE,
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

    const folder = await this.folderService.resolveAndValidateFolder(
      wsId,
      StudioCloudFolderScope.PROJECT,
      dto.folder_id,
    );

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
          folderId: folder?.id ?? null,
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

    let nextFolderId = project.folderId;
    if (dto.folder_id !== undefined) {
      const folder = await this.folderService.resolveAndValidateFolder(
        wsId,
        StudioCloudFolderScope.PROJECT,
        dto.folder_id,
      );
      nextFolderId = folder?.id ?? null;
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
            folderId: nextFolderId,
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
          include: ITEM_RELATIONS_INCLUDE,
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

  async patchProject(
    ctx: StudioAuthContext,
    projectId: string,
    dto: PatchCloudProjectDto,
  ) {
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
    assertCanMutateWorkspaceObject(ctx, project.createdByLicenseId);

    let nextFolderId = project.folderId;
    if (dto.folder_id !== undefined) {
      const folder = await this.folderService.resolveAndValidateFolder(
        ctx.workspace.id,
        StudioCloudFolderScope.PROJECT,
        dto.folder_id,
      );
      nextFolderId = folder?.id ?? null;
    }

    const updated = await this.prisma.studioCloudProject.update({
      where: { id: project.id },
      data: {
        name: dto.name !== undefined ? dto.name.trim() : project.name,
        folderId: nextFolderId,
      },
      include: ITEM_RELATIONS_INCLUDE,
    });
    return this.mapProject(updated, ctx);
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

  private async mapMedia(
    row: WithFolderAndLicense<StudioCloudMediaAsset>,
    ctx: StudioAuthContext,
  ) {
    let thumbnailUrl: string | null = null;
    if (this.storj.isConfigured()) {
      const isTransparentOrUnthumbnailedImage =
        row.mimeType.startsWith('image/') &&
        row.sizeBytes <= BigInt(10 * 1024 * 1024) &&
        (!row.thumbnailKey ||
          row.mimeType === 'image/png' ||
          row.mimeType === 'image/webp' ||
          row.mimeType === 'image/svg+xml');
      const previewKey = isTransparentOrUnthumbnailedImage
        ? row.storageKey
        : row.thumbnailKey;
      const previewContentType = isTransparentOrUnthumbnailedImage
        ? row.mimeType
        : 'image/jpeg';

      if (previewKey) {
        try {
          thumbnailUrl = await this.storj.createPresignedGetUrl({
            key: previewKey,
            expiresSec: 3600,
            inlineContentType: previewContentType,
          });
        } catch {
          thumbnailUrl = null;
        }
      }
    }

    return {
      id: row.id,
      folder_id: row.folderId ?? null,
      folder_name: row.folder?.name ?? null,
      category: row.category,
      title: row.title,
      file_name: row.fileName,
      folder_tag: row.folder?.name ?? row.folderTag,
      mime_type: row.mimeType,
      size_bytes: Number(row.sizeBytes),
      duration_sec: row.durationSec,
      width: row.width,
      height: row.height,
      has_audio: row.hasAudio,
      checksum_sha256: row.checksumSha256,
      thumbnail_url: thumbnailUrl,
      created_by_license_id: row.createdByLicenseId ?? null,
      created_by_label: row.createdByLabel || '',
      created_by_key_masked: row.createdByLicense?.licenseKey
        ? maskLicenseKey(row.createdByLicense.licenseKey)
        : null,
      can_delete: canMutateWorkspaceObject(ctx, row.createdByLicenseId),
      created_at: row.createdAt.toISOString(),
      updated_at: row.updatedAt.toISOString(),
    };
  }

  async listMedia(ctx: StudioAuthContext, query: ListCloudMediaQueryDto) {
    const andFilters: Prisma.StudioCloudMediaAssetWhereInput[] = [];
    const where: Prisma.StudioCloudMediaAssetWhereInput = {
      workspaceId: ctx.workspace.id,
      status: StudioCloudObjectStatus.READY,
    };

    if (query.category) {
      where.category = query.category;
    }
    const folderFilter = this.resolveFolderFilter(query.folder_id);
    if (folderFilter !== undefined) {
      where.folderId = folderFilter;
    }
    if (query.folder_tag?.trim()) {
      where.folderTag = query.folder_tag.trim();
    }

    const uploaderId = this.resolveUploaderFilter(
      ctx,
      query.created_by_license_id,
    );
    if (uploaderId) {
      where.createdByLicenseId = uploaderId;
    }

    if (query.file_type && query.file_type !== 'all') {
      if (query.file_type === 'video') {
        andFilters.push({ mimeType: { startsWith: 'video/' } });
      } else if (query.file_type === 'gif') {
        andFilters.push({
          OR: [
            { mimeType: 'image/gif' },
            { fileName: { endsWith: '.gif', mode: 'insensitive' } },
          ],
        });
      } else if (query.file_type === 'image') {
        andFilters.push({
          mimeType: { startsWith: 'image/' },
          NOT: { mimeType: 'image/gif' },
        });
      } else if (query.file_type === 'audio') {
        andFilters.push({ mimeType: { startsWith: 'audio/' } });
      }
    }

    if (query.q?.trim()) {
      const term = query.q.trim();
      andFilters.push({
        OR: [
          { title: { contains: term, mode: 'insensitive' } },
          { fileName: { contains: term, mode: 'insensitive' } },
          { folderTag: { contains: term, mode: 'insensitive' } },
          { createdByLabel: { contains: term, mode: 'insensitive' } },
        ],
      });
    }

    if (andFilters.length > 0) {
      where.AND = andFilters;
    }

    const rows = await this.prisma.studioCloudMediaAsset.findMany({
      where,
      orderBy: this.resolveSortOrder(query.sort_by, 'title', 'createdAt'),
      include: ITEM_RELATIONS_INCLUDE,
      take: 500,
    });

    return Promise.all(rows.map((row) => this.mapMedia(row, ctx)));
  }

  async initMediaUpload(ctx: StudioAuthContext, dto: InitCloudMediaUploadDto) {
    const wsId = ctx.workspace.id;
    const checksum = dto.checksum_sha256.trim().toLowerCase();

    const duplicate = await this.prisma.studioCloudMediaAsset.findFirst({
      where: {
        workspaceId: wsId,
        category: dto.category,
        checksumSha256: checksum,
        status: StudioCloudObjectStatus.READY,
      },
      include: ITEM_RELATIONS_INCLUDE,
    });
    if (duplicate) {
      return {
        duplicate: true,
        existing_item: await this.mapMedia(duplicate, ctx),
      };
    }

    const folder = await this.folderService.resolveAndValidateFolder(
      wsId,
      mediaCategoryToFolderScope(dto.category),
      dto.folder_id,
    );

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
    const folderSlug = mediaCategoryFolder(dto.category);
    const storageKey = `workspaces/${wsId}/media/${folderSlug}/${objectId}_${safeName}`;
    const thumbnailKey = dto.has_thumbnail
      ? `workspaces/${wsId}/media/thumbs/${objectId}.jpg`
      : null;

    await this.prisma.studioCloudMediaAsset.create({
      data: {
        id: objectId,
        workspaceId: wsId,
        folderId: folder?.id ?? null,
        category: dto.category,
        title: dto.title.trim(),
        fileName: dto.file_name.trim(),
        folderTag: folder?.name ?? (dto.folder_tag ?? '').trim(),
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
          include: ITEM_RELATIONS_INCLUDE,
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
      include: { folder: { select: { name: true } } },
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
      folder_tag: asset.folder?.name ?? asset.folderTag,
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

    let nextFolderId = asset.folderId;
    let nextFolderTag =
      dto.folder_tag !== undefined ? dto.folder_tag.trim() : asset.folderTag;

    if (dto.folder_id !== undefined) {
      const folder = await this.folderService.resolveAndValidateFolder(
        ctx.workspace.id,
        mediaCategoryToFolderScope(asset.category),
        dto.folder_id,
      );
      nextFolderId = folder?.id ?? null;
      nextFolderTag = folder?.name ?? '';
    }

    let nextFileName = asset.fileName;
    if (dto.file_name !== undefined && dto.file_name.trim()) {
      nextFileName = dto.file_name.trim();
    }

    const updated = await this.prisma.studioCloudMediaAsset.update({
      where: { id: asset.id },
      data: {
        title: dto.title !== undefined ? dto.title.trim() : asset.title,
        fileName: nextFileName,
        folderId: nextFolderId,
        folderTag: nextFolderTag,
      },
      include: ITEM_RELATIONS_INCLUDE,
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
    row: WithFolderAndLicense<StudioCloudPreviewVideo>,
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
      folder_id: row.folderId ?? null,
      folder_name: row.folder?.name ?? null,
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
      created_by_license_id: row.createdByLicenseId ?? null,
      created_by_label: row.createdByLabel || '',
      created_by_key_masked: row.createdByLicense?.licenseKey
        ? maskLicenseKey(row.createdByLicense.licenseKey)
        : null,
      can_delete: canMutateWorkspaceObject(ctx, row.createdByLicenseId),
      created_at: row.createdAt.toISOString(),
      expires_at: row.expiresAt?.toISOString() ?? null,
    };
  }

  async listPreviews(
    ctx: StudioAuthContext,
    query: ListCloudPreviewsQueryDto = {},
  ) {
    const where: Prisma.StudioCloudPreviewVideoWhereInput = {
      workspaceId: ctx.workspace.id,
      status: StudioCloudObjectStatus.READY,
    };
    const folderFilter = this.resolveFolderFilter(query.folder_id);
    if (folderFilter !== undefined) {
      where.folderId = folderFilter;
    }
    const uploaderId = this.resolveUploaderFilter(
      ctx,
      query.created_by_license_id,
    );
    if (uploaderId) {
      where.createdByLicenseId = uploaderId;
    }
    if (query.is_public === 'true') where.isPublic = true;
    else if (query.is_public === 'false') where.isPublic = false;

    if (query.q?.trim()) {
      const term = query.q.trim();
      where.OR = [
        { title: { contains: term, mode: 'insensitive' } },
        { postCode: { contains: term, mode: 'insensitive' } },
        { createdByLabel: { contains: term, mode: 'insensitive' } },
      ];
    }

    const rows = await this.prisma.studioCloudPreviewVideo.findMany({
      where,
      orderBy: this.resolveSortOrder(query.sort_by, 'title', 'createdAt', true),
      include: ITEM_RELATIONS_INCLUDE,
      take: 200,
    });
    return Promise.all(rows.map((row) => this.mapPreview(row, ctx)));
  }

  async initPreviewUpload(
    ctx: StudioAuthContext,
    dto: InitCloudPreviewUploadDto,
  ) {
    const wsId = ctx.workspace.id;
    const folder = await this.folderService.resolveAndValidateFolder(
      wsId,
      StudioCloudFolderScope.PREVIEW,
      dto.folder_id,
    );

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
        folderId: folder?.id ?? null,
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

    const thumbnailUploadUrl = thumbnailKey
      ? await this.storj.createPresignedPutUrl({
          key: thumbnailKey,
          contentType: 'image/jpeg',
        })
      : null;

    if (dto.size_bytes > MULTIPART_THRESHOLD_BYTES) {
      const mp = await this.storj.initMultipartUpload({
        key: storageKey,
        contentType: 'video/mp4',
        totalSizeBytes: dto.size_bytes,
      });
      return {
        object_id: objectId,
        share_token: shareToken,
        share_url: this.storj.buildPreviewShareUrl(shareToken),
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
      contentType: 'video/mp4',
    });

    return {
      object_id: objectId,
      share_token: shareToken,
      share_url: this.storj.buildPreviewShareUrl(shareToken),
      storage_key: storageKey,
      upload_mode: 'single',
      upload_url: uploadUrl,
      thumbnail_upload_url: thumbnailUploadUrl,
    };
  }

  async commitPreviewUpload(
    ctx: StudioAuthContext,
    previewId: string,
    dto: CommitCloudPreviewUploadDto = {},
  ) {
    const wsId = ctx.workspace.id;
    const preview = await this.prisma.studioCloudPreviewVideo.findFirst({
      where: { id: previewId, workspaceId: wsId },
    });
    if (!preview) {
      throw new NotFoundException('Không tìm thấy phiên upload Preview.');
    }
    assertCanMutateWorkspaceObject(ctx, preview.createdByLicenseId);

    if (dto.upload_id && dto.parts && dto.parts.length > 0) {
      await this.storj.completeMultipartUpload({
        key: preview.storageKey,
        uploadId: dto.upload_id,
        parts: dto.parts,
      });
    }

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
          include: ITEM_RELATIONS_INCLUDE,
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

    let nextFolderId = preview.folderId;
    if (dto.folder_id !== undefined) {
      const folder = await this.folderService.resolveAndValidateFolder(
        ctx.workspace.id,
        StudioCloudFolderScope.PREVIEW,
        dto.folder_id,
      );
      nextFolderId = folder?.id ?? null;
    }

    const updated = await this.prisma.studioCloudPreviewVideo.update({
      where: { id: preview.id },
      data: {
        title: dto.title !== undefined ? dto.title.trim() : preview.title,
        isPublic:
          dto.is_public !== undefined ? dto.is_public : preview.isPublic,
        folderId: nextFolderId,
      },
      include: ITEM_RELATIONS_INCLUDE,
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

  // ==================== CLOUD FINISHED OUTPUTS (TEAM OWNER-ONLY DELETE) ====================

  private async mapOutput(
    row: WithFolderAndLicense<StudioCloudOutput>,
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
        thumbnailUrl = null;
      }
    }

    return {
      id: row.id,
      folder_id: row.folderId ?? null,
      folder_name: row.folder?.name ?? null,
      title: row.title,
      file_name: row.fileName,
      source_url: row.sourceUrl ?? null,
      post_code: row.postCode ?? null,
      aspect_ratio: row.aspectRatio,
      resolution: row.resolution,
      fps: row.fps,
      duration_sec: row.durationSec,
      box_count: row.boxCount,
      size_bytes: Number(row.sizeBytes),
      checksum_sha256: row.checksumSha256,
      thumbnail_url: thumbnailUrl,
      created_by_license_id: row.createdByLicenseId ?? null,
      created_by_label: row.createdByLabel || '',
      created_by_key_masked: row.createdByLicense?.licenseKey
        ? maskLicenseKey(row.createdByLicense.licenseKey)
        : null,
      can_edit: canMutateWorkspaceObject(ctx, row.createdByLicenseId),
      can_delete: canDeleteCloudOutput(ctx),
      created_at: row.createdAt.toISOString(),
      updated_at: row.updatedAt.toISOString(),
    };
  }

  async listOutputs(
    ctx: StudioAuthContext,
    query: ListCloudOutputsQueryDto = {},
  ) {
    const where: Prisma.StudioCloudOutputWhereInput = {
      workspaceId: ctx.workspace.id,
      status: StudioCloudObjectStatus.READY,
    };
    const folderFilter = this.resolveFolderFilter(query.folder_id);
    if (folderFilter !== undefined) {
      where.folderId = folderFilter;
    }
    const uploaderId = this.resolveUploaderFilter(
      ctx,
      query.created_by_license_id,
    );
    if (uploaderId) {
      where.createdByLicenseId = uploaderId;
    }
    if (query.q?.trim()) {
      const term = query.q.trim();
      where.OR = [
        { title: { contains: term, mode: 'insensitive' } },
        { fileName: { contains: term, mode: 'insensitive' } },
        { postCode: { contains: term, mode: 'insensitive' } },
        { createdByLabel: { contains: term, mode: 'insensitive' } },
      ];
    }

    const rows = await this.prisma.studioCloudOutput.findMany({
      where,
      orderBy: this.resolveSortOrder(query.sort_by, 'title', 'createdAt'),
      include: ITEM_RELATIONS_INCLUDE,
      take: 300,
    });
    return Promise.all(rows.map((row) => this.mapOutput(row, ctx)));
  }

  async initOutputUpload(
    ctx: StudioAuthContext,
    dto: InitCloudOutputUploadDto,
  ) {
    const wsId = ctx.workspace.id;
    const checksum = dto.checksum_sha256.trim().toLowerCase();

    // Deduplicate identical finished output MP4s already synced to this workspace.
    const existingDup = await this.prisma.studioCloudOutput.findFirst({
      where: {
        workspaceId: wsId,
        checksumSha256: checksum,
        status: StudioCloudObjectStatus.READY,
      },
      include: ITEM_RELATIONS_INCLUDE,
    });
    if (existingDup) {
      return {
        duplicate: true,
        object_id: existingDup.id,
        storage_key: existingDup.storageKey,
        item: await this.mapOutput(existingDup, ctx),
      };
    }

    const folder = await this.folderService.resolveAndValidateFolder(
      wsId,
      StudioCloudFolderScope.OUTPUT,
      dto.folder_id,
    );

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
    const safeName = sanitizeStorageFileName(dto.file_name, 'output.mp4');
    const storageKey = `workspaces/${wsId}/outputs/${objectId}/${safeName}`;
    const thumbnailKey = dto.has_thumbnail
      ? `workspaces/${wsId}/outputs/${objectId}/thumb.jpg`
      : null;

    await this.prisma.studioCloudOutput.create({
      data: {
        id: objectId,
        workspaceId: wsId,
        folderId: folder?.id ?? null,
        title: dto.title.trim(),
        fileName: dto.file_name.trim(),
        sourceUrl: dto.source_url?.trim() || null,
        postCode: dto.post_code?.trim() || null,
        aspectRatio: dto.aspect_ratio?.trim() || '9:16',
        resolution: dto.resolution?.trim() || '1080x1920',
        fps: dto.fps ?? 30,
        durationSec: dto.duration_sec ?? 0,
        boxCount: dto.box_count ?? 0,
        storageKey,
        thumbnailKey,
        sizeBytes: BigInt(dto.size_bytes),
        thumbnailSizeBytes: BigInt(thumbBytes),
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
        contentType: 'video/mp4',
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
      contentType: 'video/mp4',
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

  async commitOutputUpload(
    ctx: StudioAuthContext,
    outputId: string,
    dto: CommitCloudOutputUploadDto = {},
  ) {
    const wsId = ctx.workspace.id;
    const output = await this.prisma.studioCloudOutput.findFirst({
      where: { id: outputId, workspaceId: wsId },
    });
    if (!output) {
      throw new NotFoundException('Không tìm thấy phiên upload Thành phẩm.');
    }
    assertCanMutateWorkspaceObject(ctx, output.createdByLicenseId);

    if (dto.upload_id && dto.parts && dto.parts.length > 0) {
      await this.storj.completeMultipartUpload({
        key: output.storageKey,
        uploadId: dto.upload_id,
        parts: dto.parts,
      });
    }

    const actualSize = await this.storj.headObjectSize(output.storageKey);
    if (actualSize === null) {
      throw new BadRequestException(
        'Video thành phẩm chưa tồn tại trên Storj S3. Vui lòng thử tải lại.',
      );
    }

    let actualThumbSize = 0;
    let verifiedThumbKey = output.thumbnailKey;
    if (output.thumbnailKey) {
      const headThumb = await this.storj.headObjectSize(output.thumbnailKey);
      if (headThumb !== null) {
        actualThumbSize = headThumb;
      } else {
        verifiedThumbKey = null;
      }
    }

    const wasReady = output.status === StudioCloudObjectStatus.READY;
    const nextTotal = BigInt(actualSize) + BigInt(actualThumbSize);
    const prevTotal = wasReady
      ? output.sizeBytes + output.thumbnailSizeBytes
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
        const row = await tx.studioCloudOutput.update({
          where: { id: output.id },
          data: {
            sizeBytes: BigInt(actualSize),
            thumbnailSizeBytes: BigInt(actualThumbSize),
            thumbnailKey: verifiedThumbKey,
            status: StudioCloudObjectStatus.READY,
          },
          include: ITEM_RELATIONS_INCLUDE,
        });
        return { updated: row, workspace: ws };
      },
    );

    return {
      item: await this.mapOutput(updated, ctx),
      storage_used_bytes: Number(workspace.storageUsedBytes),
      storage_limit_bytes: Number(workspace.storageLimitBytes),
    };
  }

  async getOutputDownloadUrl(ctx: StudioAuthContext, outputId: string) {
    const output = await this.prisma.studioCloudOutput.findFirst({
      where: {
        id: outputId,
        workspaceId: ctx.workspace.id,
        status: StudioCloudObjectStatus.READY,
      },
    });
    if (!output) {
      throw new NotFoundException('Video thành phẩm không tồn tại trên Cloud.');
    }

    const [downloadUrl, streamUrl] = await Promise.all([
      this.storj.createPresignedGetUrl({
        key: output.storageKey,
        downloadFileName: sanitizeStorageFileName(output.fileName, 'output.mp4'),
      }),
      this.storj.createPresignedGetUrl({
        key: output.storageKey,
        expiresSec: 3600,
        inlineContentType: 'video/mp4',
      }),
    ]);

    return {
      download_url: downloadUrl,
      stream_url: streamUrl,
      title: output.title,
      file_name: output.fileName,
      checksum_sha256: output.checksumSha256,
      size_bytes: Number(output.sizeBytes),
    };
  }

  async patchOutput(
    ctx: StudioAuthContext,
    outputId: string,
    dto: PatchCloudOutputDto,
  ) {
    const output = await this.prisma.studioCloudOutput.findFirst({
      where: {
        id: outputId,
        workspaceId: ctx.workspace.id,
        status: StudioCloudObjectStatus.READY,
      },
    });
    if (!output) {
      throw new NotFoundException('Video thành phẩm không tồn tại trên Cloud.');
    }
    assertCanMutateWorkspaceObject(ctx, output.createdByLicenseId);

    let nextFolderId = output.folderId;
    if (dto.folder_id !== undefined) {
      const folder = await this.folderService.resolveAndValidateFolder(
        ctx.workspace.id,
        StudioCloudFolderScope.OUTPUT,
        dto.folder_id,
      );
      nextFolderId = folder?.id ?? null;
    }

    const updated = await this.prisma.studioCloudOutput.update({
      where: { id: output.id },
      data: {
        title: dto.title !== undefined ? dto.title.trim() : output.title,
        fileName:
          dto.file_name !== undefined && dto.file_name.trim()
            ? dto.file_name.trim()
            : output.fileName,
        folderId: nextFolderId,
      },
      include: ITEM_RELATIONS_INCLUDE,
    });

    return this.mapOutput(updated, ctx);
  }

  async deleteOutput(ctx: StudioAuthContext, outputId: string) {
    // STRICT RBAC: Only Team Owner (or Admin / Solo Owner) can delete Cloud Finished Outputs.
    // Team Members are ALWAYS denied — even for outputs they uploaded themselves.
    assertCanDeleteCloudOutput(ctx);

    const output = await this.prisma.studioCloudOutput.findFirst({
      where: { id: outputId, workspaceId: ctx.workspace.id },
    });
    if (!output) {
      throw new NotFoundException('Video thành phẩm không tồn tại trên Cloud.');
    }

    const reclaim =
      output.status === StudioCloudObjectStatus.READY
        ? -(output.sizeBytes + output.thumbnailSizeBytes)
        : BigInt(0);

    const workspace = await this.prisma.$transaction(async (tx) => {
      await tx.studioCloudOutput.delete({ where: { id: output.id } });
      return this.adjustWorkspaceUsage(tx, ctx.workspace.id, reclaim);
    });

    await Promise.all([
      this.storj.deleteObjectSafe(output.storageKey),
      this.storj.deleteObjectSafe(output.thumbnailKey),
    ]);

    return {
      deleted: true,
      storage_used_bytes: Number(workspace.storageUsedBytes),
      storage_limit_bytes: Number(workspace.storageLimitBytes),
    };
  }
}
