import { Type } from 'class-transformer';
import { IsOptional, IsString, Min } from 'class-validator';
import { IsCashAmount } from './is-cash-amount';

export class OpenCashSessionDto {
  @Type(() => Number)
  @IsCashAmount()
  @Min(0)
  openingAmount!: number;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  openingBreakdown?: Record<string, number>;
}
