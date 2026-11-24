import { Type } from 'class-transformer';
import { Prisma } from '@prisma/client';
import { ArrayMinSize, IsArray, IsNumber, IsOptional, IsString, Min, ValidateBy, ValidateNested } from 'class-validator';

function RecipeDecimalPlaces(places: number) {
  return ValidateBy({
    name: 'recipeDecimalPlaces',
    validator: {
      validate: (value: unknown) => typeof value === 'number' && Number.isFinite(value)
        && new Prisma.Decimal(value).decimalPlaces() <= places,
      defaultMessage: () => `El valor admite como máximo ${places} decimales; no se redondea automáticamente.`,
    },
  });
}

class RecipeItemInputDto {
  @IsString()
  ingredientId!: string;

  @IsNumber()
  @RecipeDecimalPlaces(3)
  @Min(0.001)
  quantity!: number;

  @IsOptional()
  @IsNumber()
  @RecipeDecimalPlaces(2)
  @Min(0)
  wastePercent?: number;

  @IsOptional()
  @IsString()
  notes?: string;
}

export class UpsertRecipeDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  instructions?: string;

  @IsOptional()
  @IsNumber()
  @RecipeDecimalPlaces(3)
  @Min(0.001)
  yieldQuantity?: number;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => RecipeItemInputDto)
  items!: RecipeItemInputDto[];
}
