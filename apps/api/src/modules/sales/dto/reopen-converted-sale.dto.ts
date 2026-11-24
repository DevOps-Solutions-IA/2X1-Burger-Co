import { IsOptional, IsString, MinLength } from 'class-validator';

export class ReopenConvertedSaleDto {
  @IsString()
  @MinLength(8)
  reason!: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  expectedSaleId?: string;
}
