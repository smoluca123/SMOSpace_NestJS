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
  UseGuards,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AdminCompleteStoreAssetUploadDto,
  AdminInitStoreAssetUploadDto,
  AdminPatchStoreAssetDto,
  ListStoreAssetsQueryDto,
} from 'src/resources/studio-license/dto/studio-store.dto';
import { StudioLicenseAdminGuard } from 'src/resources/studio-license/guards/studio-license-admin.guard';
import { StudioLicenseAuthGuard } from 'src/resources/studio-license/guards/studio-license-auth.guard';
import { StudioStoreService } from 'src/resources/studio-license/studio-store.service';

@ApiTags('Threads Studio On-Demand S3 Assets Store')
@Controller('studio-license')
export class StudioStoreController {
  constructor(private readonly storeService: StudioStoreService) {}

  // ==================== LICENSED USER STORE ENDPOINTS ====================

  @Get('store/assets')
  @UseGuards(StudioLicenseAuthGuard)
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
  @ApiOperation({
    summary:
      'List available READY Studio Assets (Video Overlays, 3D LUTs, SFX, Fonts) on Storj S3',
  })
  async listStoreAssets(@Query() query: ListStoreAssetsQueryDto) {
    const data = await this.storeService.listAssets(query);
    return {
      message: 'Studio store assets fetched successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Get('store/assets/:id/download-url')
  @UseGuards(StudioLicenseAuthGuard)
  @ApiHeader({ name: 'x-studio-license-key', required: true })
  @ApiHeader({ name: 'x-studio-hwid', required: false })
  @ApiOperation({
    summary:
      'Generate a 1-hour presigned GET URL to download a Studio Asset on demand',
  })
  async getStoreAssetDownloadUrl(@Param('id') id: string) {
    const data = await this.storeService.getDownloadUrl(id);
    return {
      message: 'Studio store asset download URL generated',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  // ==================== ADMIN STORE MANAGEMENT ENDPOINTS ====================

  @Get('admin/store/assets')
  @UseGuards(StudioLicenseAdminGuard)
  @ApiHeader({ name: 'x-license-admin-key', required: false })
  @ApiHeader({ name: 'x-studio-license-key', required: false })
  @ApiOperation({
    summary: 'Admin: List all Studio Store assets (including PENDING uploads)',
  })
  async adminListStoreAssets(@Query() query: ListStoreAssetsQueryDto) {
    const data = await this.storeService.listAssets(query, {
      includePending: true,
    });
    return {
      message: 'Admin store assets fetched successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Post('admin/store/assets/init-upload')
  @HttpCode(HttpStatus.OK)
  @UseGuards(StudioLicenseAdminGuard)
  @ApiHeader({ name: 'x-license-admin-key', required: false })
  @ApiHeader({ name: 'x-studio-license-key', required: false })
  @ApiOperation({
    summary:
      'Admin: Initialize direct-to-Storj presigned PUT upload for a new Store Asset (+ optional preview JPEG)',
  })
  async adminInitStoreAssetUpload(@Body() dto: AdminInitStoreAssetUploadDto) {
    const data = await this.storeService.adminInitUpload(dto);
    return {
      message: 'Store asset upload initialized',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Post('admin/store/assets/:id/complete')
  @HttpCode(HttpStatus.OK)
  @UseGuards(StudioLicenseAdminGuard)
  @ApiHeader({ name: 'x-license-admin-key', required: false })
  @ApiHeader({ name: 'x-studio-license-key', required: false })
  @ApiOperation({
    summary:
      'Admin: Verify uploaded object on Storj S3 via HeadObject and publish asset as READY',
  })
  async adminCompleteStoreAssetUpload(
    @Param('id') id: string,
    @Body() dto: AdminCompleteStoreAssetUploadDto,
  ) {
    const data = await this.storeService.adminCompleteUpload(id, dto);
    return {
      message: 'Store asset published successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Patch('admin/store/assets/:id')
  @UseGuards(StudioLicenseAdminGuard)
  @ApiHeader({ name: 'x-license-admin-key', required: false })
  @ApiHeader({ name: 'x-studio-license-key', required: false })
  @ApiOperation({
    summary:
      'Admin: Update metadata or featured status of a Studio Store asset',
  })
  async adminPatchStoreAsset(
    @Param('id') id: string,
    @Body() dto: AdminPatchStoreAssetDto,
  ) {
    const data = await this.storeService.adminPatchAsset(id, dto);
    return {
      message: 'Store asset updated successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Delete('admin/store/assets/:id')
  @UseGuards(StudioLicenseAdminGuard)
  @ApiHeader({ name: 'x-license-admin-key', required: false })
  @ApiHeader({ name: 'x-studio-license-key', required: false })
  @ApiOperation({
    summary:
      'Admin: Permanently remove a Studio Store asset from DB and Storj S3',
  })
  async adminDeleteStoreAsset(@Param('id') id: string) {
    const data = await this.storeService.adminDeleteAsset(id);
    return {
      message: 'Store asset deleted successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }
}
