import {
  Body,
  Controller,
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
  AdminResetHwidDto,
  AdminUpdateLicenseDto,
  ResetStudioLicenseHwidDto,
  VerifyStudioLicenseDto,
} from 'src/resources/studio-license/dto/studio-license.dto';
import { StudioLicenseAdminGuard } from 'src/resources/studio-license/guards/studio-license-admin.guard';
import { StudioLicenseService } from 'src/resources/studio-license/studio-license.service';

@ApiTags('Threads Studio License')
@Controller('studio-license')
export class StudioLicenseController {
  constructor(private readonly licenseService: StudioLicenseService) {}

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
    summary: 'Verify Threads Studio license key and bind HWID on first activation',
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
      'Self-service HWID reset (LIFETIME: 1x/2 months, SIX_MONTH: 2x/6 months, MONTHLY: blocked)',
  })
  async resetHwid(
    @Body() dto: ResetStudioLicenseHwidDto,
    @Req() req: Request,
  ) {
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

  @Post('admin/generate')
  @UseGuards(StudioLicenseAdminGuard)
  @ApiHeader({
    name: 'x-license-admin-key',
    description: 'Admin secret configured via LICENSE_ADMIN_SECRET',
    required: true,
  })
  @ApiOperation({ summary: 'Admin: Generate new license key(s)' })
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
  @ApiHeader({
    name: 'x-license-admin-key',
    description: 'Admin secret configured via LICENSE_ADMIN_SECRET',
    required: true,
  })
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
  @ApiHeader({
    name: 'x-license-admin-key',
    description: 'Admin secret configured via LICENSE_ADMIN_SECRET',
    required: true,
  })
  @ApiOperation({
    summary:
      'Support/Admin: Manually reset or re-bind HWID (works for MONTHLY too without consuming user quota)',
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

  @Patch('admin/:licenseKey')
  @UseGuards(StudioLicenseAdminGuard)
  @ApiHeader({
    name: 'x-license-admin-key',
    description: 'Admin secret configured via LICENSE_ADMIN_SECRET',
    required: true,
  })
  @ApiOperation({
    summary: 'Admin: Update license status (ACTIVE/SUSPENDED/REVOKED), plan, or expiry',
  })
  async adminUpdate(
    @Param('licenseKey') licenseKey: string,
    @Body() dto: AdminUpdateLicenseDto,
  ) {
    const data = await this.licenseService.adminUpdateLicense(licenseKey, dto);
    return {
      message: 'License updated successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }
}
