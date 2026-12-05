import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { StudioCloudMediaCategory } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEnum,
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

// ---- Cloud Presets ----

export class UpsertCloudPresetDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  cloud_id?: string | null;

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

// ---- Cloud Projects (.tsproj) ----

export class InitCloudProjectUploadDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  cloud_id?: string | null;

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

// ---- Cloud Media Assets ----

export class ListCloudMediaQueryDto {
  @ApiPropertyOptional({ enum: StudioCloudMediaCategory })
  @IsOptional()
  @IsEnum(StudioCloudMediaCategory)
  category?: StudioCloudMediaCategory;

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
}

export class InitCloudMediaUploadDto {
  @ApiProperty({ enum: StudioCloudMediaCategory })
  @IsEnum(StudioCloudMediaCategory)
  category: StudioCloudMediaCategory;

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
  @MaxLength(120)
  folder_tag?: string;
}

// ---- Cloud Preview Videos (720p · 30fps) ----

export class InitCloudPreviewUploadDto {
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
}
