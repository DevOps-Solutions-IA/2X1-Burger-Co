# Transactional Authorization (Local Canary and Scoped Commercial)

This module is external owner evidence plus host quota, NOT channel policy,
provider readiness, RBAC, requested-enabled state or transport authority by itself.
No module registration, settings endpoint, flags, send, DB or activation is included.
Only the pure canonical JSON helper is imported from Sofia; no service/runtime/DI.

## Contract

`WhatsappTransactionalAuthorizationService(ConfigService)` exposes
`inspect(usage): Promise<{ allowed: boolean; blockers: string[]; accountId?: string }>` and
`runOnce(context, callback: (permit: TransactionalSendPermit) => Promise<T>)`.
Inspection is read-only/advisory, not a permit. Every run reserves durably first.
`accountId` is returned only on allowed/verified grants for INTERNAL channel account
comparison. Do not serialize this field in public/control-plane API responses.

`TransactionalUsage` is exactly `invoice | paymentReceipt | orderReady |
deliveryDispatch | cashClose`. `TransactionalAuthorizationContext` contains
`commandId`, `outboundMessageId`, `usage`, `accountId`, `recipientIdentityHash`,
`bodyHash`, `payloadHash`, `documentHash`, `executionVersion`, `claimOwnerHash`.
`executionVersion` is a REQUIRED safe integer >= 0; `claimOwnerHash` is a REQUIRED
lowercase SHA-256 of the original validated canonical command claim owner.
Both are captured in the immutable internal proof and durable reservation.
`documentHash` is REQUIRED: explicit null
for text, otherwise SHA-256 of the exact document bytes. IDs use 1-128 ASCII alphanumeric/`._:-` characters;
hashes are lowercase SHA-256 hex. The immutable context is snapshotted at entry.

`peekTransactionalPermit(permit, binding)` returns the frozen context without
claiming it. It is ONLY for account/usage/policy checks, never I/O authorization.
`assertTransactionalPermit(permit, binding): Promise<TransactionalAuthorizationContext>`
claims once, then re-reads approval, pinned key, deployment epoch, release and root,
checks TTL and persisted reservation without consuming another slot. The binding
requires `commandId`, `outboundMessageId`, `recipientIdentityHash`, `bodyHash`, `documentHash`;
any additionally supplied context fields must also match. Fake objects, concurrent
claims and claims after the callback settles fail. Even failed assertions burn
the claim. Permits are private WeakMap proofs; no public factory/registry exists.

The handler must capture execution version and claim owner hash from the ORIGINAL
validated canonical command, never from caller input or a replacement claim.
Transport must compare the DB command under its lock against BOTH fields from the
full context returned by peek, not merely validate a freshly acquired claim in
isolation. The five required transport binding fields remain unchanged; execution
version and claim owner hash are optional extra binding fields, matched exactly
when supplied. The command payload hash domain is unchanged. The commercial owner grant has a separate signature domain.

Transport must compute recipient/body hashes from the actual input and document
hash from a PRIVATE COPY of its bytes (or explicit null for text), peek for its
own checks, then await assert INSIDE its final fence AFTER its own async checks,
immediately before a single provider I/O. No async work/retry may intervene after
assertion. This module cannot attest what arbitrary callback code sends.

## Deployment Evidence Format

Required ConfigService deployment inputs (never JWT/settings-managed):
`WHATSAPP_TRANSACTIONAL_APPROVAL_FILE`,
`WHATSAPP_TRANSACTIONAL_OWNER_PUBLIC_KEY_FILE`,
`WHATSAPP_TRANSACTIONAL_OWNER_KEY_SHA256`,
`WHATSAPP_TRANSACTIONAL_JOURNAL_ROOT`, `WHATSAPP_TRANSACTIONAL_EPOCH`,
`RELEASE_COMMIT_SHA`, `RELEASE_IMAGE_DIGEST`.
No defaults or provisioning. Missing/invalid inputs block with sanitized codes.

The approval is canonical JSON `{ payload, signature }`, allowing only surrounding
whitespace. Canonicalization is `canonicalLocalCanaryGrantPayload`; duplicate keys,
unexpected keys and invalid UTF-8 are rejected. All reads are bounded to 16 KiB.
`signature` is canonical base64 of a 64-byte Ed25519 signature over UTF-8:

```text
WHATSAPP_TRANSACTIONAL_ACTIVATION_V1\n<canonical(payload)>
```

The literal domain separator ends with an actual newline, not backslash-n.
Old Sofia/canary signature domains are never accepted.
The key is public SPKI PEM and the pin is SHA-256 of SPKI DER (lowercase hex).

The exact V1 local payload fields are:

```text
version: 1
kind: WHATSAPP_TRANSACTIONAL_ACTIVATION
environment: local
releaseSha: exact RELEASE_COMMIT_SHA (40 lowercase hex)
releaseDigest: exact RELEASE_IMAGE_DIGEST (sha256:<64 lowercase hex>)
epoch: exact WHATSAPP_TRANSACTIONAL_EPOCH (nonempty bounded ID)
grantId: owner-issued bounded ID (never reuse for a fresh budget)
accountId: bounded ID
recipientIdentityHash: lowercase SHA-256
usages: nonempty unique subset of TransactionalUsage
notBefore: UTC YYYY-MM-DDTHH:mm:ss.sssZ
expiresAt: UTC YYYY-MM-DDTHH:mm:ss.sssZ, > notBefore, lifetime <= 900 seconds
maxMessages: integer 1 or 2
journalIdentityHash: SHA-256(canonical({ dev: stat.dev, ino: stat.ino, uid: stat.uid }))
```

### Runtime profiles
V1: development/test, WHATSAPP_TRANSACTIONAL_LOCAL_CANARY_ENABLED=true.
V2: production, WHATSAPP_TRANSACTIONAL_COMMERCIAL_ENABLED=true. The other profile
must be disabled and WHATSAPP_QR_ALLOW_REAL_SEND=false in both profiles.
V2 uses the same exact fields but version=2, kind=WHATSAPP_TRANSACTIONAL_COMMERCIAL,
environment=production, recipientIdentityHash=null, usages only orderReady and/or
deliveryDispatch, maxMessages 1..500 and lifetime at most 24 hours.
Its signature domain is WHATSAPP_TRANSACTIONAL_COMMERCIAL_V2 followed by newline.
The grant binds one account, exact release/digest, epoch and journal. It never
replaces the per-command approval, canonical recipient and consent fences.
The commercial profile is a candidate implementation, not a production GO.

V3 is a distinct bounded commercial acceptance grant for the SAME verified QR
account and session. It runs under the production runtime profile, with the
same deployment inputs and legacy send disabled. Its kind is
`WHATSAPP_TRANSACTIONAL_SCOPED_INDIVIDUAL`, version 3, environment production,
and its signature domain is `WHATSAPP_TRANSACTIONAL_SCOPED_INDIVIDUAL_V3` plus
newline. It requires the exact individual recipient hash, allows only invoice,
paymentReceipt, orderReady and deliveryDispatch, limits quota to 1..4 messages
and lifetime to 900 seconds. The offline tool selects this profile with
`environment: production` and `profile: scoped-individual-v3` in its context.
V1 and V2 retain their original semantics. No signature may be promoted between
profiles. V3 does not authorize cashClose or group sending. Group membership,
selected-group revision and a separate signed group-recipient scope must be
bound to the canonical closure document and final transport fence before that
capability is enabled. One linked account can ultimately serve both paths.

V4 adds an explicit, distinct `groupRecipientIdentityHash` to the signed payload,
with kind `WHATSAPP_TRANSACTIONAL_SCOPED_ALL`, version 4, signature domain
`WHATSAPP_TRANSACTIONAL_SCOPED_ALL_V4`, and context profile `scoped-all-v4`.
It binds one account, one individual recipient, and one group identity. The
cashClose usage must match the signed group hash; all four individual usages
must match the signed individual hash. It accepts up to five messages in a
900-second acceptance window. V1–V3 are not promoted or reinterpreted. This
permission is NOT proof that a group transport exists: cashClose remains
blocked by the control plane and document producer until the separate group
command is wired to the financial-source and membership locks and verified.



All deployment files and the pre-existing journal must be outside every Git
worktree, with no symlink at any path component. Files must be regular, single-link,
0600; journal must be 0700. Custody is current OS uid or root. Ancestors must be
trusted/non-writable by group/other (root-owned sticky temp ancestor is allowed
for isolated fixtures). Deploy approval/key files under dedicated 0700 directories.
Ownership and custody are an OS/deployment boundary, NOT proof of a human identity.

## Journal And Limits

Atomic directory lock; exclusive no-follow 0600 reservation writes, file fsync,
then parent directory fsync. Slots bind grant ID plus the complete command context,
approval hash and epoch. Command and outbound IDs are blocked across all grants.
Every existing slot consumes quota, including malformed/empty files; changing
signature or epoch for the same grant ID never refreshes budget. No refunds,
retries, auto-repair, lock stealing, root creation, arm or rearm API exists.
Unknown persistence errors retain the lock. Process death leaves either burned
reservations or a lock that fails closed (also blocks outstanding permit claims).
Expiry is checked after persistence and again immediately before the callback.
All reservations remain UNKNOWN_RESULT,
even callback success: only the transport/domain can attest delivery, and this
layer must never convert callback success into permission to resend.

DB rollback cannot restore budget: the DB is not consulted. A monotonic deadline
also bounds in-process permit lifetime. This is NOT protection against a root or
same-uid attacker, deletion of journal entries, a fully restored host snapshot,
wall-clock rollback across processes or rollback of deployment configuration.
An entire-host restore can preserve inode/device/owner, approval, epoch and clock;
this module CANNOT prove such a restore did not happen. After any host restore or
loss/uncertainty, an independently held deployment authority MUST revoke/rotate
the external epoch and refuse the old epoch/grant before starting the process.
Merely setting a string in local config does not prove external freshness. The
application must not administer that authority through JWT/settings. Durable
storage with real fsync semantics and exclusive journal custody are prerequisites.

Tests use only generated ephemeral keys and OS temp fixtures. They are not owner
approval, provider evidence or permission to activate anything.
