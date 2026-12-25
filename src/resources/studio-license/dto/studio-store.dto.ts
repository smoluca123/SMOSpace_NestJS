import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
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
} from 'class-validator';

export const STUDIO_STORE_CATEGORIES = [
  'video_overlay',
  'color_lut',
  'sfx',
  'font',
  'camera_fx',
  'transition',
  'kinetic_text',
  'motion',
] as const;

export type StudioStoreCategoryWire = (typeof STUDIO_STORE_CATEGORIES)[number];

export const STUDIO_BLEND_MODES = [
  'normal',
  'screen',
  'add',
  'multiply',
  'overlay',
] as const;

export type StudioBlendModeWire = (typeof STUDIO_BLEND_MODES)[number];

export const MAX_STORE_ASSET_BYTES = 500 * 1024 * 1024; // 500 MB cap per store pack

export class ListStoreAssetsQueryDto {
  @ApiPropertyOptional({ enum: STUDIO_STORE_CATEGORIES })
  @IsOptional()
  @IsIn(STUDIO_STORE_CATEGORIES)
  category?: StudioStoreCategoryWire;

  @ApiPropertyOptional({
    description:
      'Optional case-insensitive search query on title/description/slug',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;
}

export class AdminInitStoreAssetUploadDto {
  @ApiProperty({ example: 'warm-light-leak-01' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(96)
  slug: string;

  @ApiPropertyOptional({ example: 'zoom_punch' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  preset_key?: string | null;

  @ApiProperty({ example: 'Light Leak Nắng Ấm 4K' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  title: string;

  @ApiPropertyOptional({ example: 'Phủ ánh sáng film điện ảnh chế độ Screen' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiProperty({ enum: STUDIO_STORE_CATEGORIES })
  @IsIn(STUDIO_STORE_CATEGORIES)
  category: StudioStoreCategoryWire;

  @ApiPropertyOptional({ example: 'light_leaks' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  sub_category?: string;

  @ApiPropertyOptional({ type: [String], example: ['light leak', 'cinema'] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(16)
  @IsString({ each: true })
  @MaxLength(48, { each: true })
  tags?: string[];

  @ApiPropertyOptional({ example: '#f59e0b' })
  @IsOptional()
  @IsString()
  @MaxLength(24)
  accent_color?: string;

  @ApiProperty({ example: 'warm_light_leak_01.mp4' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  file_name: string;

  @ApiProperty({ example: 'video/mp4' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  mime_type: string;

  @ApiProperty({ example: 4200000 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_STORE_ASSET_BYTES)
  file_size_bytes: number;

  @ApiPropertyOptional({ nullable: true, example: 4.5 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(3600)
  duration_sec?: number | null;

  @ApiProperty({
    description: 'Lowercase hex SHA-256 checksum of the file',
    example: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  checksum_sha256: string;

  @ApiPropertyOptional({ enum: STUDIO_BLEND_MODES, nullable: true })
  @IsOptional()
  @IsIn(STUDIO_BLEND_MODES)
  default_blend_mode?: StudioBlendModeWire | null;

  @ApiPropertyOptional({ nullable: true, example: 4.5 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.1)
  @Max(600)
  default_duration_sec?: number | null;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  has_preview?: boolean;

  @ApiPropertyOptional({ example: 48210 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(20 * 1024 * 1024)
  preview_file_size_bytes?: number;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  is_featured?: boolean;

  @ApiPropertyOptional({ type: Object })
  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;
}

export class AdminCompleteStoreAssetUploadDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  checksum_sha256?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_STORE_ASSET_BYTES)
  file_size_bytes?: number;
}

export class AdminPatchStoreAssetDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  sub_category?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(16)
  @IsString({ each: true })
  @MaxLength(48, { each: true })
  tags?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(24)
  accent_color?: string;

  @ApiPropertyOptional({ enum: STUDIO_BLEND_MODES, nullable: true })
  @IsOptional()
  @IsIn(STUDIO_BLEND_MODES)
  default_blend_mode?: StudioBlendModeWire | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.1)
  @Max(600)
  default_duration_sec?: number | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  is_featured?: boolean;
}
