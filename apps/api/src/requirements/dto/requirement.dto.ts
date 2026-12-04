import {
  IsArray,
  IsDateString,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength
} from "class-validator";
import { PRIORITIES } from "../../common/constants";

export const REQUIREMENT_PRIORITIES = PRIORITIES;

export class CreateRequirementDto {
  @IsOptional()
  @IsString()
  @MaxLength(32)
  code?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(120)
  title: string;

  @IsOptional()
  @IsString()
  @MaxLength(20000)
  description?: string | null;

  @IsString()
  devOwnerId: string;

  @IsString()
  qaOwnerId: string;

  @IsString()
  pmOwnerId: string;

  @IsIn(REQUIREMENT_PRIORITIES)
  priority: string;

  @IsOptional()
  @IsDateString()
  startAt?: string;

  @IsDateString()
  dueAt: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  qaMemberIds?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  relatedRequirementIds?: string[];
}

export class UpdateRequirementDto extends CreateRequirementDto {}

export class UpdateRequirementScheduleDto {
  @IsOptional()
  @IsDateString()
  devStartAt?: string | null;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100000)
  devHours?: number | null;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100000)
  qaHours?: number | null;

  @IsOptional()
  @IsDateString()
  devEndAt?: string | null;

  @IsOptional()
  @IsDateString()
  qaStartAt?: string | null;

  @IsOptional()
  @IsDateString()
  qaEndAt?: string | null;
}

export class UpdateRequirementDelegatesDto {
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  devUserIds?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  qaUserIds?: string[];
}

export class UpdateQaMembersDto {
  @IsArray()
  @IsString({ each: true })
  userIds: string[];
}

export class CreateRequirementCommentDto {
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  content: string;
}
