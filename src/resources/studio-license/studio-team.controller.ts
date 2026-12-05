import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  TeamCreateMemberDto,
  TeamRenameWorkspaceDto,
  TeamResetMemberHwidDto,
} from 'src/resources/studio-license/dto/studio-team.dto';
import {
  StudioAuthenticatedRequest,
  StudioLicenseAuthGuard,
} from 'src/resources/studio-license/guards/studio-license-auth.guard';
import { StudioTeamService } from 'src/resources/studio-license/studio-team.service';

@ApiTags('Threads Studio Team')
@ApiHeader({
  name: 'x-studio-license-key',
  description: 'Active Threads Studio License Key',
  required: true,
})
@ApiHeader({
  name: 'x-studio-hwid',
  description: 'Machine HWID (optional for Admin licenses)',
  required: false,
})
@Controller('studio-license/team')
@UseGuards(StudioLicenseAuthGuard)
export class StudioTeamController {
  constructor(private readonly teamService: StudioTeamService) {}

  private extractClientIp(req: StudioAuthenticatedRequest): string | null {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.trim()) {
      return forwarded.split(',')[0].trim();
    }
    return req.ip || req.socket?.remoteAddress || null;
  }

  @Get('info')
  @ApiOperation({
    summary: 'Get Team / Workspace seat summary and member list',
  })
  async getTeamInfo(@Req() req: StudioAuthenticatedRequest) {
    const data = await this.teamService.getTeamInfo(req.studioContext!);
    return {
      message: 'Team workspace info fetched successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Post('members')
  @ApiOperation({
    summary: 'Team Owner: Create a new member seat license key',
  })
  async createMember(
    @Req() req: StudioAuthenticatedRequest,
    @Body() dto: TeamCreateMemberDto,
  ) {
    const data = await this.teamService.createMemberKey(
      req.studioContext!,
      dto,
    );
    return {
      message: 'Created team member license key successfully',
      data,
      statusCode: HttpStatus.CREATED,
      date: new Date(),
    };
  }

  @Post('members/:memberId/revoke')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Team Owner: Revoke a member license key and immediately free up the seat',
  })
  async revokeMember(
    @Req() req: StudioAuthenticatedRequest,
    @Param('memberId') memberId: string,
  ) {
    const data = await this.teamService.revokeMemberKey(
      req.studioContext!,
      memberId,
    );
    return {
      message: 'Revoked team member license key successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Post('members/:memberId/reset-hwid')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Team Owner: Unbind a member license HWID so they can switch PCs',
  })
  async resetMemberHwid(
    @Req() req: StudioAuthenticatedRequest,
    @Param('memberId') memberId: string,
    @Body() dto: TeamResetMemberHwidDto,
  ) {
    const data = await this.teamService.resetMemberHwid(
      req.studioContext!,
      memberId,
      dto,
      this.extractClientIp(req),
    );
    return {
      message: 'Reset team member HWID successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Patch('workspace')
  @ApiOperation({ summary: 'Workspace Owner: Rename Cloud Workspace' })
  async renameWorkspace(
    @Req() req: StudioAuthenticatedRequest,
    @Body() dto: TeamRenameWorkspaceDto,
  ) {
    const data = await this.teamService.renameWorkspace(
      req.studioContext!,
      dto,
    );
    return {
      message: 'Workspace renamed successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }
}
