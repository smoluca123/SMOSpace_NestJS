import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  StudioCloudFolderScope,
  StudioCloudMediaCategory,
} from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class MultipartPartDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  part_number: number;

  @IsString()
  @IsNotEmpty()
  etag: string;
}

export const CLOUD_SORT_VALUES = [
  'newest',
  'oldest',
  'name_asc',
  'name_desc',
  'size_desc',
  'size_asc',
  'views_desc',
] as const;

export type CloudSortBy = (typeof CLOUD_SORT_VALUES)[number];

// ---- Folders & Batch Move & Multipart Abort ----

export class ListCloudFoldersQueryDto {
  @ApiPropertyOptional({ enum: StudioCloudFolderScope })
  @IsOptional()
  @IsEnum(StudioCloudFolderScope)
  scope?: StudioCloudFolderScope;
}

export class CreateCloudFolderDto {
  @ApiProperty({ enum: StudioCloudFolderScope })
  @IsEnum(StudioCloudFolderScope)
  scope: StudioCloudFolderScope;

  @ApiProperty({ example: 'Minecraft Parkour' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  parent_id?: string | null;
}

export class PatchCloudFolderDto {
  @ApiPropertyOptional({ example: 'Minecraft Parkour 4K' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Target parent folder ID, or null to move to root',
  })
  @IsOptional()
  @IsString()
  parent_id?: string | null;
}

export class MoveCloudItemsDto {
  @ApiProperty({ enum: ['preset', 'project', 'media', 'preview', 'output'] })
  @IsIn(['preset', 'project', 'media', 'preview', 'output'])
  item_type: 'preset' | 'project' | 'media' | 'preview' | 'output';

  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsString({ each: true })
  item_ids: string[];

  @ApiPropertyOptional({
    nullable: true,
    description: 'Destination folder ID, or null to move to root',
  })
  @IsOptional()
  @IsString()
  target_folder_id?: string | null;
}

export class AbortMultipartUploadDto {
  @ApiProperty({ enum: ['project', 'media', 'preview', 'output'] })
  @IsIn(['project', 'media', 'preview', 'output'])
  item_type: 'project' | 'media' | 'preview' | 'output';

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  object_id: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  storage_key: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  upload_id?: string | null;
}

// ---- Cloud Presets ----

export class ListCloudPresetsQueryDto {
  @ApiPropertyOptional({
    description: 'Folder UUID, "root" for unfiled items, or omit for all',
  })
  @IsOptional()
  @IsString()
  folder_id?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(160)
  q?: string;

  @ApiPropertyOptional({
    description: 'Filter by uploader license ID, or "me" for current license',
  })
  @IsOptional()
  @IsString()
  created_by_license_id?: string;

  @ApiPropertyOptional({ enum: CLOUD_SORT_VALUES })
  @IsOptional()
  @IsIn(CLOUD_SORT_VALUES)
  sort_by?: CloudSortBy;
}

export class UpsertCloudPresetDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  cloud_id?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  folder_id?: string | null;

  @ApiProperty({ example: 'TikTok Viral 9:16' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  name: string;

  @ApiProperty({ type: Object })
  @IsObject()
  config: Record<string, unknown>;

  @ApiPropertyOptional({ type: Object })
  @IsOptional()
  @IsObject()
  cloud_refs?: Record<string, unknown> | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(128)
  checksum_sha256?: string;
}

export class PatchCloudPresetDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  name?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  folder_id?: string | null;
}

// ---- Cloud Projects (.tsproj) ----

export class ListCloudProjectsQueryDto {
  @ApiPropertyOptional({
    description: 'Folder UUID, "root" for unfiled items, or omit for all',
  })
  @IsOptional()
  @IsString()
  folder_id?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(160)
  q?: string;

  @ApiPropertyOptional({
    description: 'Filter by uploader license ID, or "me" for current license',
  })
  @IsOptional()
  @IsString()
  created_by_license_id?: string;

  @ApiPropertyOptional({ enum: CLOUD_SORT_VALUES })
  @IsOptional()
  @IsIn(CLOUD_SORT_VALUES)
  sort_by?: CloudSortBy;
}

export class InitCloudProjectUploadDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  cloud_id?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  folder_id?: string | null;

  @ApiProperty({ example: 'Drama Threads #42' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  name: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  source_url?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  post_code?: string | null;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  box_count?: number;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  bundle_external_media?: boolean;

  @ApiProperty({ minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  size_bytes: number;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  checksum_sha256: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  schema_version?: number;
}

export class CommitCloudProjectUploadDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  storage_key: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  version?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(160)
  name?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  folder_id?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  source_url?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  post_code?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  box_count?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  bundle_external_media?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(128)
  checksum_sha256?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  upload_id?: string | null;

  @ApiPropertyOptional({ type: [MultipartPartDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MultipartPartDto)
  parts?: MultipartPartDto[] | null;
}

export class PatchCloudProjectDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  name?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  folder_id?: string | null;
}

// ---- Cloud Media Assets ----

export class ListCloudMediaQueryDto {
  @ApiPropertyOptional({ enum: StudioCloudMediaCategory })
  @IsOptional()
  @IsEnum(StudioCloudMediaCategory)
  category?: StudioCloudMediaCategory;

  @ApiPropertyOptional({
    description: 'Folder UUID, "root" for unfiled items, or omit for all',
  })
  @IsOptional()
  @IsString()
  folder_id?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(160)
  q?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  folder_tag?: string;

  @ApiPropertyOptional({
    description: 'Filter by uploader license ID, or "me" for current license',
  })
  @IsOptional()
  @IsString()
  created_by_license_id?: string;

  @ApiPropertyOptional({ enum: ['all', 'video', 'gif', 'image', 'audio'] })
  @IsOptional()
  @IsIn(['all', 'video', 'gif', 'image', 'audio'])
  file_type?: 'all' | 'video' | 'gif' | 'image' | 'audio';

  @ApiPropertyOptional({ enum: CLOUD_SORT_VALUES })
  @IsOptional()
  @IsIn(CLOUD_SORT_VALUES)
  sort_by?: CloudSortBy;
}

export class InitCloudMediaUploadDto {
  @ApiProperty({ enum: StudioCloudMediaCategory })
  @IsEnum(StudioCloudMediaCategory)
  category: StudioCloudMediaCategory;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  folder_id?: string | null;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  title: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  file_name: string;

  @ApiPropertyOptional({ default: '' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  folder_tag?: string;

  @ApiProperty({ example: 'video/mp4' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  mime_type: string;

  @ApiProperty({ minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  size_bytes: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  duration_sec?: number | null;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  width?: number | null;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  height?: number | null;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  has_audio?: boolean;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  checksum_sha256: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  has_thumbnail?: boolean;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  thumbnail_size_bytes?: number;
}

export class CommitCloudMediaUploadDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  upload_id?: string | null;

  @ApiPropertyOptional({ type: [MultipartPartDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MultipartPartDto)
  parts?: MultipartPartDto[] | null;
}

export class PatchCloudMediaDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  file_name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  folder_tag?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  folder_id?: string | null;
}

// ---- Cloud Preview Videos (720p · 30fps) ----

export class ListCloudPreviewsQueryDto {
  @ApiPropertyOptional({
    description: 'Folder UUID, "root" for unfiled items, or omit for all',
  })
  @IsOptional()
  @IsString()
  folder_id?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(160)
  q?: string;

  @ApiPropertyOptional({
    description: 'Filter by uploader license ID, or "me" for current license',
  })
  @IsOptional()
  @IsString()
  created_by_license_id?: string;

  @ApiPropertyOptional({ description: '"true" or "false"' })
  @IsOptional()
  @IsIn(['true', 'false'])
  is_public?: 'true' | 'false';

  @ApiPropertyOptional({ enum: CLOUD_SORT_VALUES })
  @IsOptional()
  @IsIn(CLOUD_SORT_VALUES)
  sort_by?: CloudSortBy;
}

export class InitCloudPreviewUploadDto {
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  folder_id?: string | null;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(180)
  title: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  post_code?: string | null;

  @ApiPropertyOptional({ default: '9:16' })
  @IsOptional()
  @IsString()
  @MaxLength(16)
  aspect_ratio?: string;

  @ApiPropertyOptional({ default: '720x1280' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  resolution?: string;

  @ApiPropertyOptional({ default: 30 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(120)
  fps?: number;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  duration_sec?: number;

  @ApiProperty({ minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  size_bytes: number;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  has_thumbnail?: boolean;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  thumbnail_size_bytes?: number;
}

export class CommitCloudPreviewUploadDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  upload_id?: string | null;

  @ApiPropertyOptional({ type: [MultipartPartDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MultipartPartDto)
  parts?: MultipartPartDto[] | null;
}

export class PatchCloudPreviewDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(180)
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  is_public?: boolean;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  folder_id?: string | null;
}

// ---- Cloud Finished Outputs (Full-Resolution Rendered MP4) ----

export class ListCloudOutputsQueryDto {
  @ApiPropertyOptional({
    description: 'Folder UUID, "root" for unfiled items, or omit for all',
  })
  @IsOptional()
  @IsString()
  folder_id?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(160)
  q?: string;

  @ApiPropertyOptional({
    description: 'Filter by uploader license ID, or "me" for current license',
  })
  @IsOptional()
  @IsString()
  created_by_license_id?: string;

  @ApiPropertyOptional({ enum: CLOUD_SORT_VALUES })
  @IsOptional()
  @IsIn(CLOUD_SORT_VALUES)
  sort_by?: CloudSortBy;
}

export class InitCloudOutputUploadDto {
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  folder_id?: string | null;

  @ApiProperty({ example: 'Drama Threads #42' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(180)
  title: string;

  @ApiProperty({ example: 'threads_Dgkp0oOjbRt_1080p.mp4' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  file_name: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  source_url?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  post_code?: string | null;

  @ApiPropertyOptional({ default: '9:16' })
  @IsOptional()
  @IsString()
  @MaxLength(16)
  aspect_ratio?: string;

  @ApiPropertyOptional({ default: '1080x1920' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  resolution?: string;

  @ApiPropertyOptional({ default: 30 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(120)
  fps?: number;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  duration_sec?: number;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  box_count?: number;

  @ApiProperty({ minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  size_bytes: number;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  checksum_sha256: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  has_thumbnail?: boolean;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  thumbnail_size_bytes?: number;
}

export class CommitCloudOutputUploadDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  upload_id?: string | null;

  @ApiPropertyOptional({ type: [MultipartPartDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MultipartPartDto)
  parts?: MultipartPartDto[] | null;
}

export class PatchCloudOutputDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(180)
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  file_name?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  folder_id?: string | null;
}
