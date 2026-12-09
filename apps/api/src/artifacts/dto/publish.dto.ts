import { ArrayNotEmpty, IsArray, IsString } from "class-validator";

export class PublishArtifactDto {
  @IsArray()
  @ArrayNotEmpty()
  @IsString({ each: true })
  markets: string[];
}
