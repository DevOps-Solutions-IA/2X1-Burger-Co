import { z } from 'zod';

export const whatsappUsageKeys = ['invoice', 'paymentReceipt', 'orderReady', 'deliveryDispatch', 'cashClose', 'sofia'] as const;
export type WhatsappUsageKey = typeof whatsappUsageKeys[number];
export const whatsappRequestedSchema = z.object({ invoice: z.boolean(), paymentReceipt: z.boolean(), orderReady: z.boolean(), deliveryDispatch: z.boolean(), cashClose: z.boolean(), sofia: z.boolean() }).strict();
const usageState = z.object({ enabled: z.boolean(), state: z.enum(['DISABLED', 'BLOCKED', 'READY']), blockers: z.array(z.string()) }).strict()
  .refine(value => value.enabled === (value.state === 'READY') && (!value.enabled || value.blockers.length === 0));
export const whatsappControlSchema = z.object({ schemaVersion: z.literal(1), revision: z.number().int().nonnegative(), requested: whatsappRequestedSchema,
  effective: z.object({ invoice: usageState, paymentReceipt: usageState, orderReady: usageState, deliveryDispatch: usageState, cashClose: usageState, sofia: usageState }).strict(),
}).strict();
export type WhatsappControl = z.infer<typeof whatsappControlSchema>;
