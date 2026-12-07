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
  AbortMultipartUploadDto,
  CommitCloudMediaUploadDto,
  CommitCloudOutputUploadDto,
  CommitCloudPreviewUploadDto,
  CommitCloudProjectUploadDto,
  CreateCloudFolderDto,
  InitCloudMediaUploadDto,
  InitCloudOutputUploadDto,
  InitCloudPreviewUploadDto,
  InitCloudProjectUploadDto,
  ListCloudFoldersQueryDto,
  ListCloudMediaQueryDto,
  ListCloudOutputsQueryDto,
  ListCloudPresetsQueryDto,
  ListCloudPreviewsQueryDto,
  ListCloudProjectsQueryDto,
  MoveCloudItemsDto,
  PatchCloudFolderDto,
  PatchCloudMediaDto,
  PatchCloudOutputDto,
  PatchCloudPresetDto,
  PatchCloudPreviewDto,
  PatchCloudProjectDto,
  UpsertCloudPresetDto,
} from 'src/resources/studio-license/dto/studio-cloud.dto';
import {
  StudioAuthenticatedRequest,
  StudioLicenseAuthGuard,
} from 'src/resources/studio-license/guards/studio-license-auth.guard';
import { StudioCloudFolderService } from 'src/resources/studio-license/studio-cloud-folder.service';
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
  constructor(
    private readonly cloudService: StudioCloudService,
    private readonly folderService: StudioCloudFolderService,
  ) {}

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

  // ---- Workspace Uploaders Directory (Filter by License) ----

  @Get('uploaders')
  @ApiOperation({
    summary:
      'List all licenses contributing to this Cloud Workspace for uploader filtering',
  })
  async listUploaders(@Req() req: StudioAuthenticatedRequest) {
    const data = await this.folderService.listUploaders(req.studioContext!);
    return {
      message: 'Cloud workspace uploaders fetched successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  // ---- Hierarchical Cloud Folders & Batch Move ----

  @Get('folders')
  @ApiOperation({ summary: 'List Cloud folders in workspace (by scope)' })
  async listFolders(
    @Req() req: StudioAuthenticatedRequest,
    @Query() query: ListCloudFoldersQueryDto,
  ) {
    const data = await this.folderService.listFolders(
      req.studioContext!,
      query.scope,
    );
    return {
      message: 'Cloud folders fetched successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Post('folders')
  @ApiOperation({ summary: 'Create a new Cloud folder' })
  async createFolder(
    @Req() req: StudioAuthenticatedRequest,
    @Body() dto: CreateCloudFolderDto,
  ) {
    const data = await this.folderService.createFolder(req.studioContext!, dto);
    return {
      message: 'Cloud folder created successfully',
      data,
      statusCode: HttpStatus.CREATED,
      date: new Date(),
    };
  }

  @Patch('folders/:id')
  @ApiOperation({ summary: 'Rename or move a Cloud folder' })
  async patchFolder(
    @Req() req: StudioAuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: PatchCloudFolderDto,
  ) {
    const data = await this.folderService.patchFolder(
      req.studioContext!,
      id,
      dto,
    );
    return {
      message: 'Cloud folder updated successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Delete('folders/:id')
  @ApiOperation({
    summary:
      'Delete a Cloud folder (safely moves contained items to parent/root)',
  })
  async deleteFolder(
    @Req() req: StudioAuthenticatedRequest,
    @Param('id') id: string,
  ) {
    const data = await this.folderService.deleteFolder(req.studioContext!, id);
    return {
      message: 'Cloud folder deleted successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Post('items/move')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Batch move presets, projects, media, or previews into a folder',
  })
  async moveItems(
    @Req() req: StudioAuthenticatedRequest,
    @Body() dto: MoveCloudItemsDto,
  ) {
    const data = await this.folderService.moveItems(req.studioContext!, dto);
    return {
      message: 'Cloud items moved successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Post('uploads/abort-multipart')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Abort an incomplete Storj S3 multipart upload and clean up PENDING DB row',
  })
  async abortMultipart(
    @Req() req: StudioAuthenticatedRequest,
    @Body() dto: AbortMultipartUploadDto,
  ) {
    const data = await this.cloudService.abortMultipartUpload(
      req.studioContext!,
      dto,
    );
    return {
      message: 'Multipart upload aborted',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  // ---- Presets ----

  @Get('presets')
  @ApiOperation({
    summary:
      'List Cloud Presets with folder, search, uploader and sort filters',
  })
  async listPresets(
    @Req() req: StudioAuthenticatedRequest,
    @Query() query: ListCloudPresetsQueryDto,
  ) {
    const data = await this.cloudService.listPresets(req.studioContext!, query);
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

  @Patch('presets/:id')
  @ApiOperation({ summary: 'Rename or move a Cloud Preset' })
  async patchPreset(
    @Req() req: StudioAuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: PatchCloudPresetDto,
  ) {
    const data = await this.cloudService.patchPreset(
      req.studioContext!,
      id,
      dto,
    );
    return {
      message: 'Cloud preset updated successfully',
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
  @ApiOperation({
    summary:
      'List Cloud Projects (.tsproj) with folder, search, uploader and sort filters',
  })
  async listProjects(
    @Req() req: StudioAuthenticatedRequest,
    @Query() query: ListCloudProjectsQueryDto,
  ) {
    const data = await this.cloudService.listProjects(
      req.studioContext!,
      query,
    );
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
    summary:
      'Initialize direct-to-Storj presigned single or multipart upload for a .tsproj archive',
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

  @Patch('projects/:id')
  @ApiOperation({ summary: 'Rename or move a Cloud Project' })
  async patchProject(
    @Req() req: StudioAuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: PatchCloudProjectDto,
  ) {
    const data = await this.cloudService.patchProject(
      req.studioContext!,
      id,
      dto,
    );
    return {
      message: 'Cloud project updated successfully',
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
  @ApiOperation({
    summary:
      'List Cloud Media Assets with folder, search, uploader, file type and sort filters',
  })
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
      'Initialize direct-to-Storj presigned single or multipart upload for media (with SHA-256 deduplication)',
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
  @ApiOperation({
    summary: 'Rename media title/filename, update folder tag, or move folder',
  })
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
  @ApiOperation({
    summary:
      'List Cloud Preview 720p 30fps history with folder, search, uploader, visibility and sort filters',
  })
  async listPreviews(
    @Req() req: StudioAuthenticatedRequest,
    @Query() query: ListCloudPreviewsQueryDto,
  ) {
    const data = await this.cloudService.listPreviews(
      req.studioContext!,
      query,
    );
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
    summary:
      'Initialize direct-to-Storj presigned single or multipart upload for a 720p 30fps Cloud Preview video',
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
    @Body() dto: CommitCloudPreviewUploadDto,
  ) {
    const data = await this.cloudService.commitPreviewUpload(
      req.studioContext!,
      id,
      dto,
    );
    return {
      message: 'Preview video committed successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Patch('previews/:id')
  @ApiOperation({
    summary: 'Rename preview, move folder, or toggle public link visibility',
  })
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

  // ---- Cloud Finished Outputs (Mandatory Team Sync · Team Owner-Only Delete) ----

  @Get('outputs')
  @ApiOperation({
    summary:
      'List Cloud Finished Output videos with folder, search, uploader and sort filters',
  })
  async listOutputs(
    @Req() req: StudioAuthenticatedRequest,
    @Query() query: ListCloudOutputsQueryDto,
  ) {
    const data = await this.cloudService.listOutputs(req.studioContext!, query);
    return {
      message: 'Cloud outputs fetched successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Post('outputs/init-upload')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Initialize direct-to-Storj presigned single or multipart upload for a finished output MP4 (with SHA-256 deduplication)',
  })
  async initOutputUpload(
    @Req() req: StudioAuthenticatedRequest,
    @Body() dto: InitCloudOutputUploadDto,
  ) {
    const data = await this.cloudService.initOutputUpload(
      req.studioContext!,
      dto,
    );
    return {
      message: 'Output upload initialized',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Post('outputs/:id/commit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Verify and commit an uploaded finished output MP4 on Storj S3',
  })
  async commitOutputUpload(
    @Req() req: StudioAuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: CommitCloudOutputUploadDto,
  ) {
    const data = await this.cloudService.commitOutputUpload(
      req.studioContext!,
      id,
      dto,
    );
    return {
      message: 'Output video committed successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Get('outputs/:id/download-url')
  @ApiOperation({
    summary:
      'Generate presigned download & inline stream URLs for a Cloud finished output video',
  })
  async getOutputDownloadUrl(
    @Req() req: StudioAuthenticatedRequest,
    @Param('id') id: string,
  ) {
    const data = await this.cloudService.getOutputDownloadUrl(
      req.studioContext!,
      id,
    );
    return {
      message: 'Output download URL generated',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Patch('outputs/:id')
  @ApiOperation({ summary: 'Rename or move a Cloud finished output video' })
  async patchOutput(
    @Req() req: StudioAuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: PatchCloudOutputDto,
  ) {
    const data = await this.cloudService.patchOutput(
      req.studioContext!,
      id,
      dto,
    );
    return {
      message: 'Output video updated successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }

  @Delete('outputs/:id')
  @ApiOperation({
    summary:
      'Delete a Cloud finished output video (Team Owner / Admin / Personal Owner only)',
  })
  async deleteOutput(
    @Req() req: StudioAuthenticatedRequest,
    @Param('id') id: string,
  ) {
    const data = await this.cloudService.deleteOutput(req.studioContext!, id);
    return {
      message: 'Output video deleted successfully',
      data,
      statusCode: HttpStatus.OK,
      date: new Date(),
    };
  }
}
