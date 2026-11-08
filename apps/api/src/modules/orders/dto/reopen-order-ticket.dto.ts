import { IsOptional, IsString, MinLength } from 'class-validator';

export class ReopenOrderTicketDto {
  @IsString()
  @MinLength(8)
  reason!: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  expectedSaleId?: string;
}
