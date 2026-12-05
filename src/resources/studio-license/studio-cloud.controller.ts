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
  StudioAuthenticatedRequest,
  StudioLicenseAuthGuard,
} from 'src/resources/studio-license/guards/studio-license-auth.guard';
import { StudioCloudService } from 'src/resources/studio-license/studio-cloud.service';

@ApiTags('Threads Studio Cloud Storage & Preview')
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
@Controller('studio-license/cloud')
@UseGuards(StudioLicenseAuthGuard)
export class StudioCloudController {
  constructor(private readonly cloudService: StudioCloudService) {}

  @Get('quota')
  @ApiOperation({ summary: 'Get Cloud Workspace storage quota and breakdown' })
  async getQuota(@Req() req: StudioAuthenticatedRequest) {
    const data = await this.cloudService.getQuota(req.studioContext!);
    return {
      message: 'Cloud quota fetched successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  // ---- Presets ----

  @Get('presets')
  @ApiOperation({ summary: 'List all Cloud Presets in workspace' })
  async listPresets(@Req() req: StudioAuthenticatedRequest) {
    const data = await this.cloudService.listPresets(req.studioContext!);
    return {
      message: 'Cloud presets fetched successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Post('presets/upsert')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Create or update a Preset in Cloud Workspace' })
  async upsertPreset(
    @Req() req: StudioAuthenticatedRequest,
    @Body() dto: UpsertCloudPresetDto,
  ) {
    const data = await this.cloudService.upsertPreset(req.studioContext!, dto);
    return {
      message: 'Cloud preset synced successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Delete('presets/:id')
  @ApiOperation({ summary: 'Delete a Cloud Preset' })
  async deletePreset(
    @Req() req: StudioAuthenticatedRequest,
    @Param('id') id: string,
  ) {
    const data = await this.cloudService.deletePreset(req.studioContext!, id);
    return {
      message: 'Cloud preset deleted successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  // ---- Projects (.tsproj) ----

  @Get('projects')
  @ApiOperation({ summary: 'List all Cloud Projects (.tsproj) in workspace' })
  async listProjects(@Req() req: StudioAuthenticatedRequest) {
    const data = await this.cloudService.listProjects(req.studioContext!);
    return {
      message: 'Cloud projects fetched successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Post('projects/init-upload')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Initialize presigned upload for a .tsproj archive',
  })
  async initProjectUpload(
    @Req() req: StudioAuthenticatedRequest,
    @Body() dto: InitCloudProjectUploadDto,
  ) {
    const data = await this.cloudService.initProjectUpload(
      req.studioContext!,
      dto,
    );
    return {
      message: 'Project upload initialized',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Post('projects/:id/commit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify and commit a .tsproj upload on Storj S3' })
  async commitProjectUpload(
    @Req() req: StudioAuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: CommitCloudProjectUploadDto,
  ) {
    const data = await this.cloudService.commitProjectUpload(
      req.studioContext!,
      id,
      dto,
    );
    return {
      message: 'Project committed successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Get('projects/:id/download-url')
  @ApiOperation({
    summary: 'Generate presigned GET URL to pull a Cloud Project',
  })
  async getProjectDownloadUrl(
    @Req() req: StudioAuthenticatedRequest,
    @Param('id') id: string,
  ) {
    const data = await this.cloudService.getProjectDownloadUrl(
      req.studioContext!,
      id,
    );
    return {
      message: 'Project download URL generated',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Delete('projects/:id')
  @ApiOperation({ summary: 'Delete a Cloud Project from Storj S3 and DB' })
  async deleteProject(
    @Req() req: StudioAuthenticatedRequest,
    @Param('id') id: string,
  ) {
    const data = await this.cloudService.deleteProject(req.studioContext!, id);
    return {
      message: 'Cloud project deleted successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  // ---- Media Assets (Backgrounds, Memes, BGM) ----

  @Get('media')
  @ApiOperation({ summary: 'List Cloud Media Assets in workspace' })
  async listMedia(
    @Req() req: StudioAuthenticatedRequest,
    @Query() query: ListCloudMediaQueryDto,
  ) {
    const data = await this.cloudService.listMedia(req.studioContext!, query);
    return {
      message: 'Cloud media fetched successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Post('media/init-upload')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Initialize presigned upload for background video, meme, or BGM audio (with SHA-256 deduplication)',
  })
  async initMediaUpload(
    @Req() req: StudioAuthenticatedRequest,
    @Body() dto: InitCloudMediaUploadDto,
  ) {
    const data = await this.cloudService.initMediaUpload(
      req.studioContext!,
      dto,
    );
    return {
      message: 'Media upload initialized',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Post('media/:id/commit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Verify and commit uploaded media asset on Storj S3',
  })
  async commitMediaUpload(
    @Req() req: StudioAuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: CommitCloudMediaUploadDto,
  ) {
    const data = await this.cloudService.commitMediaUpload(
      req.studioContext!,
      id,
      dto,
    );
    return {
      message: 'Media asset committed successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Get('media/:id/download-url')
  @ApiOperation({ summary: 'Generate presigned GET URL to pull a media asset' })
  async getMediaDownloadUrl(
    @Req() req: StudioAuthenticatedRequest,
    @Param('id') id: string,
  ) {
    const data = await this.cloudService.getMediaDownloadUrl(
      req.studioContext!,
      id,
    );
    return {
      message: 'Media download URL generated',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Patch('media/:id')
  @ApiOperation({ summary: 'Update media asset title or folder tag' })
  async patchMedia(
    @Req() req: StudioAuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: PatchCloudMediaDto,
  ) {
    const data = await this.cloudService.patchMedia(
      req.studioContext!,
      id,
      dto,
    );
    return {
      message: 'Media asset updated successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Delete('media/:id')
  @ApiOperation({ summary: 'Delete a Cloud Media asset and reclaim quota' })
  async deleteMedia(
    @Req() req: StudioAuthenticatedRequest,
    @Param('id') id: string,
  ) {
    const data = await this.cloudService.deleteMedia(req.studioContext!, id);
    return {
      message: 'Media asset deleted successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  // ---- Cloud Preview Videos (720p · 30fps) ----

  @Get('previews')
  @ApiOperation({ summary: 'List Cloud Preview 720p 30fps upload history' })
  async listPreviews(@Req() req: StudioAuthenticatedRequest) {
    const data = await this.cloudService.listPreviews(req.studioContext!);
    return {
      message: 'Cloud previews fetched successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Post('previews/init-upload')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Initialize presigned upload for a 720p 30fps Cloud Preview video',
  })
  async initPreviewUpload(
    @Req() req: StudioAuthenticatedRequest,
    @Body() dto: InitCloudPreviewUploadDto,
  ) {
    const data = await this.cloudService.initPreviewUpload(
      req.studioContext!,
      dto,
    );
    return {
      message: 'Preview upload initialized',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Post('previews/:id/commit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Commit uploaded 720p Preview video and activate share link',
  })
  async commitPreviewUpload(
    @Req() req: StudioAuthenticatedRequest,
    @Param('id') id: string,
  ) {
    const data = await this.cloudService.commitPreviewUpload(
      req.studioContext!,
      id,
    );
    return {
      message: 'Preview video committed successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Patch('previews/:id')
  @ApiOperation({ summary: 'Rename preview or toggle public link visibility' })
  async patchPreview(
    @Req() req: StudioAuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: PatchCloudPreviewDto,
  ) {
    const data = await this.cloudService.patchPreview(
      req.studioContext!,
      id,
      dto,
    );
    return {
      message: 'Preview video updated successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Delete('previews/:id')
  @ApiOperation({
    summary: 'Delete a Cloud Preview video and revoke share link',
  })
  async deletePreview(
    @Req() req: StudioAuthenticatedRequest,
    @Param('id') id: string,
  ) {
    const data = await this.cloudService.deletePreview(req.studioContext!, id);
    return {
      message: 'Preview video deleted successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }
}
