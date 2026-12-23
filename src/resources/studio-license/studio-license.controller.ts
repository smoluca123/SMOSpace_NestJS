import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Request } from 'express';
import {
  AdminGenerateLicensesDto,
  AdminListLicensesQueryDto,
  AdminListWorkspaceMembersQueryDto,
  AdminListWorkspacesQueryDto,
  AdminResetHwidDto,
  AdminUpdateLicenseDto,
  AdminWorkspaceObjectsQueryDto,
  HeartbeatStudioLicenseDto,
  ResetStudioLicenseHwidDto,
  VerifyStudioLicenseDto,
} from 'src/resources/studio-license/dto/studio-license.dto';
import { TeamCreateMemberDto } from 'src/resources/studio-license/dto/studio-team.dto';
import {
  StudioAdminRequest,
  StudioLicenseAdminGuard,
} from 'src/resources/studio-license/guards/studio-license-admin.guard';
import { StudioAdminService } from 'src/resources/studio-license/studio-admin.service';
import { StudioLicenseService } from 'src/resources/studio-license/studio-license.service';

@ApiTags('Threads Studio License')
@Controller('studio-license')
export class StudioLicenseController {
  constructor(
    private readonly licenseService: StudioLicenseService,
    private readonly adminService: StudioAdminService,
  ) {}

  private extractClientIp(req: Request): string | null {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.trim()) {
      return forwarded.split(',')[0].trim();
    }
    return req.ip || req.socket?.remoteAddress || null;
  }

  @Post('verify')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @ApiOperation({
    summary:
      'Verify Threads Studio license key, bind HWID (bypassed for Admin keys), and return Team/Cloud status',
  })
  async verify(@Body() dto: VerifyStudioLicenseDto, @Req() req: Request) {
    const data = await this.licenseService.verifyLicense(
      dto,
      this.extractClientIp(req),
    );
    return {
      message: data.message,
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Post('reset-hwid')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({
    summary:
      'Self-service HWID reset (unlimited for Admin keys; plan rolling window otherwise)',
  })
  async resetHwid(@Body() dto: ResetStudioLicenseHwidDto, @Req() req: Request) {
    const data = await this.licenseService.resetHwidByUser(
      dto,
      this.extractClientIp(req),
    );
    return {
      message: data.message,
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Post('heartbeat')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @ApiOperation({
    summary:
      'Periodic session heartbeat with concurrent multi-PC detection and 24h Ed25519 lease refresh',
  })
  async heartbeat(
    @Body() dto: HeartbeatStudioLicenseDto,
    @Req() req: Request,
  ) {
    const data = await this.licenseService.heartbeatLicense(
      dto,
      this.extractClientIp(req),
    );
    return {
      message: data.message,
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  // ==================== ADMIN ENDPOINTS (Dual Auth Guard) ====================

  @Get('admin/stats')
  @UseGuards(StudioLicenseAdminGuard)
  @ApiHeader({
    name: 'x-license-admin-key',
    description:
      'Admin secret (or pass x-studio-license-key with is_admin=true)',
    required: false,
  })
  @ApiHeader({
    name: 'x-studio-license-key',
    description: 'Active Admin License key',
    required: false,
  })
  @ApiOperation({
    summary: 'Admin: Dashboard KPI stats and top storage consumers',
  })
  async adminStats() {
    const data = await this.adminService.getStats();
    return {
      message: 'Admin stats fetched successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Post('admin/generate')
  @UseGuards(StudioLicenseAdminGuard)
  @ApiHeader({ name: 'x-license-admin-key', required: false })
  @ApiHeader({ name: 'x-studio-license-key', required: false })
  @ApiOperation({
    summary:
      'Admin: Generate new license key(s) (Solo, TEAM, ENTERPRISE, or Admin)',
  })
  async adminGenerate(@Body() dto: AdminGenerateLicensesDto) {
    const data = await this.licenseService.adminGenerateLicenses(dto);
    return {
      message: `Generated ${data.count} license key(s)`,
      data,
      statusCode: HttpStatus.CREATED,
      date: new Date(),
    };
  }

  @Get('admin/list')
  @UseGuards(StudioLicenseAdminGuard)
  @ApiHeader({ name: 'x-license-admin-key', required: false })
  @ApiHeader({ name: 'x-studio-license-key', required: false })
  @ApiOperation({ summary: 'Admin: List and search studio licenses' })
  async adminList(@Query() query: AdminListLicensesQueryDto) {
    const data = await this.licenseService.adminListLicenses(query);
    return {
      type: 'pagination',
      message: 'Licenses fetched successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Post('admin/reset-hwid')
  @HttpCode(HttpStatus.OK)
  @UseGuards(StudioLicenseAdminGuard)
  @ApiHeader({ name: 'x-license-admin-key', required: false })
  @ApiHeader({ name: 'x-studio-license-key', required: false })
  @ApiOperation({
    summary:
      'Support/Admin: Manually reset or re-bind HWID (works for all plans without consuming user quota)',
  })
  async adminResetHwid(@Body() dto: AdminResetHwidDto, @Req() req: Request) {
    const data = await this.licenseService.adminResetHwid(
      dto,
      this.extractClientIp(req),
    );
    return {
      message: data.message,
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Get('admin/licenses/:licenseKey/logs')
  @UseGuards(StudioLicenseAdminGuard)
  @ApiHeader({ name: 'x-license-admin-key', required: false })
  @ApiHeader({ name: 'x-studio-license-key', required: false })
  @ApiOperation({
    summary: 'Admin: Inspect verify logs and HWID reset history for a key',
  })
  async adminLicenseLogs(@Param('licenseKey') licenseKey: string) {
    const data = await this.licenseService.adminGetLicenseLogs(licenseKey);
    return {
      message: 'License audit logs fetched successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Get('admin/workspaces')
  @UseGuards(StudioLicenseAdminGuard)
  @ApiHeader({ name: 'x-license-admin-key', required: false })
  @ApiHeader({ name: 'x-studio-license-key', required: false })
  @ApiOperation({
    summary: 'Admin: List Cloud Workspaces with seat and storage usage',
  })
  async adminWorkspaces(@Query() query: AdminListWorkspacesQueryDto) {
    const data = await this.adminService.listWorkspaces(query);
    return {
      type: 'pagination',
      message: 'Workspaces fetched successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Get('admin/workspaces/:workspaceId/members')
  @UseGuards(StudioLicenseAdminGuard)
  @ApiHeader({ name: 'x-license-admin-key', required: false })
  @ApiHeader({ name: 'x-studio-license-key', required: false })
  @ApiOperation({
    summary: 'Admin: Paginated list of Team MEMBER license keys in a workspace',
  })
  async adminWorkspaceMembers(
    @Param('workspaceId') workspaceId: string,
    @Query() query: AdminListWorkspaceMembersQueryDto,
  ) {
    const data = await this.adminService.listWorkspaceMembers(
      workspaceId,
      query,
    );
    return {
      type: 'pagination',
      message: 'Workspace members fetched successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Post('admin/workspaces/:workspaceId/members')
  @UseGuards(StudioLicenseAdminGuard)
  @ApiHeader({ name: 'x-license-admin-key', required: false })
  @ApiHeader({ name: 'x-studio-license-key', required: false })
  @ApiOperation({
    summary: 'Admin: Issue a new Team MEMBER license key for a workspace',
  })
  async adminCreateWorkspaceMember(
    @Param('workspaceId') workspaceId: string,
    @Body() dto: TeamCreateMemberDto,
  ) {
    const data = await this.adminService.createWorkspaceMemberKey(
      workspaceId,
      dto,
    );
    return {
      message: 'Created workspace member license key successfully',
      data,
      statusCode: HttpStatus.CREATED,
      date: new Date(),
    };
  }

  @Get('admin/workspaces/:workspaceId/objects')
  @UseGuards(StudioLicenseAdminGuard)
  @ApiHeader({ name: 'x-license-admin-key', required: false })
  @ApiHeader({ name: 'x-studio-license-key', required: false })
  @ApiOperation({
    summary: 'Admin: Browse all Cloud objects inside a workspace',
  })
  async adminWorkspaceObjects(
    @Param('workspaceId') workspaceId: string,
    @Query() query: AdminWorkspaceObjectsQueryDto,
  ) {
    const data = await this.adminService.listWorkspaceObjects(
      workspaceId,
      query.type ?? 'all',
    );
    return {
      message: 'Workspace objects fetched successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Post('admin/workspaces/:workspaceId/recalculate-usage')
  @HttpCode(HttpStatus.OK)
  @UseGuards(StudioLicenseAdminGuard)
  @ApiHeader({ name: 'x-license-admin-key', required: false })
  @ApiHeader({ name: 'x-studio-license-key', required: false })
  @ApiOperation({
    summary: 'Admin: Recalculate exact storage usage for a Cloud Workspace',
  })
  async adminRecalculateWorkspaceUsage(
    @Param('workspaceId') workspaceId: string,
  ) {
    const data = await this.adminService.recalculateWorkspaceUsage(workspaceId);
    return {
      message: 'Workspace storage usage recalculated successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Delete('admin/workspaces/:workspaceId/objects/:type/:objectId')
  @UseGuards(StudioLicenseAdminGuard)
  @ApiHeader({ name: 'x-license-admin-key', required: false })
  @ApiHeader({ name: 'x-studio-license-key', required: false })
  @ApiOperation({
    summary: 'Admin: Delete a Cloud object from Storj S3 and reclaim quota',
  })
  async adminDeleteWorkspaceObject(
    @Param('workspaceId') workspaceId: string,
    @Param('type') type: string,
    @Param('objectId') objectId: string,
  ) {
    const data = await this.adminService.deleteWorkspaceObject(
      workspaceId,
      type,
      objectId,
    );
    return {
      message: 'Workspace object deleted successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Post('admin/storage/cleanup-pending')
  @HttpCode(HttpStatus.OK)
  @UseGuards(StudioLicenseAdminGuard)
  @ApiHeader({ name: 'x-license-admin-key', required: false })
  @ApiHeader({ name: 'x-studio-license-key', required: false })
  @ApiOperation({
    summary:
      'Admin: Clean up stale PENDING uploads (>2h old) from PostgreSQL and Storj S3',
  })
  async adminCleanupPending() {
    const data = await this.adminService.cleanupPendingUploads();
    return {
      message: 'Stale pending uploads cleaned up successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  // Keep parameterized routes after all static /admin/* routes to prevent path shadowing.
  @Patch('admin/:licenseKey')
  @UseGuards(StudioLicenseAdminGuard)
  @ApiHeader({ name: 'x-license-admin-key', required: false })
  @ApiHeader({ name: 'x-studio-license-key', required: false })
  @ApiOperation({
    summary:
      'Admin: Update license status, plan, admin flag, seats, cloud quota, expiry, or dynamic threads_config',
  })
  async adminUpdate(
    @Param('licenseKey') licenseKey: string,
    @Body() dto: AdminUpdateLicenseDto,
    @Req() req: StudioAdminRequest,
  ) {
    const data = await this.licenseService.adminUpdateLicense(
      licenseKey,
      dto,
      req.studioAdminActor,
    );
    return {
      message: 'License updated successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Delete('admin/:licenseKey')
  @UseGuards(StudioLicenseAdminGuard)
  @ApiHeader({ name: 'x-license-admin-key', required: false })
  @ApiHeader({ name: 'x-studio-license-key', required: false })
  @ApiOperation({
    summary:
      'Admin: Permanently delete a license key (cleans up owned Workspace S3 objects and child member keys)',
  })
  async adminDelete(
    @Param('licenseKey') licenseKey: string,
    @Req() req: StudioAdminRequest,
  ) {
    const data = await this.adminService.deleteLicense(
      licenseKey,
      req.studioAdminActor,
    );
    return {
      message: 'License deleted successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }
}
