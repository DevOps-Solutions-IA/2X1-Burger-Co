import { Type } from 'class-transformer';
import { IsIn, IsOptional, IsString, Min } from 'class-validator';
import { IsCashAmount } from './is-cash-amount';

export class CreateManualCashMovementDto {
  @IsIn(['OTHER_INCOME', 'OTHER_EXPENSE'])
  type!: 'OTHER_INCOME' | 'OTHER_EXPENSE';

  @Type(() => Number)
  @IsCashAmount()
  @Min(0.01)
  amount!: number;

  @IsString()
  classification!: string;

  @IsOptional()
  @IsString()
  paymentMethodId?: string;

  @IsOptional()
  @IsString()
  description?: string;
}
