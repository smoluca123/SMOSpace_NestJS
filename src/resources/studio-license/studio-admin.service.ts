import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  StudioCloudObjectStatus,
  StudioLicenseStatus,
  StudioTeamRole,
} from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { AdminListWorkspacesQueryDto } from 'src/resources/studio-license/dto/studio-license.dto';
import { StorjS3Service } from 'src/resources/studio-license/storj-s3.service';

export type AdminWorkspaceObjectType =
  | 'preset'
  | 'project'
  | 'media'
  | 'preview';

export interface AdminWorkspaceObjectItem {
  id: string;
  type: AdminWorkspaceObjectType;
  title: string;
  category?: string;
  size_bytes: number;
  created_at: string;
  created_by_label?: string;
}

const STALE_PENDING_WINDOW_MS = 2 * 60 * 60 * 1000; // 2 hours

/**
 * Admin Toolbox analytics, Cloud Workspace explorer, storage reconciliation,
 * and Storj orphan cleanup service.
 */
@Injectable()
export class StudioAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storj: StorjS3Service,
  ) {}

  async getStats() {
    const [
      totalLicenses,
      activeLicenses,
      adminLicenses,
      totalWorkspaces,
      teamWorkspaces,
      storageAgg,
      presetsCount,
      projectsCount,
      mediaCount,
      previewsCount,
      topWorkspaces,
    ] = await Promise.all([
      this.prisma.studioLicense.count(),
      this.prisma.studioLicense.count({
        where: { status: StudioLicenseStatus.ACTIVE },
      }),
      this.prisma.studioLicense.count({
        where: { isAdmin: true, status: StudioLicenseStatus.ACTIVE },
      }),
      this.prisma.studioCloudWorkspace.count(),
      this.prisma.studioCloudWorkspace.count({
        where: { maxSeats: { gt: 1 } },
      }),
      this.prisma.studioCloudWorkspace.aggregate({
        _sum: {
          storageUsedBytes: true,
          storageLimitBytes: true,
        },
      }),
      this.prisma.studioCloudPreset.count(),
      this.prisma.studioCloudProject.count({
        where: { status: StudioCloudObjectStatus.READY },
      }),
      this.prisma.studioCloudMediaAsset.count({
        where: { status: StudioCloudObjectStatus.READY },
      }),
      this.prisma.studioCloudPreviewVideo.count({
        where: { status: StudioCloudObjectStatus.READY },
      }),
      this.prisma.studioCloudWorkspace.findMany({
        orderBy: { storageUsedBytes: 'desc' },
        take: 10,
        include: {
          ownerLicense: {
            select: {
              licenseKey: true,
              plan: true,
              customerName: true,
            },
          },
        },
      }),
    ]);

    return {
      total_licenses: totalLicenses,
      active_licenses: activeLicenses,
      admin_licenses: adminLicenses,
      total_workspaces: totalWorkspaces,
      team_workspaces: teamWorkspaces,
      total_storage_used_bytes: Number(
        storageAgg._sum.storageUsedBytes ?? BigInt(0),
      ),
      total_storage_limit_bytes: Number(
        storageAgg._sum.storageLimitBytes ?? BigInt(0),
      ),
      storj_configured: this.storj.isConfigured(),
      objects_count: {
        presets: presetsCount,
        projects: projectsCount,
        media: mediaCount,
        previews: previewsCount,
      },
      top_workspaces: topWorkspaces.map((ws) => ({
        id: ws.id,
        name: ws.name,
        owner_key: ws.ownerLicense.licenseKey,
        owner_plan: ws.ownerLicense.plan,
        customer_name: ws.ownerLicense.customerName,
        max_seats: ws.maxSeats,
        storage_used_bytes: Number(ws.storageUsedBytes),
        storage_limit_bytes: Number(ws.storageLimitBytes),
      })),
    };
  }

  async listWorkspaces(query: AdminListWorkspacesQueryDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 25;
    const where: Prisma.StudioCloudWorkspaceWhereInput = {};

    if (query.search?.trim()) {
      const term = query.search.trim();
      where.OR = [
        { name: { contains: term, mode: 'insensitive' } },
        {
          ownerLicense: { licenseKey: { contains: term, mode: 'insensitive' } },
        },
        {
          ownerLicense: {
            customerName: { contains: term, mode: 'insensitive' },
          },
        },
        {
          ownerLicense: {
            customerEmail: { contains: term, mode: 'insensitive' },
          },
        },
      ];
    }

    const [totalCount, rows] = await Promise.all([
      this.prisma.studioCloudWorkspace.count({ where }),
      this.prisma.studioCloudWorkspace.findMany({
        where,
        orderBy: { storageUsedBytes: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          ownerLicense: {
            select: {
              id: true,
              licenseKey: true,
              plan: true,
              customerName: true,
            },
          },
          _count: {
            select: {
              presets: true,
              projects: true,
              mediaAssets: true,
              previewVideos: true,
            },
          },
        },
      }),
    ]);

    const ownerIds = rows.map((r) => r.ownerLicenseId);
    const memberCounts = new Map<string, number>();
    if (ownerIds.length > 0) {
      const grouped = await this.prisma.studioLicense.groupBy({
        by: ['parentLicenseId'],
        where: {
          parentLicenseId: { in: ownerIds },
          teamRole: StudioTeamRole.MEMBER,
          status: { not: StudioLicenseStatus.REVOKED },
        },
        _count: { id: true },
      });
      for (const g of grouped) {
        if (g.parentLicenseId) {
          memberCounts.set(g.parentLicenseId, g._count.id);
        }
      }
    }

    return {
      items: rows.map((ws) => ({
        id: ws.id,
        name: ws.name,
        owner_key: ws.ownerLicense.licenseKey,
        owner_plan: ws.ownerLicense.plan,
        customer_name: ws.ownerLicense.customerName,
        max_seats: ws.maxSeats,
        used_seats: 1 + (memberCounts.get(ws.ownerLicenseId) ?? 0),
        storage_used_bytes: Number(ws.storageUsedBytes),
        storage_limit_bytes: Number(ws.storageLimitBytes),
        presets_count: ws._count.presets,
        projects_count: ws._count.projects,
        media_count: ws._count.mediaAssets,
        previews_count: ws._count.previewVideos,
        created_at: ws.createdAt.toISOString(),
      })),
      total: totalCount,
      totalCount,
      currentPage: page,
      pageSize,
    };
  }

  async listWorkspaceObjects(
    workspaceId: string,
    type: 'all' | AdminWorkspaceObjectType = 'all',
  ) {
    const ws = await this.prisma.studioCloudWorkspace.findUnique({
      where: { id: workspaceId },
      select: { id: true },
    });
    if (!ws) {
      throw new NotFoundException('Cloud Workspace không tồn tại.');
    }

    const items: AdminWorkspaceObjectItem[] = [];

    if (type === 'all' || type === 'preset') {
      const presets = await this.prisma.studioCloudPreset.findMany({
        where: { workspaceId },
        orderBy: { createdAt: 'desc' },
        take: 200,
      });
      for (const p of presets) {
        items.push({
          id: p.id,
          type: 'preset',
          title: p.name,
          category: 'PRESET',
          size_bytes: Number(p.sizeBytes),
          created_at: p.createdAt.toISOString(),
          created_by_label: p.createdByLabel || undefined,
        });
      }
    }

    if (type === 'all' || type === 'project') {
      const projects = await this.prisma.studioCloudProject.findMany({
        where: { workspaceId, status: StudioCloudObjectStatus.READY },
        orderBy: { createdAt: 'desc' },
        take: 200,
      });
      for (const p of projects) {
        items.push({
          id: p.id,
          type: 'project',
          title: `${p.name} (v${p.version})`,
          category: 'PROJECT',
          size_bytes: Number(p.sizeBytes),
          created_at: p.createdAt.toISOString(),
          created_by_label: p.createdByLabel || undefined,
        });
      }
    }

    if (type === 'all' || type === 'media') {
      const media = await this.prisma.studioCloudMediaAsset.findMany({
        where: { workspaceId, status: StudioCloudObjectStatus.READY },
        orderBy: { createdAt: 'desc' },
        take: 300,
      });
      for (const m of media) {
        items.push({
          id: m.id,
          type: 'media',
          title: m.title || m.fileName,
          category: m.category,
          size_bytes: Number(m.sizeBytes + m.thumbnailSizeBytes),
          created_at: m.createdAt.toISOString(),
          created_by_label: m.createdByLabel || undefined,
        });
      }
    }

    if (type === 'all' || type === 'preview') {
      const previews = await this.prisma.studioCloudPreviewVideo.findMany({
        where: { workspaceId, status: StudioCloudObjectStatus.READY },
        orderBy: { createdAt: 'desc' },
        take: 200,
      });
      for (const v of previews) {
        items.push({
          id: v.id,
          type: 'preview',
          title: v.title,
          category: `PREVIEW ${v.resolution}`,
          size_bytes: Number(v.sizeBytes + v.thumbnailSizeBytes),
          created_at: v.createdAt.toISOString(),
          created_by_label: v.createdByLabel || undefined,
        });
      }
    }

    items.sort(
      (a, b) =>
        new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
    );

    return {
      workspace_id: workspaceId,
      items,
    };
  }

  async recalculateWorkspaceUsage(workspaceId: string) {
    const ws = await this.prisma.studioCloudWorkspace.findUnique({
      where: { id: workspaceId },
    });
    if (!ws) {
      throw new NotFoundException('Cloud Workspace không tồn tại.');
    }

    const [presetsAgg, projectsAgg, mediaAgg, previewsAgg] = await Promise.all([
      this.prisma.studioCloudPreset.aggregate({
        where: { workspaceId },
        _sum: { sizeBytes: true },
      }),
      this.prisma.studioCloudProject.aggregate({
        where: { workspaceId, status: StudioCloudObjectStatus.READY },
        _sum: { sizeBytes: true },
      }),
      this.prisma.studioCloudMediaAsset.aggregate({
        where: { workspaceId, status: StudioCloudObjectStatus.READY },
        _sum: { sizeBytes: true, thumbnailSizeBytes: true },
      }),
      this.prisma.studioCloudPreviewVideo.aggregate({
        where: { workspaceId, status: StudioCloudObjectStatus.READY },
        _sum: { sizeBytes: true, thumbnailSizeBytes: true },
      }),
    ]);

    const exactUsed =
      (presetsAgg._sum.sizeBytes ?? BigInt(0)) +
      (projectsAgg._sum.sizeBytes ?? BigInt(0)) +
      (mediaAgg._sum.sizeBytes ?? BigInt(0)) +
      (mediaAgg._sum.thumbnailSizeBytes ?? BigInt(0)) +
      (previewsAgg._sum.sizeBytes ?? BigInt(0)) +
      (previewsAgg._sum.thumbnailSizeBytes ?? BigInt(0));

    const updated = await this.prisma.studioCloudWorkspace.update({
      where: { id: workspaceId },
      data: { storageUsedBytes: exactUsed },
    });

    return {
      workspace_id: updated.id,
      storage_used_bytes: Number(updated.storageUsedBytes),
      storage_limit_bytes: Number(updated.storageLimitBytes),
    };
  }

  async deleteWorkspaceObject(
    workspaceId: string,
    type: string,
    objectId: string,
  ) {
    const keysToDelete: Array<string | null | undefined> = [];
    let reclaimBytes = BigInt(0);

    if (type === 'preset') {
      const row = await this.prisma.studioCloudPreset.findFirst({
        where: { id: objectId, workspaceId },
      });
      if (!row) throw new NotFoundException('Preset không tồn tại.');
      keysToDelete.push(row.storageKey);
      reclaimBytes = row.sizeBytes;
      await this.prisma.studioCloudPreset.delete({ where: { id: row.id } });
    } else if (type === 'project') {
      const row = await this.prisma.studioCloudProject.findFirst({
        where: { id: objectId, workspaceId },
      });
      if (!row) throw new NotFoundException('Project không tồn tại.');
      keysToDelete.push(row.storageKey);
      reclaimBytes =
        row.status === StudioCloudObjectStatus.READY
          ? row.sizeBytes
          : BigInt(0);
      await this.prisma.studioCloudProject.delete({ where: { id: row.id } });
    } else if (type === 'media') {
      const row = await this.prisma.studioCloudMediaAsset.findFirst({
        where: { id: objectId, workspaceId },
      });
      if (!row) throw new NotFoundException('Media Asset không tồn tại.');
      keysToDelete.push(row.storageKey, row.thumbnailKey);
      reclaimBytes =
        row.status === StudioCloudObjectStatus.READY
          ? row.sizeBytes + row.thumbnailSizeBytes
          : BigInt(0);
      await this.prisma.studioCloudMediaAsset.delete({ where: { id: row.id } });
    } else if (type === 'preview') {
      const row = await this.prisma.studioCloudPreviewVideo.findFirst({
        where: { id: objectId, workspaceId },
      });
      if (!row) throw new NotFoundException('Preview Video không tồn tại.');
      keysToDelete.push(row.storageKey, row.thumbnailKey);
      reclaimBytes =
        row.status === StudioCloudObjectStatus.READY
          ? row.sizeBytes + row.thumbnailSizeBytes
          : BigInt(0);
      await this.prisma.studioCloudPreviewVideo.delete({
        where: { id: row.id },
      });
    } else {
      throw new BadRequestException(
        'Loại đối tượng không hợp lệ (chỉ chấp nhận preset, project, media, preview).',
      );
    }

    await Promise.all(
      keysToDelete.map((key) => this.storj.deleteObjectSafe(key)),
    );

    const ws = await this.prisma.studioCloudWorkspace.findUnique({
      where: { id: workspaceId },
    });
    const nextUsed = ws
      ? ws.storageUsedBytes - reclaimBytes < BigInt(0)
        ? BigInt(0)
        : ws.storageUsedBytes - reclaimBytes
      : BigInt(0);

    const updatedWs = ws
      ? await this.prisma.studioCloudWorkspace.update({
          where: { id: workspaceId },
          data: { storageUsedBytes: nextUsed },
        })
      : null;

    return {
      deleted: true,
      storage_used_bytes: updatedWs ? Number(updatedWs.storageUsedBytes) : 0,
      storage_limit_bytes: updatedWs ? Number(updatedWs.storageLimitBytes) : 0,
    };
  }

  async cleanupPendingUploads() {
    const cutoff = new Date(Date.now() - STALE_PENDING_WINDOW_MS);

    const [staleProjects, staleMedia, stalePreviews] = await Promise.all([
      this.prisma.studioCloudProject.findMany({
        where: {
          status: StudioCloudObjectStatus.PENDING,
          createdAt: { lt: cutoff },
        },
        select: { id: true, storageKey: true },
      }),
      this.prisma.studioCloudMediaAsset.findMany({
        where: {
          status: StudioCloudObjectStatus.PENDING,
          createdAt: { lt: cutoff },
        },
        select: { id: true, storageKey: true, thumbnailKey: true },
      }),
      this.prisma.studioCloudPreviewVideo.findMany({
        where: {
          status: StudioCloudObjectStatus.PENDING,
          createdAt: { lt: cutoff },
        },
        select: { id: true, storageKey: true, thumbnailKey: true },
      }),
    ]);

    const keysToDelete: Array<string | null | undefined> = [];
    for (const p of staleProjects) keysToDelete.push(p.storageKey);
    for (const m of staleMedia) keysToDelete.push(m.storageKey, m.thumbnailKey);
    for (const v of stalePreviews)
      keysToDelete.push(v.storageKey, v.thumbnailKey);

    await Promise.all(
      keysToDelete.map((key) => this.storj.deleteObjectSafe(key)),
    );

    const [delProjects, delMedia, delPreviews] = await Promise.all([
      staleProjects.length > 0
        ? this.prisma.studioCloudProject.deleteMany({
            where: { id: { in: staleProjects.map((p) => p.id) } },
          })
        : Promise.resolve({ count: 0 }),
      staleMedia.length > 0
        ? this.prisma.studioCloudMediaAsset.deleteMany({
            where: { id: { in: staleMedia.map((m) => m.id) } },
          })
        : Promise.resolve({ count: 0 }),
      stalePreviews.length > 0
        ? this.prisma.studioCloudPreviewVideo.deleteMany({
            where: { id: { in: stalePreviews.map((v) => v.id) } },
          })
        : Promise.resolve({ count: 0 }),
    ]);

    return {
      cleaned_projects: delProjects.count,
      cleaned_media: delMedia.count,
      cleaned_previews: delPreviews.count,
    };
  }
}
