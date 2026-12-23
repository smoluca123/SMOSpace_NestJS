import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  StudioLicensePlan,
  StudioLicenseStatus,
  StudioTeamRole,
} from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { HwidResetQuotaEvaluation } from 'src/resources/studio-license/studio-license.policy';
import {
  StudioLicenseAttestation,
  StudioLicenseEntitlements,
} from 'src/resources/studio-license/studio-license-crypto';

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

  @ApiPropertyOptional({ example: 'TS2-9A1B2C3D4E5F6789AABBCCDD' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  hwid_v2?: string;

  @ApiPropertyOptional({
    description: 'Hashed multi-factor hardware components for clone detection',
  })
  @IsOptional()
  @IsObject()
  hwid_factors?: Record<string, string>;

  @ApiPropertyOptional({
    description: 'Per-request random hex nonce echoed inside Ed25519 attestation',
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  nonce?: string;

  @ApiPropertyOptional({
    description: 'Per-launch session ID for concurrent multi-PC detection',
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  session_id?: string;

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

export class HeartbeatStudioLicenseDto {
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

  @ApiPropertyOptional({ example: 'TS2-9A1B2C3D4E5F6789AABBCCDD' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  hwid_v2?: string;

  @ApiProperty({ example: 'f3a91c8b02d44e1199ab001122334455' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  session_id: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(128)
  nonce?: string;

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

  @ApiPropertyOptional({ example: 'TS2-9A1B2C3D4E5F6789AABBCCDD' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  hwid_v2?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsObject()
  hwid_factors?: Record<string, string>;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(128)
  nonce?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(128)
  session_id?: string;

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
  @ApiProperty({ enum: StudioLicensePlan, example: StudioLicensePlan.TEAM })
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
      'Grant Admin privilege (unlimited HWID / devices + Desktop Admin Toolbox access)',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  is_admin?: boolean;

  @ApiPropertyOptional({
    description: 'Total seat count including Team Owner (TEAM / ENTERPRISE)',
    minimum: 1,
    maximum: 500,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  max_seats?: number;

  @ApiPropertyOptional({
    description: 'Cloud storage quota in GB for this license / workspace',
    minimum: 0,
    maximum: 10000,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(10000)
  cloud_storage_limit_gb?: number;

  @ApiPropertyOptional({
    description:
      'Optional custom validity days started upon first activation (pass null for lifetime / no expiry)',
    nullable: true,
  })
  @IsOptional()
  @Transform(({ value }) => {
    if (value === undefined) return undefined;
    if (value === null || value === '') return null;
    return Number(value);
  })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsInt()
  @Min(1)
  @Max(3650)
  duration_days?: number | null;

  @ApiPropertyOptional({
    description:
      'Optional fixed ISO-8601 expiry timestamp instead of activation-based countdown',
  })
  @IsOptional()
  @IsISO8601()
  expires_at?: string;

  @ApiPropertyOptional({ description: 'Optional initial Cloud Workspace name' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  workspace_name?: string;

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

  @ApiPropertyOptional({ description: 'Toggle Admin flag on this license' })
  @IsOptional()
  @IsBoolean()
  is_admin?: boolean;

  @ApiPropertyOptional({
    description: 'Expand or adjust max seats (including owner)',
    minimum: 1,
    maximum: 500,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  max_seats?: number;

  @ApiPropertyOptional({
    description: 'Update cloud storage limit in GB',
    minimum: 0,
    maximum: 10000,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(10000)
  cloud_storage_limit_gb?: number;

  @ApiPropertyOptional({ description: 'New ISO-8601 expiry timestamp' })
  @IsOptional()
  @IsISO8601()
  expires_at?: string;

  @ApiPropertyOptional({
    description: 'Set true to clear expires_at (e.g. upgrade to LIFETIME)',
  })
  @IsOptional()
  @IsBoolean()
  clear_expiry?: boolean;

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

  @ApiPropertyOptional({
    description: 'Remote dynamic threads_config JSON pushed on next verify',
  })
  @IsOptional()
  @IsObject()
  threads_config?: Record<string, unknown>;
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

  @ApiPropertyOptional({ description: 'Filter by admin flag ("true"|"false")' })
  @IsOptional()
  @IsString()
  is_admin?: string;

  @ApiPropertyOptional({ enum: StudioTeamRole })
  @IsOptional()
  @IsEnum(StudioTeamRole)
  team_role?: StudioTeamRole;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  workspace_id?: string;

  @ApiPropertyOptional({
    description: 'Filter by key, customer name, email, member label, or HWID',
  })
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

  @ApiPropertyOptional({ default: 25 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}

export class AdminListWorkspacesQueryDto {
  @ApiPropertyOptional()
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

  @ApiPropertyOptional({ default: 25 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}

export class AdminWorkspaceObjectsQueryDto {
  @ApiPropertyOptional({
    enum: ['all', 'preset', 'project', 'media', 'preview'],
    default: 'all',
  })
  @IsOptional()
  @IsIn(['all', 'preset', 'project', 'media', 'preview'])
  type?: 'all' | 'preset' | 'project' | 'media' | 'preview';
}

export class AdminListWorkspaceMembersQueryDto {
  @ApiPropertyOptional({ enum: StudioLicenseStatus })
  @IsOptional()
  @IsEnum(StudioLicenseStatus)
  status?: StudioLicenseStatus;

  @ApiPropertyOptional({
    description: 'Filter member keys by label, key, name, email, HWID, or note',
  })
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

  @ApiPropertyOptional({ default: 10 })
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
  | 'CONCURRENT_SESSION'
  | 'RESET_NOT_ALLOWED_FOR_PLAN'
  | 'RESET_QUOTA_EXCEEDED'
  | 'PARENT_LICENSE_INACTIVE';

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
  is_admin: boolean;
  team_role: 'none' | 'owner' | 'member';
  workspace_id: string | null;
  workspace_name: string | null;
  max_seats: number;
  used_seats: number;
  cloud_storage_limit_bytes: number;
  cloud_storage_used_bytes: number;
  member_label: string | null;
  parent_license_masked: string | null;
  server_time_utc?: string;
  entitlements?: StudioLicenseEntitlements | null;
  attestation?: StudioLicenseAttestation;
  signature?: string | null;
  offline_lease_token?: string | null;
}
