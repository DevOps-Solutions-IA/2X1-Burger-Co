import { Type } from 'class-transformer';
import { IsOptional, IsString, Min } from 'class-validator';
import { IsCashAmount } from './is-cash-amount';

export class CloseCashSessionDto {
  @Type(() => Number)
  @IsCashAmount()
  @Min(0)
  actualAmount!: number;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  closingBreakdown?: Record<string, number>;
}
