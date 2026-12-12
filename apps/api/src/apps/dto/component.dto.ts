import { Type } from "class-transformer";
import {
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateNested
} from "class-validator";
import { APP_PLATFORMS, ARTIFACT_TYPES } from "../../common/constants";

export class RegisterAppDto {
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  name: string;

  @IsIn(APP_PLATFORMS)
  platform: string;

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  code: string;

  @IsString()
  @MinLength(1)
  @MaxLength(255)
  repo: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  defaultBranch?: string;

  @IsOptional()
  @IsBoolean()
  isComponent?: boolean;

  @IsOptional()
  @IsIn(ARTIFACT_TYPES)
  artifactType?: string;

  // 可选：父应用项目标识，设置后该组件作为父应用的子组件
  @IsOptional()
  @IsString()
  @MaxLength(128)
  parentCode?: string;
}

export class RegisterAppsDto {
  @IsArray()
  @ArrayNotEmpty()
  @ValidateNested({ each: true })
  @Type(() => RegisterAppDto)
  apps: RegisterAppDto[];
}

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

  // 可选：主工程直接依赖的组件；不传时组件列表全部视为直接依赖（兼容旧脚本）
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  appComponentCodes?: string[];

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
