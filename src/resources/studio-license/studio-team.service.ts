import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  StudioHwidResetActor,
  StudioLicense,
  StudioLicenseStatus,
  StudioTeamRole,
} from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import {
  TeamCreateMemberDto,
  TeamRenameWorkspaceDto,
  TeamResetMemberHwidDto,
} from 'src/resources/studio-license/dto/studio-team.dto';
import { StudioAuthContext } from 'src/resources/studio-license/guards/studio-license-auth.guard';
import {
  generateMemberLicenseKey,
  isTeamPlan,
  LICENSE_PLAN_POLICIES,
  maskLicenseKey,
} from 'src/resources/studio-license/studio-license.policy';

export interface TeamMemberItemResponse {
  id: string;
  member_label: string;
  status: string;
  key_masked: string;
  bound_hwid_masked: string | null;
  customer_email: string | null;
  note: string | null;
  activated_at: string | null;
  last_verified_at: string | null;
  created_at: string;
}

export interface TeamWorkspaceInfoResponse {
  workspace_id: string;
  workspace_name: string;
  plan: string;
  team_role: string;
  max_seats: number;
  used_seats: number;
  available_seats: number;
  storage_used_bytes: number;
  storage_limit_bytes: number;
  members: TeamMemberItemResponse[];
}

@Injectable()
export class StudioTeamService {
  constructor(private readonly prisma: PrismaService) {}

  private mapMember(member: StudioLicense): TeamMemberItemResponse {
    return {
      id: member.id,
      member_label:
        member.memberLabel?.trim() ||
        member.customerName?.trim() ||
        maskLicenseKey(member.licenseKey),
      status: member.status,
      key_masked: maskLicenseKey(member.licenseKey),
      bound_hwid_masked: member.hwid ? maskLicenseKey(member.hwid) : null,
      customer_email: member.customerEmail,
      note: member.note,
      activated_at: member.activatedAt?.toISOString() ?? null,
      last_verified_at: member.lastVerifiedAt?.toISOString() ?? null,
      created_at: member.createdAt.toISOString(),
    };
  }

  private assertTeamOwner(ctx: StudioAuthContext): void {
    const canManageTeam =
      ctx.license.teamRole === StudioTeamRole.OWNER &&
      (isTeamPlan(ctx.license.plan) ||
        ctx.license.maxSeats > 1 ||
        ctx.workspace.maxSeats > 1);

    if (!canManageTeam) {
      throw new ForbiddenException(
        'Chỉ chủ gói Team hoặc Doanh nghiệp (Owner) mới có quyền quản lý thành viên và seats.',
      );
    }
  }

  async getTeamInfo(
    ctx: StudioAuthContext,
  ): Promise<TeamWorkspaceInfoResponse> {
    const ownerLicense =
      ctx.license.teamRole === StudioTeamRole.MEMBER && ctx.parentLicense
        ? ctx.parentLicense
        : ctx.license;

    const [workspace, members] = await Promise.all([
      this.prisma.studioCloudWorkspace.findUnique({
        where: { id: ctx.workspace.id },
      }),
      this.prisma.studioLicense.findMany({
        where: {
          parentLicenseId: ownerLicense.id,
          teamRole: StudioTeamRole.MEMBER,
        },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    const activeWorkspace = workspace ?? ctx.workspace;
    const nonRevokedMembers = members.filter(
      (m) => m.status !== StudioLicenseStatus.REVOKED,
    ).length;
    const maxSeats = Math.max(
      1,
      activeWorkspace.maxSeats || ownerLicense.maxSeats || 1,
    );
    const usedSeats = 1 + nonRevokedMembers;
    const availableSeats = Math.max(0, maxSeats - usedSeats);
    const policy = LICENSE_PLAN_POLICIES[ownerLicense.plan];

    return {
      workspace_id: activeWorkspace.id,
      workspace_name: activeWorkspace.name,
      plan: policy.planCode,
      team_role: ctx.license.teamRole.toLowerCase(),
      max_seats: maxSeats,
      used_seats: usedSeats,
      available_seats: availableSeats,
      storage_used_bytes: Number(activeWorkspace.storageUsedBytes),
      storage_limit_bytes: Number(activeWorkspace.storageLimitBytes),
      members: members.map((m) => this.mapMember(m)),
    };
  }

  async createMemberKey(ctx: StudioAuthContext, dto: TeamCreateMemberDto) {
    this.assertTeamOwner(ctx);

    return this.prisma.$transaction(async (tx) => {
      const owner = await tx.studioLicense.findUnique({
        where: { id: ctx.license.id },
      });
      const workspace = await tx.studioCloudWorkspace.findUnique({
        where: { id: ctx.workspace.id },
      });

      if (!owner || !workspace) {
        throw new NotFoundException('Không tìm thấy gói Team hoặc Workspace.');
      }

      const maxSeats = Math.max(1, workspace.maxSeats || owner.maxSeats || 1);
      const existingNonRevoked = await tx.studioLicense.count({
        where: {
          parentLicenseId: owner.id,
          teamRole: StudioTeamRole.MEMBER,
          status: { not: StudioLicenseStatus.REVOKED },
        },
      });

      const currentUsed = 1 + existingNonRevoked;
      if (currentUsed >= maxSeats) {
        throw new ConflictException({
          error_code: 'SEAT_LIMIT_REACHED',
          message: `Gói Team đã dùng hết ${currentUsed}/${maxSeats} seats. Hãy thu hồi thành viên cũ hoặc liên hệ Admin để mở rộng thêm seats.`,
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

      const label = dto.member_label.trim();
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
        member: this.mapMember(created),
        used_seats: nextUsed,
        max_seats: maxSeats,
        available_seats: Math.max(0, maxSeats - nextUsed),
      };
    });
  }

  async revokeMemberKey(
    ctx: StudioAuthContext,
    memberId: string,
  ): Promise<TeamWorkspaceInfoResponse> {
    this.assertTeamOwner(ctx);

    const member = await this.prisma.studioLicense.findFirst({
      where: {
        id: memberId,
        parentLicenseId: ctx.license.id,
        teamRole: StudioTeamRole.MEMBER,
      },
    });

    if (!member) {
      throw new NotFoundException(
        'Không tìm thấy License thành viên thuộc Team của bạn.',
      );
    }

    if (member.status !== StudioLicenseStatus.REVOKED) {
      await this.prisma.studioLicense.update({
        where: { id: member.id },
        data: { status: StudioLicenseStatus.REVOKED },
      });
    }

    return this.getTeamInfo(ctx);
  }

  async resetMemberHwid(
    ctx: StudioAuthContext,
    memberId: string,
    dto: TeamResetMemberHwidDto,
    clientIp: string | null,
  ): Promise<TeamWorkspaceInfoResponse> {
    this.assertTeamOwner(ctx);

    await this.prisma.$transaction(async (tx) => {
      const member = await tx.studioLicense.findFirst({
        where: {
          id: memberId,
          parentLicenseId: ctx.license.id,
          teamRole: StudioTeamRole.MEMBER,
        },
      });

      if (!member) {
        throw new NotFoundException(
          'Không tìm thấy License thành viên thuộc Team của bạn.',
        );
      }

      await tx.studioLicenseHwidResetLog.create({
        data: {
          licenseId: member.id,
          previousHwid: member.hwid,
          newHwid: null,
          actor: StudioHwidResetActor.TEAM_OWNER,
          reason:
            dto.reason?.trim() ||
            'Chủ Team gỡ HWID để thành viên chuyển máy làm việc',
          ipAddress: clientIp,
        },
      });

      await tx.studioLicense.update({
        where: { id: member.id },
        data: {
          hwid: null,
          hwidBoundAt: null,
        },
      });
    });

    return this.getTeamInfo(ctx);
  }

  async renameWorkspace(
    ctx: StudioAuthContext,
    dto: TeamRenameWorkspaceDto,
  ): Promise<{ workspace_id: string; workspace_name: string }> {
    if (
      ctx.license.teamRole === StudioTeamRole.MEMBER &&
      !ctx.license.isAdmin
    ) {
      throw new ForbiddenException(
        'Chỉ Chủ Workspace / Chủ Team mới có thể đổi tên Workspace.',
      );
    }

    const updated = await this.prisma.studioCloudWorkspace.update({
      where: { id: ctx.workspace.id },
      data: { name: dto.name.trim() },
    });

    return {
      workspace_id: updated.id,
      workspace_name: updated.name,
    };
  }
}
