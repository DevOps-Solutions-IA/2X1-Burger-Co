import { ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NotificationIntent, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuditService } from '../../audit/audit.service';
import { NotificationOutboxService } from '../../notifications/notification-outbox.service';
import { SecureCommandService } from '../../secure-command/secure-command.service';
import { UnknownCommandResultError } from '../../secure-command/secure-command.errors';
import type { CommandRecord, CommandHandlerResult } from '../../secure-command/secure-command.types';
import { CommandRedactionService } from '../../secure-command/command-redaction.service';
import { SofiaWhatsappQrGatewayService } from '../../sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-gateway.service';
import { WhatsappChannelPolicyService } from '../../whatsapp-control-plane/channel-policy/whatsapp-channel-policy.service';
import { WhatsappTransactionalAuthorizationService } from '../transactional-authorization';
import { WhatsappClosingGroupService } from '../whatsapp-closing-group.service';
import { CASH_CLOSE_GROUP_BODY, WhatsappCashCloseSourceService } from '../transactional-documents/whatsapp-cash-close-source.service';
import { assertTransactionalChannelRequested } from './transactional-send.gates';
import { sha256 } from './transactional-send.types';
import { CASH_CLOSE_GROUP_AGGREGATE, CASH_CLOSE_GROUP_SCOPE, CASH_CLOSE_GROUP_TARGET, cashCloseGroupFacts,
  cashCloseGroupCommandPayload, cashCloseGroupFactsSchema } from './whatsapp-cash-close-group.contract';
import type { TransactionalDocumentRequestResult } from '../transactional-documents/whatsapp-transactional-document-producer.service';

const actor = { actorId: 'notification-outbox', actorType: 'SYSTEM' as const, roles: ['system'] };
const TTL_MS = 900_000;
const result = (status: TransactionalDocumentRequestResult['status'], reasonCode: string, notificationIntentId: string | null = null): TransactionalDocumentRequestResult => ({status, reasonCode, notificationIntentId, sent:false});

@Injectable()
export class WhatsappCashCloseGroupService {
  private readonly workerIdentity = `cash-close-group:${randomUUID()}`;
  constructor(private readonly prisma: PrismaService, private readonly config: ConfigService,
    private readonly audit: AuditService, private readonly outbox: NotificationOutboxService,
    private readonly commands: SecureCommandService, private readonly qr: SofiaWhatsappQrGatewayService,
    private readonly channel: WhatsappChannelPolicyService, private readonly groups: WhatsappClosingGroupService,
    private readonly authorization: WhatsappTransactionalAuthorizationService, private readonly documents: WhatsappCashCloseSourceService) {}

  async readiness() {
    try {
      const gate = await this.channel.runtimeGate();
      if (!gate.allowed) return { ready: false as const, reason: gate.reason };
      const accountId = await this.qr.getVerifiedTransactionalAccountId();
      if (!accountId) return { ready: false as const, reason: 'WHATSAPP_VERIFIED_BINDING_REQUIRED' };
      const group = await this.groups.currentSelectionForDispatch();
      if (!group.selection) return { ready: false as const, reason: group.reason };
      const account = await this.prisma.whatsappProviderAccount.findUnique({where:{id:accountId}, select:{externalAccountHash:true}});
      if (account?.externalAccountHash !== group.selection.accountHash) return { ready: false as const, reason:'CASH_CLOSE_GROUP_MEMBERSHIP_REQUIRED' };
      const evidence = await this.authorization.inspectGroupRecipient(accountId,group.selection.groupHash);
      if (!evidence.allowed) return { ready: false as const, reason: evidence.blockers[0] ?? 'OWNER_AUTHORIZATION_EVIDENCE_REQUIRED' };
      if (this.config.get<boolean>('NOTIFICATION_OUTBOX_WORKER_ENABLED') !== true) return { ready: false as const, reason:'NOTIFICATION_OUTBOX_WORKER_DISABLED' };
      return { ready:true as const, accountId, selection:group.selection };
    } catch { return {ready:false as const, reason:'WHATSAPP_ACTIVATION_STATE_UNAVAILABLE'}; }
  }

  private identity(cashSessionId: string) {
    return {aggregateType:CASH_CLOSE_GROUP_AGGREGATE,sourceEventId:`cash-close:${cashSessionId}`,channel:'WHATSAPP' as const,purpose:'SERVICE' as const};
  }

  /** Never reconstruct a missing historical intent after commit, or retarget a saved closure. */
  async enqueue(cashSessionId: string, _actorId: string): Promise<TransactionalDocumentRequestResult> {
    const existing=await this.prisma.notificationIntent.findUnique({where:{aggregateType_sourceEventId_channel_purpose:this.identity(cashSessionId)}});
    if (!existing) return result('BLOCKED','CASH_CLOSE_ATOMIC_CAPTURE_REQUIRED');
    if (existing.status==='SUPPRESSED') return result('BLOCKED',existing.policyReason??'CASH_CLOSE_GROUP_REQUEST_UNAVAILABLE',existing.id);
    return result(existing.status==='UNKNOWN_RESULT'?'UNKNOWN_RESULT':'ALREADY_REQUESTED',existing.status==='UNKNOWN_RESULT'?'NOTIFICATION_RECONCILIATION_REQUIRED':'NOTIFICATION_ALREADY_REQUESTED',existing.id);
  }

  /** Financial transaction only: capture intent and immutable destination before commit.
   * No network, no provider calls, no grant consumption, no worker dependency.
   * An actual persistence failure propagates so the financial transaction rolls back.
   */
  async captureAtClose(cashSessionId:string, actorId:string, tx:Prisma.TransactionClient):Promise<TransactionalDocumentRequestResult> {
    const existing=await tx.notificationIntent.findUnique({where:{aggregateType_sourceEventId_channel_purpose:this.identity(cashSessionId)}});
    if(existing) return result(existing.status==='SUPPRESSED'?'BLOCKED':existing.status==='UNKNOWN_RESULT'?'UNKNOWN_RESULT':'ALREADY_REQUESTED',existing.policyReason??'NOTIFICATION_ALREADY_REQUESTED',existing.id);
    // Serialize with configuration changes. Only persisted settings are read here.
    await tx.$queryRaw`SELECT key FROM settings WHERE key IN ('WHATSAPP_CLOSING_GROUP_SELECTION_V1','whatsapp.channel.v1','whatsapp.control-plane.v1') ORDER BY key FOR SHARE`;
    try { await assertTransactionalChannelRequested(tx,'cashClose'); }
    catch(error) { if(error instanceof ForbiddenException) return result('BLOCKED','WHATSAPP_TRANSACTIONAL_CHANNEL_BLOCKED'); throw error; }
    const source=await this.documents.describe(cashSessionId,tx);
    const now=new Date();
    if(Date.parse(source.closedAt)>now.getTime()||Date.parse(source.closedAt)+TTL_MS<=now.getTime()) throw Error('CASH_CLOSE_SOURCE_NOT_RECENT');
    const selection=await this.groups.selectionForCashClose(tx);
    const account=selection?await tx.whatsappProviderAccount.findUnique({where:{provider_externalAccountHash:{provider:'qr_gateway',externalAccountHash:selection.accountHash}},select:{id:true,status:true,lastVerifiedAt:true}}):null;
    const reason=!selection?'CASH_CLOSE_GROUP_SELECTION_REQUIRED':!account||account.status!=='VERIFIED_RECEIVE_ONLY'||!account.lastVerifiedAt?'WHATSAPP_VERIFIED_BINDING_REQUIRED':null;
    const eligible=selection&&account&&!reason;
    const facts=eligible?cashCloseGroupFactsSchema.parse({schemaVersion:1,usage:'cashClose',source,selection,accountId:account.id,body:CASH_CLOSE_GROUP_BODY}):{schemaVersion:1,usage:'cashClose',source,reason};
    const intent=await this.outbox.enqueue({...this.identity(cashSessionId),eventType:'CASH_CLOSE',aggregateId:cashSessionId,aggregateVersion:eligible?selection.revision:0,policyOutcome:eligible?'ALLOWED':'SUPPRESSED',policyReason:reason,factEnvelope:facts,expiresAt:new Date(Date.parse(source.closedAt)+TTL_MS)},now,tx);
    await this.audit.log({actorId,action:eligible?'WHATSAPP_CASH_CLOSE_GROUP_REQUESTED':'WHATSAPP_CASH_CLOSE_GROUP_SUPPRESSED',module:'whatsapp-channel',entity:'cash_session',entityId:cashSessionId,result:eligible?'SUCCESS':'BLOCKED',reasonCode:reason,metadata:{intentId:intent.id,groupHash:eligible?selection.groupHash:null}},tx);
    return eligible?result('APPROVAL_PENDING','NOTIFICATION_APPROVAL_REQUIRED',intent.id):result('BLOCKED',reason??'CASH_CLOSE_GROUP_REQUEST_UNAVAILABLE',intent.id);
  }

  /** Existing worker calls this explicitly. It does not consume individual intents. */
  async drainOnce(now = new Date()) {
    const pending = await this.prisma.notificationIntent.findMany({where:{aggregateType:CASH_CLOSE_GROUP_AGGREGATE,
      status:{in:['PENDING','COMMAND_PENDING','DISPATCHED']}},orderBy:{createdAt:'asc'},take:25});
    for(const intent of pending) {
      try { await this.advance(intent,now); } catch { /* durable state remains for reconciliation; never retry provider directly */ }
    }
  }

  private async advance(intent: NotificationIntent, now: Date) {
    const facts = cashCloseGroupFacts(intent);
    if (!intent.expiresAt) return;
    if (intent.status === 'PENDING') {
      if (intent.expiresAt <= now) return this.settle(intent,'EXPIRED','CASH_CLOSE_GROUP_EXPIRED');
      const ready = await this.readiness();
      if (!ready.ready || ready.accountId !== facts.accountId || ready.selection.groupHash !== facts.selection.groupHash
        || ready.selection.revision !== facts.selection.revision || ready.selection.accountHash !== facts.selection.accountHash) return;
      await assertTransactionalChannelRequested(this.prisma,'cashClose');
      const view = await this.commands.receive({commandType:'WHATSAPP_SEND_TRANSACTIONAL',idempotencyKey:`cash-close-group:${intent.id}`,
        target:{type:CASH_CLOSE_GROUP_TARGET,id:intent.id,expectedVersion:String(facts.selection.revision)},payload:cashCloseGroupCommandPayload(intent),
        expiresAt:new Date(Math.min(intent.expiresAt.getTime(),now.getTime()+300_000)),actor,source:'notification_outbox',scope:CASH_CLOSE_GROUP_SCOPE});
      await this.prisma.notificationIntent.updateMany({where:{id:intent.id,status:'PENDING',version:intent.version,secureCommandId:null},
        data:{status:'COMMAND_PENDING',secureCommandId:view.command.id,version:{increment:1}}});
      return;
    }
    if (!intent.secureCommandId) return this.settle(intent,'UNKNOWN_RESULT','CASH_CLOSE_COMMAND_BINDING_MISSING');
    const command = await this.prisma.sofiaCommand.findUnique({where:{id:intent.secureCommandId},include:{result:true}});
    if (!command || command.targetType!==CASH_CLOSE_GROUP_TARGET || command.targetId!==intent.id) return this.settle(intent,'UNKNOWN_RESULT','CASH_CLOSE_COMMAND_BINDING_MISSING');
    if (command.status==='SUCCEEDED') return intent.status==='DISPATCHED' && command.result?.resultCode==='WHATSAPP_SENT'
      ? this.settle(intent,'SUCCEEDED',null) : this.settle(intent,'UNKNOWN_RESULT','CASH_CLOSE_RESULT_BINDING_INVALID');
    if (command.status==='FAILED' || command.status==='REJECTED' || command.status==='EXPIRED') return this.settle(intent,
      intent.status==='DISPATCHED' || command.failureClass==='UNKNOWN_RESULT' ? 'UNKNOWN_RESULT':'FAILED','CASH_CLOSE_COMMAND_TERMINAL');
    if (intent.expiresAt<=now || command.expiresAt<=now) return this.settle(intent,
      intent.status==='DISPATCHED' || command.claimedAt || ['CLAIMED','EXECUTING'].includes(command.status)?'UNKNOWN_RESULT':'EXPIRED','CASH_CLOSE_GROUP_EXPIRED');
    if (intent.status==='COMMAND_PENDING' && command.status==='APPROVED') {
      await this.commands.execute({commandId:command.id,actor,claimOwner:this.workerIdentity,leaseSeconds:60});
    } else if (intent.status==='COMMAND_PENDING' && ['CLAIMED','EXECUTING'].includes(command.status)
      && command.leaseExpiresAt && command.leaseExpiresAt<=now) {
      // Existing command recovery must settle an expired claim as unknown; no new command/slot.
      return this.settle(intent,'UNKNOWN_RESULT','CASH_CLOSE_COMMAND_LEASE_EXPIRED');
    }
  }

  private async settle(intent: NotificationIntent, status: 'SUCCEEDED'|'FAILED'|'UNKNOWN_RESULT'|'EXPIRED', code:string|null) {
    await this.prisma.$transaction(async tx=>{
      const updated=await tx.notificationIntent.updateMany({where:{id:intent.id,version:intent.version,status:intent.status},
        data:{status,lastErrorCode:code,completedAt:new Date(),version:{increment:1}}});
      if(updated.count===1) await this.audit.log({action:`WHATSAPP_CASH_CLOSE_GROUP_${status}`,module:'whatsapp-channel',entity:'notification_intent',entityId:intent.id,
        actorType:'SYSTEM',result:status==='SUCCEEDED'?'SUCCESS':'FAILED',reasonCode:code},tx);
    });
  }

  /** SecureCommand registry only. V4 signature and the gateway's final I/O fence remain mandatory. */
  async execute(command: CommandRecord): Promise<CommandHandlerResult> {
    if(command.commandType!=='WHATSAPP_SEND_TRANSACTIONAL'||command.scope!==CASH_CLOSE_GROUP_SCOPE||command.targetType!==CASH_CLOSE_GROUP_TARGET
      ||command.status!=='EXECUTING'||!command.targetId||!command.claimOwnerHash) throw Error('CASH_CLOSE_COMMAND_INVALID');
    const intent=await this.prisma.notificationIntent.findUnique({where:{id:command.targetId}});
    if(!intent || intent.status!=='COMMAND_PENDING' || intent.secureCommandId!==command.id || !intent.expiresAt || intent.expiresAt<=new Date()) throw Error('CASH_CLOSE_GROUP_INTENT_INVALID');
    const facts=cashCloseGroupFacts(intent);
    const payloadHash=new CommandRedactionService().payloadHash(cashCloseGroupCommandPayload(intent));
    if(payloadHash!==command.payloadHash || command.expectedVersion!==String(facts.selection.revision)) throw Error('CASH_CLOSE_COMMAND_BINDING_INVALID');
    const document=await this.documents.render(facts.source);
    const context={commandId:command.id,outboundMessageId:intent.id,usage:'cashClose' as const,accountId:facts.accountId,
      recipientIdentityHash:facts.selection.groupHash,bodyHash:sha256(facts.body),payloadHash,documentHash:document.sha256,
      executionVersion:command.version,claimOwnerHash:command.claimOwnerHash};
    return this.authorization.runOnce(context,async permit=>{
      const sent=await this.qr.sendApprovedCashClose({commandId:command.id,intentId:intent.id,groupHash:facts.selection.groupHash,document},permit);
      if(sent.unknownResult) throw new UnknownCommandResultError('WHATSAPP_UNKNOWN_RESULT');
      return {resultCode:sent.code,payload:{notificationIntentId:intent.id,providerMessageId:sent.providerMessageId,
        acceptedAt:sent.acceptedAt?.toISOString()??null,unknownResult:false,retryable:false},domainReferenceIds:[intent.id]};
    });
  }
}
