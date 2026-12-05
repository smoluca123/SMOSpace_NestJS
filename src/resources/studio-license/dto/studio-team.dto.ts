import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEmail,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class TeamCreateMemberDto {
  @ApiProperty({ example: 'Editor Hùng' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  member_label: string;

  @ApiPropertyOptional({ example: 'Nguyễn Văn Hùng' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  customer_name?: string;

  @ApiPropertyOptional({ example: 'hung@team.com' })
  @IsOptional()
  @IsEmail()
  customer_email?: string;

  @ApiPropertyOptional({ example: 'Seat editor video ngắn' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class TeamResetMemberHwidDto {
  @ApiPropertyOptional({ example: 'Thành viên đổi máy làm việc mới' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class TeamRenameWorkspaceDto {
  @ApiProperty({ example: 'Agency Alpha Studio' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name: string;
}
