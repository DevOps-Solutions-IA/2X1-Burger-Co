import { ArgumentMetadata, BadRequestException, ValidationPipe } from '@nestjs/common';
import { CloseCashSessionDto } from './close-cash-session.dto';
import { CreateManualCashMovementDto } from './create-manual-cash-movement.dto';
import { OpenCashSessionDto } from './open-cash-session.dto';

describe.each([
  { metatype: OpenCashSessionDto, field: 'openingAmount', minimum: 0 },
  { metatype: CloseCashSessionDto, field: 'actualAmount', minimum: 0 },
  { metatype: CreateManualCashMovementDto, field: 'amount', minimum: 0.01,
    extra: { type: 'OTHER_EXPENSE', classification: 'Manual' } },
])('Cash DTO amount: $field', ({ metatype, field, minimum, extra }) => {
  const pipe = new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
    transformOptions: { enableImplicitConversion: true },
  });
  const metadata: ArgumentMetadata = { type: 'body', metatype };
  const validate = (amount: unknown) => pipe.transform({ ...extra, [field]: amount }, metadata);

  it.each([minimum, 1.23, '42.50', 9_999_999_999.99])('accepts %s', async (amount) => {
    await expect(validate(amount)).resolves.toMatchObject({ [field]: Number(amount) });
  });

  it.each([
    minimum - 0.01, 1.001, '42.501', 1e-7, 10_000_000_000, 'Infinity', 'NaN', null, undefined,
  ])('rejects %s with a validation error', async (amount) => {
    await expect(validate(amount)).rejects.toBeInstanceOf(BadRequestException);
  });
});
