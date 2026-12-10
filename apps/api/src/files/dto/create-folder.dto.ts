import { IsOptional, IsString, MaxLength } from "class-validator";

export class CreateFolderDto {
  @IsString()
  @MaxLength(80)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(400)
  path?: string;
}
