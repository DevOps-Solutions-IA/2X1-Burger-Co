import { createHash, verify, type KeyObject } from 'node:crypto';
import { z } from 'zod';
import { deterministicNotificationHash } from '../../notifications/domain';

export const AUTOMATIC_NOTICE_POLICY_KEY = 'whatsapp.automatic-notices.v1';
export const AUTOMATIC_NOTICE_TTL_MS = 15 * 60_000;
export const AUTOMATIC_NOTICE_LEASE_MS = 30_000;
export const NOTICE_CONTRACT = 'FC05_AUTOMATIC_V1';
export const noticeEvent = z.enum([
  'PURCHASE', 'PAYMENT', 'TAKEAWAY_SERVED', 'DELIVERY_KITCHEN_EXIT', 'CASH_CLOSED',
  'TAKEAWAY_REMINDER', 'DELIVERY_REMINDER',
]);
export type NoticeEvent = z.infer<typeof noticeEvent>;
export const noticeId = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/);
export const noticeHash = z.string().regex(/^[a-f0-9]{64}$/);
const switches = z.strictObject({
  PURCHASE: z.boolean(), PAYMENT: z.boolean(), TAKEAWAY_SERVED: z.boolean(),
  DELIVERY_KITCHEN_EXIT: z.boolean(), CASH_CLOSED: z.boolean(),
});
export const automaticPolicy = z.strictObject({
  schemaVersion: z.literal(1),
  revision: z.number().int().min(1).max(2147483647),
  paused: z.boolean(),
  enabled: switches,
  accountId: noticeId,
  customerMode: z.enum(['VERIFIED_CONSENT', 'ALLOWLIST', 'COMMERCIAL_CONTEXT']),
  allowedCustomerIds: z.array(noticeId).max(200),
  dailyLimit: z.number().int().min(1).max(2000),
  perDestinationDailyLimit: z.number().int().min(1).max(100),
  remindersEnabled: z.boolean(),
});
export type AutomaticPolicy = z.infer<typeof automaticPolicy>;
export const groupSelection = z.strictObject({
  revision: z.number().int().positive(), accountHash: noticeHash, groupHash: noticeHash,
});
export const noticeFacts = z.strictObject({
  sourceHash: noticeHash,
  accountHash: noticeHash,
  accountVersion: z.number().int().positive(),
  destination: z.union([
    z.strictObject({ kind: z.literal('CUSTOMER'), customerId: noticeId, identityId: noticeId,
      identityHash: noticeHash, consentVersion: z.number().int().positive(), consentEvidence: noticeHash }),
    z.strictObject({ kind: z.literal('CUSTOMER'), basis: z.literal('INBOUND_SERVICE_CONTEXT'),
      recipientHash: noticeHash, conversationId: noticeId, customerId: noticeId.nullable() }),
    z.strictObject({ kind: z.literal('CUSTOMER'), basis: z.literal('ORDER_PHONE'), recipientHash: noticeHash }),
    z.strictObject({ kind: z.literal('GROUP'), selection: groupSelection }),
  ]),
});
export type NoticeFacts = z.infer<typeof noticeFacts>;
const grant = z.strictObject({
  contract: z.literal(NOTICE_CONTRACT),
  authorizationId: noticeId,
  deploymentId: noticeId,
  epoch: z.number().int().positive(),
  accountId: noticeId,
  accountHash: noticeHash,
  allowedServices: switches,
  allowVerifiedConsentMode: z.boolean(),
  allowedCustomerIds: z.array(noticeId).max(200),
  allowedRecipientHashes: z.array(noticeHash).max(200),
  maxDaily: z.number().int().min(1).max(2000),
  maxPerDestinationDaily: z.number().int().min(1).max(100),
  allowReminders: z.boolean(),
  cashGroupHashes: z.array(noticeHash).max(20),
  validFrom: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
});
const signedGrant = z.strictObject({
  claims: grant, signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
});
export type AutomaticGrant = z.infer<typeof grant>;

export function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

export function authorizationBytes(claims: AutomaticGrant): Buffer {
  return Buffer.from(`FC05/automatic-deployment/v1\0${deterministicNotificationHash(claims)}`, 'utf8');
}

export function verifyAutomaticGrant(input: unknown, trust: Readonly<{
  key: KeyObject; deploymentId: string; activeEpoch: number;
}>, expected: Readonly<{ policy: AutomaticPolicy; accountHash: string; occurredAt: Date; groupHash?: string }>, now = new Date()): AutomaticGrant | null {
  const parsed = signedGrant.safeParse(input);
  if (!parsed.success || trust.key.type !== 'public' || trust.key.asymmetricKeyType !== 'ed25519') return null;
  const { claims, signature } = parsed.data;
  const start = Date.parse(claims.validFrom);
  const end = Date.parse(claims.expiresAt);
  const signatureBytes = Buffer.from(signature, 'base64url');
  if (claims.deploymentId !== trust.deploymentId || claims.epoch !== trust.activeEpoch || expected.policy.paused
    || claims.accountId !== expected.policy.accountId || claims.accountHash !== expected.accountHash
    || expected.policy.customerMode === 'COMMERCIAL_CONTEXT'
    || (expected.policy.customerMode === 'VERIFIED_CONSENT' && !claims.allowVerifiedConsentMode)
    || (!claims.allowVerifiedConsentMode && expected.policy.allowedCustomerIds.some(id => !claims.allowedCustomerIds.includes(id)))
    || expected.policy.dailyLimit > claims.maxDaily
    || expected.policy.perDestinationDailyLimit > claims.maxPerDestinationDaily
    || (expected.policy.remindersEnabled && !claims.allowReminders)
    || (expected.groupHash && !claims.cashGroupHashes.includes(expected.groupHash))
    || Object.entries(expected.policy.enabled).some(([event, enabled]) =>
      enabled && !claims.allowedServices[event as keyof typeof claims.allowedServices])
    || now.getTime() < start || now.getTime() >= end || expected.occurredAt.getTime() < start
    || expected.occurredAt > now || end - start > 90 * 86400_000 || signatureBytes.toString('base64url') !== signature
    || !verify(null, authorizationBytes(claims), trust.key, signatureBytes)) return null;
  return claims;
}

// Normal operational mode uses the audited administrator policy, not a per-message
// signature or a temporary canary grant. It cannot be selected by an HTTP caller.
export type AutomaticDeployment =
  | { mode?: undefined; key: KeyObject; deploymentId: string; activeEpoch: number; envelope: unknown }
  | { mode: 'operational'; deploymentId: string; activeEpoch: 1; verifiedAccountId?: string | null };
export type AutomaticDispatchAuthority = Omit<AutomaticGrant, 'validFrom' | 'expiresAt'> & {
  validFrom?: string; expiresAt?: string; mode?: 'operational';
};
export function resolveAutomaticAuthorization(deployment: AutomaticDeployment, expected: Readonly<{
  policy: AutomaticPolicy; accountHash: string; occurredAt: Date; groupHash?: string;
}>, now = new Date()): AutomaticDispatchAuthority | null {
  if (deployment.mode !== 'operational') return verifyAutomaticGrant(deployment.envelope, deployment, expected, now);
  const policy = automaticPolicy.safeParse(expected.policy);
  if (!policy.success || policy.data.paused || !noticeHash.safeParse(expected.accountHash).success
    || !noticeHash.safeParse(deployment.deploymentId).success || deployment.activeEpoch !== 1
    || (deployment.verifiedAccountId != null && deployment.verifiedAccountId !== policy.data.accountId)
    || !Number.isFinite(expected.occurredAt.getTime()) || expected.occurredAt > now
    || (expected.groupHash && !noticeHash.safeParse(expected.groupHash).success)) return null;
  const p = policy.data;
  const identity = deterministicNotificationHash({ deploymentId: deployment.deploymentId, policy:p, accountHash: expected.accountHash });
  return { mode:'operational', contract:NOTICE_CONTRACT, authorizationId:'operational-'+identity,
    deploymentId:deployment.deploymentId,epoch:1,accountId:p.accountId,accountHash:expected.accountHash,
    allowedServices:p.enabled,allowVerifiedConsentMode:true,allowedCustomerIds:p.allowedCustomerIds,allowedRecipientHashes:[],
    maxDaily:p.dailyLimit,maxPerDestinationDaily:p.perDestinationDailyLimit,allowReminders:p.remindersEnabled,
    cashGroupHashes:expected.groupHash?[expected.groupHash]:[] };
}

export function parentNoticeEvent(event: NoticeEvent) {
  if (event === 'TAKEAWAY_REMINDER') return 'TAKEAWAY_SERVED';
  if (event === 'DELIVERY_REMINDER') return 'DELIVERY_KITCHEN_EXIT';
  return event;
}
