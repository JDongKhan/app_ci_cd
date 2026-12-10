import { Type } from "class-transformer";
import {
  ArrayNotEmpty,
  IsArray,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateNested
} from "class-validator";

export class AddComponentsDto {
  @IsArray()
  @ArrayNotEmpty()
  @IsString({ each: true })
  componentAppIds: string[];
}

export class AddComponentWithDependenciesDto {
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  componentAppId: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  dependencyAppIds?: string[];
}

export class UpdateComponentDependenciesDto {
  @IsArray()
  @IsString({ each: true })
  dependencyAppIds: string[];
}

export class SaveComponentGraphDto {
  @IsOptional()
  @IsArray()
  addEdges?: { source: string; target: string }[];

  @IsOptional()
  @IsArray()
  removeEdges?: { source: string; target: string }[];
}

// 以下 code 均为应用配置里的「项目标识」，不是代码仓库里的包名
export class SyncComponentDependencyDto {
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  componentCode: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  dependencyCodes?: string[];
}

export class SyncComponentDependenciesDto {
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  appCode: string;

  @IsArray()
  @ArrayNotEmpty()
  @ValidateNested({ each: true })
  @Type(() => SyncComponentDependencyDto)
  components: SyncComponentDependencyDto[];
}

export class UpdateComponentVersionDto {
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  appCode: string;

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  componentCode: string;

  @IsString()
  @MinLength(1)
  @MaxLength(64)
  version: string;
}
