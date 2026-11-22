# Transactional approved transport (prepared, not activated)

`WhatsappTransactionalCommandHandler.execute(command: CommandRecord)` accepts only
`WHATSAPP_SEND_TRANSACTIONAL`. It resolves the existing SecureCommand attempt,
approval, NotificationIntent and WhatsappOutboundMessage from Prisma. It creates
no outbox, command, intent or payment. Module registration belongs to the lead.

The approved domain payload is sorted-key JSON hashed with SHA-256, containing
exactly: `accountId`, `bodyHash`, `conversationId`, `notificationFactHash`,
`notificationIntentId`, `outboundMessageId`, `purpose`, `recipientIdentityHash`,
`usage`. Recipient hashing uses the exact persisted phone. The fact hash binds
canonical document source/version and commercial facts to the human approval.

The external authorization context additionally binds `documentHash` (null for
text), `executionVersion` and `claimOwnerHash`; these execution-only fields do
not change the domain payload. Only `runOnce(context, callback(permit))` issues
the opaque, one-shot permit consumed by `sendApproved(input, permit)`.

QR transport snapshots scalars, document metadata and private Buffer bytes before
awaiting. It retains the existing receive-only configuration gate and does not
enable the legacy provider or test-send APIs. It uses the already-connected
socket, verified account hashes and existing ownership fence. No URL is fetched.

Within that fence a transaction locks the active approval before the command
(matching canonical revocation order), then outbound and intent. It re-reads the
authorities through that transaction and compares the original execution version
and owner, latest attempt, approval, intent, body, recipient and account. Locks
remain held through the provider attempt. Global channel/requested policy is
checked again before consuming the external permit. Final synchronous checks
include socket/fence and command, attempt, approval and intent expirations.

Before consuming that permit, QR lazily resolves the canonical document service
and calls `assertCurrentForIntent(intent, tx)` using the same locked transaction.
That authority must lock/revalidate the document or operational notification
source; missing authority or stale/reopened/cancelled source blocks before I/O.
Source locks remain held until the socket attempt settles. Rendering alone is
not accepted as current business-state evidence.

QR also locks the provider-account row before its authoritative re-read and
lazily invokes `policy.assertExecutionState(input, tx)` after the source check.
This final authority locks and revalidates global/requested channel state,
conversation/handoff and canonical consent, including their approved snapshots.
No final policy authority means no send; the earlier policy evaluation is not
accepted as a substitute for the transaction-bound check.

Missing provider acknowledgement, timeout, provider error, or a transaction/fence
commit error after provider invocation yields non-retryable `UNKNOWN_RESULT`.
The handler persists/audits the outbound result atomically and throws
`UnknownCommandResultError` for ambiguity, including result-persistence failure.
No blind retry is introduced; NotificationIntent reconciliation remains canonical.

`getVerifiedTransactionalAccountId()` is internal read-only readiness: DB ID or
null, never raw account identity. It does not connect or renew ownership.

All tests here use mocks, not a network or database. Lock ordering and competing
claim/revocation scenarios are unit models, not PostgreSQL concurrency evidence.
No runtime activation, environment change, migration, commit or real send occurs.
