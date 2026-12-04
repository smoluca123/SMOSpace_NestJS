import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { StudioLicensePlan, StudioLicenseStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsEnum,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { HwidResetQuotaEvaluation } from 'src/resources/studio-license/studio-license.policy';

export class VerifyStudioLicenseDto {
  @ApiProperty({ example: 'TS-LIFE-A7K9-M2P4-X8Q3' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  license_key: string;

  @ApiProperty({ example: 'TS-9A1B2C3D4E5F6789' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  hwid: string;

  @ApiPropertyOptional({ example: '1.0.0' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  app_version?: string;

  @ApiPropertyOptional({ example: 'win32' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  platform?: string;
}

export class ResetStudioLicenseHwidDto {
  @ApiProperty({ example: 'TS-LIFE-A7K9-M2P4-X8Q3' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  license_key: string;

  @ApiProperty({ example: 'TS-NEWMACHINE123456' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  new_hwid: string;

  @ApiPropertyOptional({ example: 'Đổi sang máy tính mới' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @ApiPropertyOptional({ example: '1.0.0' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  app_version?: string;

  @ApiPropertyOptional({ example: 'win32' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  platform?: string;
}

export class AdminGenerateLicensesDto {
  @ApiProperty({ enum: StudioLicensePlan, example: StudioLicensePlan.LIFETIME })
  @IsEnum(StudioLicensePlan)
  plan: StudioLicensePlan;

  @ApiPropertyOptional({ default: 1, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  quantity?: number;

  @ApiPropertyOptional({
    description:
      'Optional custom validity days started upon first activation (defaults: 30 for MONTHLY, 180 for SIX_MONTH, null for LIFETIME)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  duration_days?: number;

  @ApiPropertyOptional({
    description: 'Optional fixed ISO-8601 expiry timestamp instead of activation-based countdown',
  })
  @IsOptional()
  @IsISO8601()
  expires_at?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  customer_name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  customer_email?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

export class AdminResetHwidDto {
  @ApiProperty({ example: 'TS-1MON-A7K9-M2P4-X8Q3' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  license_key: string;

  @ApiPropertyOptional({
    description:
      'Optional new HWID to bind immediately; omit or pass empty to unbind so next device binds automatically',
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  new_hwid?: string;

  @ApiPropertyOptional({ example: 'Support assisted HWID transfer' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class AdminUpdateLicenseDto {
  @ApiPropertyOptional({ enum: StudioLicenseStatus })
  @IsOptional()
  @IsEnum(StudioLicenseStatus)
  status?: StudioLicenseStatus;

  @ApiPropertyOptional({ enum: StudioLicensePlan })
  @IsOptional()
  @IsEnum(StudioLicensePlan)
  plan?: StudioLicensePlan;

  @ApiPropertyOptional({ description: 'New ISO-8601 expiry timestamp' })
  @IsOptional()
  @IsISO8601()
  expires_at?: string;

  @ApiPropertyOptional({ description: 'Set true to clear expires_at (e.g. upgrade to LIFETIME)' })
  @IsOptional()
  @IsBoolean()
  clear_expiry?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

export class AdminListLicensesQueryDto {
  @ApiPropertyOptional({ enum: StudioLicensePlan })
  @IsOptional()
  @IsEnum(StudioLicensePlan)
  plan?: StudioLicensePlan;

  @ApiPropertyOptional({ enum: StudioLicenseStatus })
  @IsOptional()
  @IsEnum(StudioLicenseStatus)
  status?: StudioLicenseStatus;

  @ApiPropertyOptional({ description: 'Filter by key, customer name, email, or HWID' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  search?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}

export type StudioLicenseErrorCode =
  | 'OK'
  | 'INVALID_KEY'
  | 'EXPIRED'
  | 'REVOKED'
  | 'SUSPENDED'
  | 'HWID_MISMATCH'
  | 'RESET_NOT_ALLOWED_FOR_PLAN'
  | 'RESET_QUOTA_EXCEEDED';

export interface StudioLicenseVerifyResponse {
  valid: boolean;
  error_code: StudioLicenseErrorCode;
  plan: string;
  plan_label: string;
  status: string;
  key_masked: string;
  hwid: string;
  bound_hwid_masked: string | null;
  activated_at: string | null;
  expires_at: string | null;
  days_remaining: number | null;
  message: string;
  hwid_reset: HwidResetQuotaEvaluation | null;
  threads_config: Record<string, unknown> | null;
}
