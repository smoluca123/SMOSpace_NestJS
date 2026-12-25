import {
  BadRequestException,
  ConflictException,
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
import {
  AdminListWorkspaceMembersQueryDto,
  AdminListWorkspacesQueryDto,
} from 'src/resources/studio-license/dto/studio-license.dto';
import { TeamCreateMemberDto } from 'src/resources/studio-license/dto/studio-team.dto';
import { StudioAdminActor } from 'src/resources/studio-license/guards/studio-license-admin.guard';
import { StorjS3Service } from 'src/resources/studio-license/storj-s3.service';
import {
  generateMemberLicenseKey,
  normalizeLicenseKey,
} from 'src/resources/studio-license/studio-license.policy';

export type AdminWorkspaceObjectType =
  | 'preset'
  | 'project'
  | 'media'
  | 'preview'
  | 'output';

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
      outputsCount,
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
      this.prisma.studioCloudOutput.count({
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
        outputs: outputsCount,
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
              outputs: true,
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
        outputs_count: ws._count.outputs,
        created_at: ws.createdAt.toISOString(),
      })),
      total: totalCount,
      totalCount,
      currentPage: page,
      pageSize,
      totalPage: Math.max(1, Math.ceil(totalCount / pageSize)),
      total_pages: Math.max(1, Math.ceil(totalCount / pageSize)),
    };
  }

  /**
   * Admin: Permanently delete a license key.
   * - Enforces self-protection so an Admin cannot delete the active key they are authenticated with.
   * - Deleting a Workspace OWNER key cleans up child MEMBER keys and deletes all Storj S3 objects.
   * - Deleting a MEMBER key preserves shared Team Cloud assets (schema sets createdByLicenseId -> null).
   */
  async deleteLicense(licenseKey: string, actor?: StudioAdminActor) {
    const normalizedKey = normalizeLicenseKey(licenseKey);
    const existing = await this.prisma.studioLicense.findUnique({
      where: { licenseKey: normalizedKey },
      include: {
        ownedWorkspace: {
          include: {
            presets: { select: { storageKey: true } },
            projects: { select: { storageKey: true } },
            mediaAssets: { select: { storageKey: true, thumbnailKey: true } },
            previewVideos: { select: { storageKey: true, thumbnailKey: true } },
            outputs: { select: { storageKey: true, thumbnailKey: true } },
          },
        },
      },
    });

    if (!existing) {
      throw new NotFoundException(
        `License key ${normalizedKey} không tồn tại.`,
      );
    }

    if (actor && !actor.viaSecret && actor.license?.id === existing.id) {
      throw new BadRequestException(
        'Không thể tự xóa chính License Key Admin đang đăng nhập.',
      );
    }

    const keysToDelete: Array<string | null | undefined> = [];
    if (existing.ownedWorkspace) {
      for (const p of existing.ownedWorkspace.presets) {
        if (p.storageKey) keysToDelete.push(p.storageKey);
      }
      for (const pr of existing.ownedWorkspace.projects) {
        if (pr.storageKey) keysToDelete.push(pr.storageKey);
      }
      for (const m of existing.ownedWorkspace.mediaAssets) {
        if (m.storageKey) keysToDelete.push(m.storageKey);
        if (m.thumbnailKey) keysToDelete.push(m.thumbnailKey);
      }
      for (const v of existing.ownedWorkspace.previewVideos) {
        if (v.storageKey) keysToDelete.push(v.storageKey);
        if (v.thumbnailKey) keysToDelete.push(v.thumbnailKey);
      }
      for (const o of existing.ownedWorkspace.outputs) {
        if (o.storageKey) keysToDelete.push(o.storageKey);
        if (o.thumbnailKey) keysToDelete.push(o.thumbnailKey);
      }
    }

    let deletedMembersCount = 0;
    await this.prisma.$transaction(async (tx) => {
      if (existing.ownedWorkspace) {
        const delMembers = await tx.studioLicense.deleteMany({
          where: {
            id: { not: existing.id },
            OR: [
              { workspaceId: existing.ownedWorkspace.id },
              { parentLicenseId: existing.id },
            ],
          },
        });
        deletedMembersCount = delMembers.count;
      } else if (existing.teamRole === StudioTeamRole.OWNER) {
        const delMembers = await tx.studioLicense.deleteMany({
          where: {
            id: { not: existing.id },
            parentLicenseId: existing.id,
          },
        });
        deletedMembersCount = delMembers.count;
      }

      await tx.studioLicense.delete({ where: { id: existing.id } });
    });

    if (keysToDelete.length > 0) {
      await Promise.all(
        keysToDelete.map((key) => this.storj.deleteObjectSafe(key)),
      );
    }

    return {
      deleted: true,
      license_key: existing.licenseKey,
      deleted_member_keys: deletedMembersCount,
      deleted_storage_objects: keysToDelete.length,
    };
  }

  /**
   * Admin: Paginated list of Team MEMBER license keys belonging to a Cloud Workspace.
   */
  async listWorkspaceMembers(
    workspaceId: string,
    query: AdminListWorkspaceMembersQueryDto,
  ) {
    const ws = await this.prisma.studioCloudWorkspace.findUnique({
      where: { id: workspaceId },
      select: { id: true, ownerLicenseId: true },
    });
    if (!ws) {
      throw new NotFoundException('Cloud Workspace không tồn tại.');
    }

    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 10;

    const andFilters: Prisma.StudioLicenseWhereInput[] = [
      { teamRole: StudioTeamRole.MEMBER },
      {
        OR: [{ workspaceId: ws.id }, { parentLicenseId: ws.ownerLicenseId }],
      },
    ];

    if (query.status) {
      andFilters.push({ status: query.status });
    }

    if (query.search?.trim()) {
      const term = query.search.trim();
      andFilters.push({
        OR: [
          { licenseKey: { contains: term, mode: 'insensitive' } },
          { memberLabel: { contains: term, mode: 'insensitive' } },
          { customerName: { contains: term, mode: 'insensitive' } },
          { customerEmail: { contains: term, mode: 'insensitive' } },
          { hwid: { contains: term, mode: 'insensitive' } },
          { note: { contains: term, mode: 'insensitive' } },
        ],
      });
    }

    const where: Prisma.StudioLicenseWhereInput = { AND: andFilters };

    const [totalCount, rows] = await Promise.all([
      this.prisma.studioLicense.count({ where }),
      this.prisma.studioLicense.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);

    return {
      items: rows.map((row) => ({
        id: row.id,
        license_key: row.licenseKey,
        plan: row.plan,
        status: row.status,
        is_admin: row.isAdmin,
        team_role: row.teamRole,
        max_seats: row.maxSeats,
        used_seats: 1,
        cloud_storage_limit_bytes: Number(row.cloudStorageLimitBytes),
        workspace_id: row.workspaceId,
        member_label: row.memberLabel,
        hwid: row.hwid,
        customer_name: row.customerName,
        customer_email: row.customerEmail,
        note: row.note,
        expires_at: row.expiresAt?.toISOString() ?? null,
        last_verified_at: row.lastVerifiedAt?.toISOString() ?? null,
        created_at: row.createdAt.toISOString(),
      })),
      total: totalCount,
      totalCount,
      currentPage: page,
      pageSize,
      totalPage: Math.max(1, Math.ceil(totalCount / pageSize)),
      total_pages: Math.max(1, Math.ceil(totalCount / pageSize)),
    };
  }

  /**
   * Admin: Directly issue a new Team MEMBER seat key for any Cloud Workspace.
   */
  async createWorkspaceMemberKey(
    workspaceId: string,
    dto: TeamCreateMemberDto,
  ) {
    const label = dto.member_label.trim();
    if (!label) {
      throw new BadRequestException(
        'Vui lòng nhập tên gợi nhớ cho thành viên.',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const workspace = await tx.studioCloudWorkspace.findUnique({
        where: { id: workspaceId },
        include: { ownerLicense: true },
      });

      if (!workspace) {
        throw new NotFoundException('Cloud Workspace không tồn tại.');
      }

      const owner = workspace.ownerLicense;
      const maxSeats = Math.max(1, workspace.maxSeats || owner.maxSeats || 1);
      const existingNonRevoked = await tx.studioLicense.count({
        where: {
          teamRole: StudioTeamRole.MEMBER,
          status: { not: StudioLicenseStatus.REVOKED },
          OR: [{ workspaceId: workspace.id }, { parentLicenseId: owner.id }],
        },
      });

      const currentUsed = 1 + existingNonRevoked;
      if (currentUsed >= maxSeats) {
        throw new ConflictException({
          error_code: 'SEAT_LIMIT_REACHED',
          message: `Workspace đã dùng hết ${currentUsed}/${maxSeats} seats. Hãy tăng Max Seats hoặc thu hồi/xóa key thành viên cũ.`,
        });
      }

      let memberKey = generateMemberLicenseKey();
      while (
        await tx.studioLicense.findUnique({
          where: { licenseKey: memberKey },
          select: { id: true },
        })
      ) {
        memberKey = generateMemberLicenseKey();
      }

      const created = await tx.studioLicense.create({
        data: {
          licenseKey: memberKey,
          plan: owner.plan,
          status: StudioLicenseStatus.ACTIVE,
          isAdmin: false,
          teamRole: StudioTeamRole.MEMBER,
          maxSeats: 1,
          parentLicenseId: owner.id,
          workspaceId: workspace.id,
          memberLabel: label,
          customerName: dto.customer_name?.trim() || label,
          customerEmail: dto.customer_email?.trim() || null,
          note: dto.note?.trim() || null,
          expiresAt: owner.expiresAt,
          durationDays: owner.durationDays,
          cloudStorageLimitBytes: workspace.storageLimitBytes,
        },
      });

      const nextUsed = currentUsed + 1;
      return {
        license_key: created.licenseKey,
        member: {
          id: created.id,
          license_key: created.licenseKey,
          plan: created.plan,
          status: created.status,
          is_admin: created.isAdmin,
          team_role: created.teamRole,
          max_seats: created.maxSeats,
          used_seats: 1,
          cloud_storage_limit_bytes: Number(created.cloudStorageLimitBytes),
          workspace_id: created.workspaceId,
          member_label: created.memberLabel,
          hwid: null,
          customer_name: created.customerName,
          customer_email: created.customerEmail,
          note: created.note,
          expires_at: created.expiresAt?.toISOString() ?? null,
          last_verified_at: null,
          created_at: created.createdAt.toISOString(),
        },
        used_seats: nextUsed,
        max_seats: maxSeats,
        available_seats: Math.max(0, maxSeats - nextUsed),
      };
    });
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

    if (type === 'all' || type === 'output') {
      const outputs = await this.prisma.studioCloudOutput.findMany({
        where: { workspaceId, status: StudioCloudObjectStatus.READY },
        orderBy: { createdAt: 'desc' },
        take: 300,
      });
      for (const o of outputs) {
        items.push({
          id: o.id,
          type: 'output',
          title: o.title || o.fileName,
          category: `OUTPUT ${o.resolution}`,
          size_bytes: Number(o.sizeBytes + o.thumbnailSizeBytes),
          created_at: o.createdAt.toISOString(),
          created_by_label: o.createdByLabel || undefined,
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

    const [presetsAgg, projectsAgg, mediaAgg, previewsAgg, outputsAgg] =
      await Promise.all([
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
        this.prisma.studioCloudOutput.aggregate({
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
      (previewsAgg._sum.thumbnailSizeBytes ?? BigInt(0)) +
      (outputsAgg._sum.sizeBytes ?? BigInt(0)) +
      (outputsAgg._sum.thumbnailSizeBytes ?? BigInt(0));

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
    } else if (type === 'output') {
      const row = await this.prisma.studioCloudOutput.findFirst({
        where: { id: objectId, workspaceId },
      });
      if (!row) throw new NotFoundException('Video thành phẩm không tồn tại.');
      keysToDelete.push(row.storageKey, row.thumbnailKey);
      reclaimBytes =
        row.status === StudioCloudObjectStatus.READY
          ? row.sizeBytes + row.thumbnailSizeBytes
          : BigInt(0);
      await this.prisma.studioCloudOutput.delete({
        where: { id: row.id },
      });
    } else {
      throw new BadRequestException(
        'Loại đối tượng không hợp lệ (chỉ chấp nhận preset, project, media, preview, output).',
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

    const [
      staleProjects,
      staleMedia,
      stalePreviews,
      staleOutputs,
      staleStoreAssets,
    ] = await Promise.all([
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
      this.prisma.studioCloudOutput.findMany({
        where: {
          status: StudioCloudObjectStatus.PENDING,
          createdAt: { lt: cutoff },
        },
        select: { id: true, storageKey: true, thumbnailKey: true },
      }),
      this.prisma.studioStoreAsset.findMany({
        where: {
          status: StudioCloudObjectStatus.PENDING,
          createdAt: { lt: cutoff },
        },
        select: { id: true, s3Key: true, previewS3Key: true },
      }),
    ]);

    const keysToDelete: Array<string | null | undefined> = [];
    for (const p of staleProjects) keysToDelete.push(p.storageKey);
    for (const m of staleMedia) keysToDelete.push(m.storageKey, m.thumbnailKey);
    for (const v of stalePreviews)
      keysToDelete.push(v.storageKey, v.thumbnailKey);
    for (const o of staleOutputs)
      keysToDelete.push(o.storageKey, o.thumbnailKey);
    for (const a of staleStoreAssets)
      keysToDelete.push(a.s3Key, a.previewS3Key);

    await Promise.all(
      keysToDelete.map((key) => this.storj.deleteObjectSafe(key)),
    );

    const [delProjects, delMedia, delPreviews, delOutputs, delStoreAssets] =
      await Promise.all([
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
        staleOutputs.length > 0
          ? this.prisma.studioCloudOutput.deleteMany({
              where: { id: { in: staleOutputs.map((o) => o.id) } },
            })
          : Promise.resolve({ count: 0 }),
        staleStoreAssets.length > 0
          ? this.prisma.studioStoreAsset.deleteMany({
              where: { id: { in: staleStoreAssets.map((a) => a.id) } },
            })
          : Promise.resolve({ count: 0 }),
      ]);

    return {
      cleaned_projects: delProjects.count,
      cleaned_media: delMedia.count,
      cleaned_previews: delPreviews.count,
      cleaned_outputs: delOutputs.count,
      cleaned_store_assets: delStoreAssets.count,
    };
  }
}
