import { OrderCheckoutStatus, PaymentIntentProvider, PaymentIntentStatus, Prisma, SofiaPaymentPreference } from '@prisma/client';
import { PaymentOrchestrationService } from './payment-orchestration.service';
import { PrismaOrderCheckoutRepository } from './persistence/prisma-order-checkout.repository';

describe('PaymentOrchestrationService failure protocol', () => {
  const checkout = {
    id: 'checkout-1',
    status: OrderCheckoutStatus.CONFIRMED,
    expiresAt: null,
    fulfillment: 'TAKEAWAY',
    paymentPreference: SofiaPaymentPreference.ONLINE,
    total: new Prisma.Decimal(25000),
    customerSnapshot: {},
  };
  const intent = {
    id: 'intent-1',
    checkoutId: checkout.id,
    attemptNumber: 1,
    provider: PaymentIntentProvider.BOLD,
    status: PaymentIntentStatus.LINK_READY,
    amount: { toString: () => '25000' },
    currency: 'COP',
    providerPaymentId: null,
    providerReference: null,
    expiresAt: new Date(Date.now() + 60_000),
    version: 2,
    checkout,
  };

  function harness(input: {
    status?: PaymentIntentStatus;
    providerResult?: 'success' | 'timeout';
    unknownResolvedStatus?: PaymentIntentStatus;
    total?: string;
    lockedTotal?: string;
  } = {}) {
    const status = input.status ?? PaymentIntentStatus.LINK_READY;
    const total = new Prisma.Decimal(input.total ?? checkout.total);
    const paymentIntent = { ...intent, status, amount: total, checkout: { ...checkout, total } };
    const providerReference = `checkout_${intent.id}`;
    const pendingIntent = {
      ...paymentIntent,
      status: PaymentIntentStatus.PENDING,
      providerReference,
      providerAccountHash: null,
      version: 3,
    };
    const linkExpiry = new Date(Date.now() + 60_000);
    const tx = {
      $queryRaw: jest.fn(),
      orderCheckout: {
        findUnique: jest.fn().mockResolvedValue({ ...checkout, total: new Prisma.Decimal(input.lockedTotal ?? total) }),
        updateMany: jest.fn(),
      },
      paymentIntent: { findMany: jest.fn().mockResolvedValue([]), create: jest.fn() },
    };
    const intents = new PrismaOrderCheckoutRepository({ $transaction: (run: (client: typeof tx) => unknown) => run(tx) } as never);
    const repository = {
      requiredCheckout: jest.fn().mockResolvedValue(paymentIntent.checkout),
      createPaymentIntent: intents.createPaymentIntent.bind(intents),
      findActivePaymentLink: jest.fn(),
      createPaymentLink: jest.fn(),
      findPaymentLinkById: jest.fn().mockResolvedValue({
        id: 'link-1',
        expiresAt: linkExpiry,
        revokedAt: null,
        status: 'ACTIVE',
        paymentIntent,
      }),
      beginProviderPayment: jest.fn().mockResolvedValue({ paymentIntent: pendingIntent, started: true }),
      bindProviderPaymentResult: jest.fn().mockResolvedValue({
        ...pendingIntent,
        providerPaymentId: 'bold-link-1',
        version: 4,
      }),
      markProviderPaymentUnknown: jest.fn().mockResolvedValue({
        paymentIntent: {
          ...pendingIntent,
          status: input.unknownResolvedStatus ?? PaymentIntentStatus.UNKNOWN_RESULT,
          version: 4,
        },
        marked: !input.unknownResolvedStatus,
      }),
      markPaymentLinkOpened: jest.fn(),
    };
    const bold = {
      createPayment: jest.fn().mockImplementation(() => input.providerResult === 'success'
        ? Promise.resolve({
            provider: 'BOLD',
            providerPaymentId: 'bold-link-1',
            providerReference,
            checkoutUrl: 'https://checkout.bold.test/link-1',
            status: 'PENDING',
            rawPayload: {},
          })
        : Promise.reject(new Error('provider timeout'))),
    };
    const service = new PaymentOrchestrationService(
      repository as never,
      { assertPaymentCombination: jest.fn() } as never,
      { assertEnabled: jest.fn().mockResolvedValue(undefined) } as never,
      bold as never,
      { log: jest.fn() } as never,
      { verify: jest.fn().mockReturnValue({ linkId: 'link-1', expiresAt: linkExpiry }) } as never,
    );
    return { service, repository, bold, tx };
  }

  it('rejects the fractional total read under lock before creating an intent or link', async () => {
    const { service, repository, bold, tx } = harness({ lockedTotal: '25000.50' });
    await expect(service.createOnlinePaymentLink({
      checkoutId: checkout.id,
      actorId: 'actor-1',
      idempotencyKey: 'payment-1',
    })).rejects.toMatchObject({ status: 400, response: { code: 'BOLD_AMOUNT_INVALID' } });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.paymentIntent.create).not.toHaveBeenCalled();
    expect(tx.orderCheckout.updateMany).not.toHaveBeenCalled();
    expect(repository.findActivePaymentLink).not.toHaveBeenCalled();
    expect(repository.createPaymentLink).not.toHaveBeenCalled();
    expect(bold.createPayment).not.toHaveBeenCalled();
  });

  it('rejects a fractional total on an existing link without starting or marking the attempt unknown', async () => {
    const { service, repository, bold } = harness({ total: '25000.50' });
    await expect(service.startBoldPayment('public-token')).rejects.toMatchObject({
      status: 400,
      response: { code: 'BOLD_AMOUNT_INVALID' },
    });
    expect(repository.beginProviderPayment).not.toHaveBeenCalled();
    expect(bold.createPayment).not.toHaveBeenCalled();
    expect(repository.markProviderPaymentUnknown).not.toHaveBeenCalled();
    expect(repository.markPaymentLinkOpened).not.toHaveBeenCalled();
  });

  it.each(['0','-1','9007199254740992'])('rejects invalid locked COP amount %s before persistence', async lockedTotal => {
    const {service,repository,bold,tx}=harness({lockedTotal});
    await expect(service.createOnlinePaymentLink({checkoutId:checkout.id,actorId:'actor-1',idempotencyKey:'invalid-amount'}))
      .rejects.toMatchObject({status:400,response:{code:'BOLD_AMOUNT_INVALID'}});
    expect(tx.paymentIntent.create).not.toHaveBeenCalled();
    expect(repository.createPaymentLink).not.toHaveBeenCalled();
    expect(bold.createPayment).not.toHaveBeenCalled();
  });

  it.each(['0','-1','9007199254740992'])('rejects invalid existing COP amount %s before provider attempt',async total=>{
    const {service,repository,bold}=harness({total});
    await expect(service.startBoldPayment('public-token')).rejects.toMatchObject({status:400,response:{code:'BOLD_AMOUNT_INVALID'}});
    expect(repository.beginProviderPayment).not.toHaveBeenCalled();
    expect(repository.markProviderPaymentUnknown).not.toHaveBeenCalled();
    expect(bold.createPayment).not.toHaveBeenCalled();
  });

  it('persists UNKNOWN_RESULT after a provider timeout', async () => {
    const { service, repository, bold } = harness();
    await expect(service.startBoldPayment('public-token')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'PAYMENT_UNKNOWN_RESULT' }),
    });
    expect(bold.createPayment).toHaveBeenCalledTimes(1);
    expect(repository.beginProviderPayment).toHaveBeenCalledWith(expect.objectContaining({
      providerReference: 'checkout_intent-1',
      idempotencyKey: 'intent-1:provider-requested',
    }));
    expect(repository.markProviderPaymentUnknown).toHaveBeenCalledWith(expect.objectContaining({
      providerReference: 'checkout_intent-1',
      idempotencyKey: 'intent-1:unknown-result',
    }));
    expect(repository.beginProviderPayment.mock.invocationCallOrder[0]).toBeLessThan(
      bold.createPayment.mock.invocationCallOrder[0]!,
    );
  });

  it('never retries a persisted unknown provider result', async () => {
    const { service, repository, bold } = harness({ status: PaymentIntentStatus.UNKNOWN_RESULT });
    await expect(service.startBoldPayment('public-token')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'PAYMENT_UNKNOWN_RESULT' }),
    });
    expect(bold.createPayment).not.toHaveBeenCalled();
    expect(repository.beginProviderPayment).not.toHaveBeenCalled();
    expect(repository.markProviderPaymentUnknown).not.toHaveBeenCalled();
  });

  it('uses the pre-bound deterministic reference for the provider request and result binding', async () => {
    const { service, repository, bold } = harness({ providerResult: 'success' });

    await expect(service.startBoldPayment('public-token')).resolves.toMatchObject({
      paymentIntent: {
        id: 'intent-1',
        status: PaymentIntentStatus.PENDING,
        providerReference: 'checkout_intent-1',
        providerPaymentId: 'bold-link-1',
      },
      checkoutUrl: 'https://checkout.bold.test/link-1',
      replayed: false,
    });
    expect(bold.createPayment).toHaveBeenCalledWith(expect.objectContaining({
      orderReference: 'checkout_intent-1',
      amount: 25000,
    }));
    expect(repository.bindProviderPaymentResult).toHaveBeenCalledWith({
      paymentIntentId: 'intent-1',
      providerReference: 'checkout_intent-1',
      providerPaymentId: 'bold-link-1',
    });
  });

  it('returns the webhook-resolved intent when a timeout races with verified success', async () => {
    const { service, repository } = harness({ unknownResolvedStatus: PaymentIntentStatus.SUCCEEDED });

    await expect(service.startBoldPayment('public-token')).resolves.toMatchObject({
      paymentIntent: { id: 'intent-1', status: PaymentIntentStatus.SUCCEEDED },
      checkoutUrl: null,
      replayed: true,
    });
    expect(repository.markProviderPaymentUnknown).toHaveBeenCalledTimes(1);
  });
});
