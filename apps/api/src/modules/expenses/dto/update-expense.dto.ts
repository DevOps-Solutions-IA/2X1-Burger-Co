import { Transform } from 'class-transformer';
import { IsDateString, IsNumber, IsOptional, IsString, Max, Min } from 'class-validator';
import { normalizeExpenseAmount } from '../expense-amount';

export class UpdateExpenseDto {
  @IsOptional()
  @IsString()
  concept?: string;

  @IsOptional()
  @IsString()
  classification?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  // Read the raw property before the global implicit Number conversion loses its format.
  @Transform(({ obj, key }) => normalizeExpenseAmount(obj[key]), { toClassOnly: true })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  @Max(9999999999.99)
  amount?: number;

  @IsOptional()
  @IsString()
  paymentMethodId?: string;

  @IsOptional()
  @IsDateString()
  spentAt?: string;
}
