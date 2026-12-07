import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  StudioCloudFolder,
  StudioCloudFolderScope,
  StudioCloudMediaCategory,
  StudioCloudObjectStatus,
  StudioTeamRole,
} from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import {
  CreateCloudFolderDto,
  MoveCloudItemsDto,
  PatchCloudFolderDto,
} from 'src/resources/studio-license/dto/studio-cloud.dto';
import {
  assertCanMutateWorkspaceObject,
  canMutateWorkspaceObject,
  StudioAuthContext,
} from 'src/resources/studio-license/guards/studio-license-auth.guard';
import {
  formatLicenseActorLabel,
  maskLicenseKey,
} from 'src/resources/studio-license/studio-license.policy';

export interface CloudFolderResponseItem {
  id: string;
  scope: StudioCloudFolderScope;
  name: string;
  parent_id: string | null;
  path: string;
  item_count: number;
  child_count: number;
  created_by_license_id: string | null;
  created_by_label: string;
  created_by_key_masked: string | null;
  can_delete: boolean;
  created_at: string;
  updated_at: string;
}

export interface CloudUploaderItemResponse {
  license_id: string;
  label: string;
  key_masked: string;
  team_role: 'owner' | 'member' | 'none';
  status: string;
  is_current_user: boolean;
}

export function mediaCategoryToFolderScope(
  category: StudioCloudMediaCategory,
): StudioCloudFolderScope {
  if (category === StudioCloudMediaCategory.BACKGROUND_VIDEO) {
    return StudioCloudFolderScope.BACKGROUND_VIDEO;
  }
  if (category === StudioCloudMediaCategory.BGM_AUDIO) {
    return StudioCloudFolderScope.BGM_AUDIO;
  }
  if (category === StudioCloudMediaCategory.BRANDING_ASSET) {
    return StudioCloudFolderScope.BRANDING_ASSET;
  }
  return StudioCloudFolderScope.MEME_VIDEO;
}

export function isMediaFolderScope(scope: StudioCloudFolderScope): boolean {
  return (
    scope === StudioCloudFolderScope.BACKGROUND_VIDEO ||
    scope === StudioCloudFolderScope.MEME_VIDEO ||
    scope === StudioCloudFolderScope.BGM_AUDIO ||
    scope === StudioCloudFolderScope.BRANDING_ASSET
  );
}

/**
 * Manages hierarchical Cloud Workspace folders, batch file moves, and the
 * Team contributor directory used for uploader-based filtering.
 */
@Injectable()
export class StudioCloudFolderService {
  constructor(private readonly prisma: PrismaService) {}

  async resolveAndValidateFolder(
    workspaceId: string,
    expectedScope: StudioCloudFolderScope,
    folderId: string | null | undefined,
  ): Promise<StudioCloudFolder | null> {
    const cleaned = folderId?.trim();
    if (!cleaned) return null;

    const folder = await this.prisma.studioCloudFolder.findFirst({
      where: { id: cleaned, workspaceId },
    });
    if (!folder) {
      throw new NotFoundException('Thư mục Cloud không tồn tại.');
    }
    if (folder.scope !== expectedScope) {
      throw new BadRequestException(
        'Thư mục đích không thuộc cùng nhóm tài nguyên (Video nền / Meme / Nhạc / Project / Preview).',
      );
    }
    return folder;
  }

  async listUploaders(
    ctx: StudioAuthContext,
  ): Promise<CloudUploaderItemResponse[]> {
    const ownerLicenseId = ctx.workspace.ownerLicenseId;
    const licenses = await this.prisma.studioLicense.findMany({
      where: {
        OR: [
          { id: ownerLicenseId },
          { parentLicenseId: ownerLicenseId },
          { workspaceId: ctx.workspace.id },
        ],
      },
      orderBy: [{ teamRole: 'asc' }, { createdAt: 'asc' }],
    });

    const mapped: CloudUploaderItemResponse[] = licenses.map((lic) => ({
      license_id: lic.id,
      label: formatLicenseActorLabel(lic),
      key_masked: maskLicenseKey(lic.licenseKey),
      team_role:
        lic.teamRole === StudioTeamRole.OWNER
          ? 'owner'
          : lic.teamRole === StudioTeamRole.MEMBER
            ? 'member'
            : 'none',
      status: lic.status,
      is_current_user: lic.id === ctx.license.id,
    }));

    // Place current user and Owner first for ergonomic dropdown selection.
    mapped.sort((a, b) => {
      if (a.is_current_user !== b.is_current_user) {
        return a.is_current_user ? -1 : 1;
      }
      if (a.team_role === 'owner' && b.team_role !== 'owner') return -1;
      if (b.team_role === 'owner' && a.team_role !== 'owner') return 1;
      return a.label.localeCompare(b.label, 'vi');
    });

    return mapped;
  }

  async listFolders(
    ctx: StudioAuthContext,
    scope?: StudioCloudFolderScope,
  ): Promise<CloudFolderResponseItem[]> {
    const rows = await this.prisma.studioCloudFolder.findMany({
      where: {
        workspaceId: ctx.workspace.id,
        ...(scope ? { scope } : {}),
      },
      orderBy: { name: 'asc' },
      include: {
        createdByLicense: {
          select: { licenseKey: true },
        },
        _count: {
          select: {
            children: true,
            presets: true,
            projects: { where: { status: StudioCloudObjectStatus.READY } },
            mediaAssets: { where: { status: StudioCloudObjectStatus.READY } },
            previewVideos: { where: { status: StudioCloudObjectStatus.READY } },
            outputs: { where: { status: StudioCloudObjectStatus.READY } },
          },
        },
      },
    });

    const byId = new Map(rows.map((r) => [r.id, r]));
    const buildPath = (folderId: string): string => {
      const segments: string[] = [];
      const visited = new Set<string>();
      let cursor = byId.get(folderId);
      while (cursor && !visited.has(cursor.id)) {
        visited.add(cursor.id);
        segments.unshift(cursor.name);
        cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
      }
      return segments.join(' / ');
    };

    return rows.map((row) => {
      const itemCount =
        row.scope === StudioCloudFolderScope.PRESET
          ? row._count.presets
          : row.scope === StudioCloudFolderScope.PROJECT
            ? row._count.projects
            : row.scope === StudioCloudFolderScope.PREVIEW
              ? row._count.previewVideos
              : row.scope === StudioCloudFolderScope.OUTPUT
                ? row._count.outputs
                : row._count.mediaAssets;

      return {
        id: row.id,
        scope: row.scope,
        name: row.name,
        parent_id: row.parentId,
        path: buildPath(row.id),
        item_count: itemCount,
        child_count: row._count.children,
        created_by_license_id: row.createdByLicenseId,
        created_by_label: row.createdByLabel || '',
        created_by_key_masked: row.createdByLicense?.licenseKey
          ? maskLicenseKey(row.createdByLicense.licenseKey)
          : null,
        can_delete: canMutateWorkspaceObject(ctx, row.createdByLicenseId),
        created_at: row.createdAt.toISOString(),
        updated_at: row.updatedAt.toISOString(),
      };
    });
  }

  private async assertUniqueSiblingName(params: {
    workspaceId: string;
    scope: StudioCloudFolderScope;
    parentId: string | null;
    name: string;
    excludeId?: string;
  }): Promise<void> {
    const existing = await this.prisma.studioCloudFolder.findFirst({
      where: {
        workspaceId: params.workspaceId,
        scope: params.scope,
        parentId: params.parentId,
        name: { equals: params.name, mode: 'insensitive' },
        ...(params.excludeId ? { id: { not: params.excludeId } } : {}),
      },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException(
        `Thư mục "${params.name}" đã tồn tại ở vị trí này.`,
      );
    }
  }

  async createFolder(
    ctx: StudioAuthContext,
    dto: CreateCloudFolderDto,
  ): Promise<CloudFolderResponseItem> {
    const trimmedName = dto.name.trim();
    if (!trimmedName) {
      throw new BadRequestException('Tên thư mục không được để trống.');
    }

    const parent = await this.resolveAndValidateFolder(
      ctx.workspace.id,
      dto.scope,
      dto.parent_id,
    );

    await this.assertUniqueSiblingName({
      workspaceId: ctx.workspace.id,
      scope: dto.scope,
      parentId: parent?.id ?? null,
      name: trimmedName,
    });

    const created = await this.prisma.studioCloudFolder.create({
      data: {
        workspaceId: ctx.workspace.id,
        scope: dto.scope,
        name: trimmedName,
        parentId: parent?.id ?? null,
        createdByLicenseId: ctx.license.id,
        createdByLabel: formatLicenseActorLabel(ctx.license),
      },
    });

    const all = await this.listFolders(ctx, dto.scope);
    const found = all.find((f) => f.id === created.id);
    if (found) return found;

    return {
      id: created.id,
      scope: created.scope,
      name: created.name,
      parent_id: created.parentId,
      path: created.name,
      item_count: 0,
      child_count: 0,
      created_by_license_id: created.createdByLicenseId,
      created_by_label: created.createdByLabel || '',
      created_by_key_masked: maskLicenseKey(ctx.license.licenseKey),
      can_delete: true,
      created_at: created.createdAt.toISOString(),
      updated_at: created.updatedAt.toISOString(),
    };
  }

  async patchFolder(
    ctx: StudioAuthContext,
    folderId: string,
    dto: PatchCloudFolderDto,
  ): Promise<CloudFolderResponseItem> {
    const folder = await this.prisma.studioCloudFolder.findFirst({
      where: { id: folderId, workspaceId: ctx.workspace.id },
    });
    if (!folder) {
      throw new NotFoundException('Thư mục Cloud không tồn tại.');
    }
    assertCanMutateWorkspaceObject(ctx, folder.createdByLicenseId);

    const nextName = dto.name !== undefined ? dto.name.trim() : folder.name;
    if (!nextName) {
      throw new BadRequestException('Tên thư mục không được để trống.');
    }

    let nextParentId = folder.parentId;
    if (dto.parent_id !== undefined) {
      if (dto.parent_id === null || dto.parent_id === '') {
        nextParentId = null;
      } else {
        if (dto.parent_id === folder.id) {
          throw new BadRequestException(
            'Không thể di chuyển thư mục vào chính nó.',
          );
        }
        const targetParent = await this.resolveAndValidateFolder(
          ctx.workspace.id,
          folder.scope,
          dto.parent_id,
        );
        // Prevent moving a folder into one of its own descendants.
        let cursorId = targetParent?.parentId ?? null;
        const visited = new Set<string>([targetParent?.id ?? '']);
        while (cursorId) {
          if (cursorId === folder.id) {
            throw new BadRequestException(
              'Không thể di chuyển thư mục vào thư mục con của chính nó.',
            );
          }
          if (visited.has(cursorId)) break;
          visited.add(cursorId);
          const anc = await this.prisma.studioCloudFolder.findUnique({
            where: { id: cursorId },
            select: { parentId: true },
          });
          cursorId = anc?.parentId ?? null;
        }
        nextParentId = targetParent?.id ?? null;
      }
    }

    await this.assertUniqueSiblingName({
      workspaceId: ctx.workspace.id,
      scope: folder.scope,
      parentId: nextParentId,
      name: nextName,
      excludeId: folder.id,
    });

    await this.prisma.$transaction(async (tx) => {
      await tx.studioCloudFolder.update({
        where: { id: folder.id },
        data: {
          name: nextName,
          parentId: nextParentId,
        },
      });
      // Keep media folderTag aligned with renamed folder for clean local pull subdirs.
      if (isMediaFolderScope(folder.scope) && nextName !== folder.name) {
        await tx.studioCloudMediaAsset.updateMany({
          where: { workspaceId: ctx.workspace.id, folderId: folder.id },
          data: { folderTag: nextName },
        });
      }
    });

    const all = await this.listFolders(ctx, folder.scope);
    const updated = all.find((f) => f.id === folder.id);
    if (!updated) {
      throw new NotFoundException('Thư mục Cloud không tồn tại.');
    }
    return updated;
  }

  async deleteFolder(ctx: StudioAuthContext, folderId: string) {
    const folder = await this.prisma.studioCloudFolder.findFirst({
      where: { id: folderId, workspaceId: ctx.workspace.id },
    });
    if (!folder) {
      throw new NotFoundException('Thư mục Cloud không tồn tại.');
    }
    assertCanMutateWorkspaceObject(ctx, folder.createdByLicenseId);

    const parentFolder = folder.parentId
      ? await this.prisma.studioCloudFolder.findUnique({
          where: { id: folder.parentId },
          select: { id: true, name: true },
        })
      : null;

    await this.prisma.$transaction(async (tx) => {
      // Relocate child folders and items safely up to parent folder (or root) so files are never lost.
      await tx.studioCloudFolder.updateMany({
        where: { workspaceId: ctx.workspace.id, parentId: folder.id },
        data: { parentId: folder.parentId },
      });
      await tx.studioCloudPreset.updateMany({
        where: { workspaceId: ctx.workspace.id, folderId: folder.id },
        data: { folderId: folder.parentId },
      });
      await tx.studioCloudProject.updateMany({
        where: { workspaceId: ctx.workspace.id, folderId: folder.id },
        data: { folderId: folder.parentId },
      });
      await tx.studioCloudMediaAsset.updateMany({
        where: { workspaceId: ctx.workspace.id, folderId: folder.id },
        data: {
          folderId: folder.parentId,
          folderTag: parentFolder?.name ?? '',
        },
      });
      await tx.studioCloudPreviewVideo.updateMany({
        where: { workspaceId: ctx.workspace.id, folderId: folder.id },
        data: { folderId: folder.parentId },
      });
      await tx.studioCloudOutput.updateMany({
        where: { workspaceId: ctx.workspace.id, folderId: folder.id },
        data: { folderId: folder.parentId },
      });
      await tx.studioCloudFolder.delete({ where: { id: folder.id } });
    });

    return {
      deleted: true,
      moved_to_parent_id: folder.parentId,
    };
  }

  async moveItems(ctx: StudioAuthContext, dto: MoveCloudItemsDto) {
    const wsId = ctx.workspace.id;
    const uniqueIds = Array.from(new Set(dto.item_ids.filter(Boolean)));
    if (uniqueIds.length === 0) {
      throw new BadRequestException('Chưa chọn tệp nào để di chuyển.');
    }

    const rawTarget = dto.target_folder_id?.trim() || null;
    let targetFolder: StudioCloudFolder | null = null;
    if (rawTarget) {
      targetFolder = await this.prisma.studioCloudFolder.findFirst({
        where: { id: rawTarget, workspaceId: wsId },
      });
      if (!targetFolder) {
        throw new NotFoundException('Thư mục đích không tồn tại.');
      }
    }

    if (dto.item_type === 'preset') {
      if (
        targetFolder &&
        targetFolder.scope !== StudioCloudFolderScope.PRESET
      ) {
        throw new BadRequestException('Thư mục đích phải thuộc nhóm Preset.');
      }
      const rows = await this.prisma.studioCloudPreset.findMany({
        where: { id: { in: uniqueIds }, workspaceId: wsId },
        select: { id: true, createdByLicenseId: true },
      });
      for (const row of rows) {
        assertCanMutateWorkspaceObject(ctx, row.createdByLicenseId);
      }
      await this.prisma.studioCloudPreset.updateMany({
        where: { id: { in: rows.map((r) => r.id) }, workspaceId: wsId },
        data: { folderId: targetFolder?.id ?? null },
      });
      return {
        moved_count: rows.length,
        target_folder_id: targetFolder?.id ?? null,
      };
    }

    if (dto.item_type === 'project') {
      if (
        targetFolder &&
        targetFolder.scope !== StudioCloudFolderScope.PROJECT
      ) {
        throw new BadRequestException('Thư mục đích phải thuộc nhóm Project.');
      }
      const rows = await this.prisma.studioCloudProject.findMany({
        where: { id: { in: uniqueIds }, workspaceId: wsId },
        select: { id: true, createdByLicenseId: true },
      });
      for (const row of rows) {
        assertCanMutateWorkspaceObject(ctx, row.createdByLicenseId);
      }
      await this.prisma.studioCloudProject.updateMany({
        where: { id: { in: rows.map((r) => r.id) }, workspaceId: wsId },
        data: { folderId: targetFolder?.id ?? null },
      });
      return {
        moved_count: rows.length,
        target_folder_id: targetFolder?.id ?? null,
      };
    }

    if (dto.item_type === 'preview') {
      if (
        targetFolder &&
        targetFolder.scope !== StudioCloudFolderScope.PREVIEW
      ) {
        throw new BadRequestException('Thư mục đích phải thuộc nhóm Preview.');
      }
      const rows = await this.prisma.studioCloudPreviewVideo.findMany({
        where: { id: { in: uniqueIds }, workspaceId: wsId },
        select: { id: true, createdByLicenseId: true },
      });
      for (const row of rows) {
        assertCanMutateWorkspaceObject(ctx, row.createdByLicenseId);
      }
      await this.prisma.studioCloudPreviewVideo.updateMany({
        where: { id: { in: rows.map((r) => r.id) }, workspaceId: wsId },
        data: { folderId: targetFolder?.id ?? null },
      });
      return {
        moved_count: rows.length,
        target_folder_id: targetFolder?.id ?? null,
      };
    }

    if (dto.item_type === 'output') {
      if (
        targetFolder &&
        targetFolder.scope !== StudioCloudFolderScope.OUTPUT
      ) {
        throw new BadRequestException(
          'Thư mục đích phải thuộc nhóm Thành phẩm (Outputs).',
        );
      }
      const rows = await this.prisma.studioCloudOutput.findMany({
        where: { id: { in: uniqueIds }, workspaceId: wsId },
        select: { id: true, createdByLicenseId: true },
      });
      for (const row of rows) {
        assertCanMutateWorkspaceObject(ctx, row.createdByLicenseId);
      }
      await this.prisma.studioCloudOutput.updateMany({
        where: { id: { in: rows.map((r) => r.id) }, workspaceId: wsId },
        data: { folderId: targetFolder?.id ?? null },
      });
      return {
        moved_count: rows.length,
        target_folder_id: targetFolder?.id ?? null,
      };
    }

    // Media assets: verify every asset's category matches targetFolder.scope if moving into a folder.
    const mediaRows = await this.prisma.studioCloudMediaAsset.findMany({
      where: { id: { in: uniqueIds }, workspaceId: wsId },
      select: { id: true, category: true, createdByLicenseId: true },
    });
    for (const row of mediaRows) {
      assertCanMutateWorkspaceObject(ctx, row.createdByLicenseId);
      if (
        targetFolder &&
        mediaCategoryToFolderScope(row.category) !== targetFolder.scope
      ) {
        throw new BadRequestException(
          'Tệp Media không cùng loại với thư mục đích.',
        );
      }
    }
    await this.prisma.studioCloudMediaAsset.updateMany({
      where: { id: { in: mediaRows.map((r) => r.id) }, workspaceId: wsId },
      data: {
        folderId: targetFolder?.id ?? null,
        folderTag: targetFolder?.name ?? '',
      },
    });
    return {
      moved_count: mediaRows.length,
      target_folder_id: targetFolder?.id ?? null,
    };
  }
}
