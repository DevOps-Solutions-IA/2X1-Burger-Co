import { z } from 'zod';

export const WHATSAPP_CHANNEL_POLICY_SETTING_KEY = 'whatsapp.channel.v1';

const revisionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const channelPolicySchema = z.strictObject({
  schemaVersion: z.literal(1),
  revision: revisionSchema,
  enabled: z.boolean(),
  paused: z.boolean(),
});

export const updateChannelPolicySchema = z.strictObject({
  expectedRevision: revisionSchema,
  enabled: z.boolean(),
  paused: z.boolean(),
});

export type WhatsappChannelPolicyDocument = z.infer<typeof channelPolicySchema>;
export type UpdateWhatsappChannelPolicy = z.infer<typeof updateChannelPolicySchema>;

export type WhatsappChannelRuntimeGate =
  | { allowed: false; reason: 'CHANNEL_DISABLED' | 'CHANNEL_PAUSED' }
  | { allowed: true; reason: 'CHANNEL_ENABLED' };

// Missing/invalid documents must never turn into permission to use the channel.
export function parseChannelPolicy(value: unknown): WhatsappChannelPolicyDocument | null {
  try {
    const result = channelPolicySchema.safeParse(value);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
