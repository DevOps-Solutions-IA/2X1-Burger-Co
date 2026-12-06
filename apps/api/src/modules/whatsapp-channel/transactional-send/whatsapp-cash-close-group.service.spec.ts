import type { NotificationIntent } from '@prisma/client';
import type { CommandRecord } from '../../secure-command/secure-command.types';
import { CommandRedactionService } from '../../secure-command/command-redaction.service';
import { deterministicNotificationHash } from '../../notifications/domain';
import { CASH_CLOSE_GROUP_BODY } from '../transactional-documents/whatsapp-cash-close-source.service';
import { CASH_CLOSE_GROUP_AGGREGATE, CASH_CLOSE_GROUP_SCOPE, CASH_CLOSE_GROUP_TARGET, cashCloseGroupFacts, cashCloseGroupCommandPayload } from './whatsapp-cash-close-group.contract';
import { WhatsappCashCloseGroupService } from './whatsapp-cash-close-group.service';
import { sha256 } from './transactional-send.types';

function harness() {
  const now = new Date(); const future = new Date(now.getTime()+60_000);
  const source={cashSessionId:'cash-fixture',snapshotId:'cash-close-cash-fixture',closedAt:now.toISOString(),snapshotHash:sha256('snapshot')};
  const selection={revision:1,groupHash:sha256('group'),accountHash:sha256('account')};
  const facts={schemaVersion:1,usage:'cashClose',source,selection,accountId:'account-1',body:CASH_CLOSE_GROUP_BODY};
  const intent={id:'intent-1',aggregateType:CASH_CLOSE_GROUP_AGGREGATE,eventType:'CASH_CLOSE',aggregateId:source.cashSessionId,
    aggregateVersion:selection.revision,sourceEventId:`cash-close:${source.cashSessionId}`,channel:'WHATSAPP',purpose:'SERVICE',policyOutcome:'ALLOWED',
    customerId:null,conversationId:null,outboundMessageId:null,consentVersion:null,handoffVersion:null,expiresAt:future,
    factEnvelope:facts,factHash:deterministicNotificationHash(facts),status:'PENDING',secureCommandId:null,version:0} as unknown as NotificationIntent;
  const command={id:'command-1',commandType:'WHATSAPP_SEND_TRANSACTIONAL',scope:CASH_CLOSE_GROUP_SCOPE,targetType:CASH_CLOSE_GROUP_TARGET,
    targetId:intent.id,expectedVersion:'1',payloadHash:new CommandRedactionService().payloadHash(cashCloseGroupCommandPayload(intent)),
    status:'APPROVED',claimOwnerHash:sha256('owner'),version:4,expiresAt:future,leaseExpiresAt:future,claimedAt:null};
  const settings=[{key:'whatsapp.channel.v1',value:{schemaVersion:1,revision:1,enabled:true,paused:false}},
    {key:'whatsapp.control-plane.v1',value:{schemaVersion:1,revision:1,requested:{invoice:false,paymentReceipt:false,orderReady:false,deliveryDispatch:false,cashClose:true,sofia:false}}}];
  const prisma={notificationIntent:{findUnique:jest.fn().mockResolvedValue(null),findMany:jest.fn().mockResolvedValue([intent]),updateMany:jest.fn().mockResolvedValue({count:1})},
    sofiaCommand:{findUnique:jest.fn().mockResolvedValue(command)},whatsappProviderAccount:{findUnique:jest.fn().mockResolvedValue({externalAccountHash:selection.accountHash,id:facts.accountId,status:'VERIFIED_RECEIVE_ONLY',lastVerifiedAt:now})},
    setting:{findMany:jest.fn().mockResolvedValue(settings)},$queryRaw:jest.fn().mockResolvedValue([]),$transaction:jest.fn()};
  prisma.$transaction.mockImplementation(async cb=>cb(prisma));
  const config={get:jest.fn().mockReturnValue(true)},audit={log:jest.fn().mockResolvedValue({})};
  const outbox={enqueue:jest.fn().mockResolvedValue(intent)};
  const commands={receive:jest.fn().mockResolvedValue({command}),execute:jest.fn().mockResolvedValue({})};
  const qr={getVerifiedTransactionalAccountId:jest.fn().mockResolvedValue(facts.accountId),sendApprovedCashClose:jest.fn().mockResolvedValue({code:'WHATSAPP_SENT',unknownResult:false,providerMessageId:'fixture-id',acceptedAt:now})};
  const channel={runtimeGate:jest.fn().mockResolvedValue({allowed:true})};
  const groups={selectionForCashClose:jest.fn().mockResolvedValue(selection),currentSelectionForDispatch:jest.fn().mockResolvedValue({selection,reason:'READY'})};
  const authorization={inspectGroupRecipient:jest.fn().mockResolvedValue({allowed:true,blockers:[]}),runOnce:jest.fn(async (_ctx,cb)=>cb({}))};
  const bytes=Buffer.from('%PDF-fixture');const document={bytes,fileName:'cierre-cash-fixture.pdf',sha256:sha256(bytes)};
  const documents={describe:jest.fn().mockResolvedValue(source),render:jest.fn().mockResolvedValue(document)};
  const service=new WhatsappCashCloseGroupService(prisma as never,config as never,audit as never,outbox as never,commands as never,qr as never,channel as never,groups as never,authorization as never,documents as never);
  return {service,now,source,selection,facts,intent,command,prisma,config,audit,outbox,commands,qr,channel,groups,authorization,documents,document};
}

describe('cash close group orchestration (fixture only, no provider calls)',()=>{
  it('enqueues a canonical recent closure with no CRM conversation and atomic audit',async()=>{
    const h=harness();await expect(h.service.captureAtClose(h.source.cashSessionId,'operator',h.prisma as never)).resolves.toMatchObject({status:'APPROVAL_PENDING',sent:false});
    expect(h.outbox.enqueue).toHaveBeenCalledWith(expect.objectContaining({aggregateType:CASH_CLOSE_GROUP_AGGREGATE,factEnvelope:h.facts,policyOutcome:'ALLOWED'}),expect.any(Date),h.prisma);
    expect(h.audit.log).toHaveBeenCalledWith(expect.objectContaining({action:'WHATSAPP_CASH_CLOSE_GROUP_REQUESTED'}),h.prisma);
    expect(h.qr.sendApprovedCashClose).not.toHaveBeenCalled();
  });
  it.each(['socket','group','grant','worker'] as const)('blocks dispatch readiness for %s',async kind=>{
    const h=harness();if(kind==='socket')h.qr.getVerifiedTransactionalAccountId.mockResolvedValue(null);
    if(kind==='group')h.groups.currentSelectionForDispatch.mockResolvedValue({selection:null,reason:'CASH_CLOSE_GROUP_SELECTION_REQUIRED'});
    if(kind==='grant')h.authorization.inspectGroupRecipient.mockResolvedValue({allowed:false,blockers:['TRANSACTIONAL_GROUP_BINDING_INVALID']});
    if(kind==='worker')h.config.get.mockReturnValue(false);
    expect((await h.service.readiness()).ready).toBe(false);
    await h.service.drainOnce(h.now);expect(h.commands.receive).not.toHaveBeenCalled();
  });
  it('captures while disconnected with no live lookup or grant consumption',async()=>{
    const h=harness();h.qr.getVerifiedTransactionalAccountId.mockResolvedValue(null);h.config.get.mockReturnValue(false);
    await expect(h.service.captureAtClose(h.source.cashSessionId,'operator',h.prisma as never)).resolves.toMatchObject({status:'APPROVAL_PENDING'});
    expect(h.qr.getVerifiedTransactionalAccountId).not.toHaveBeenCalled();expect(h.authorization.inspectGroupRecipient).not.toHaveBeenCalled();
  });
  it('records suppression without a selected group and never invents a recipient',async()=>{
    const h=harness();h.groups.selectionForCashClose.mockResolvedValue(null);
    await expect(h.service.captureAtClose(h.source.cashSessionId,'operator',h.prisma as never)).resolves.toMatchObject({status:'BLOCKED',reasonCode:'CASH_CLOSE_GROUP_SELECTION_REQUIRED'});
    expect(h.outbox.enqueue).toHaveBeenCalledWith(expect.objectContaining({policyOutcome:'SUPPRESSED',aggregateVersion:0}),expect.any(Date),h.prisma);
  });
  it('propagates actual persistence faults and blocks historical reconstruction',async()=>{
    const h=harness();h.outbox.enqueue.mockRejectedValue(Error('database failure'));
    await expect(h.service.captureAtClose(h.source.cashSessionId,'operator',h.prisma as never)).rejects.toThrow('database failure');
    await expect(h.service.enqueue(h.source.cashSessionId,'operator')).resolves.toMatchObject({status:'BLOCKED',reasonCode:'CASH_CLOSE_ATOMIC_CAPTURE_REQUIRED'});
  });
  it('does not re-enqueue an uncertain result',async()=>{
    const h=harness();h.prisma.notificationIntent.findUnique.mockResolvedValue({...h.intent,status:'UNKNOWN_RESULT'});
    await expect(h.service.enqueue(h.source.cashSessionId,'operator')).resolves.toMatchObject({status:'UNKNOWN_RESULT',sent:false});
    expect(h.outbox.enqueue).not.toHaveBeenCalled();
  });
  it('registers the secure command once, separately from individual outbound',async()=>{
    const h=harness();await h.service.drainOnce(h.now);
    expect(h.commands.receive).toHaveBeenCalledWith(expect.objectContaining({scope:CASH_CLOSE_GROUP_SCOPE,target:{type:CASH_CLOSE_GROUP_TARGET,id:h.intent.id,expectedVersion:'1'},payload:cashCloseGroupCommandPayload(h.intent)}));
    expect(h.prisma.notificationIntent.updateMany).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({status:'COMMAND_PENDING',secureCommandId:h.command.id})}));
    expect(h.commands.execute).not.toHaveBeenCalled();
  });
  it('does not send without approval and dispatches only the bound approved command',async()=>{
    const h=harness();Object.assign(h.intent,{status:'COMMAND_PENDING',secureCommandId:h.command.id});
    h.command.status='APPROVAL_REQUIRED';await h.service.drainOnce(h.now);expect(h.commands.execute).not.toHaveBeenCalled();
    h.command.status='APPROVED';await h.service.drainOnce(h.now);expect(h.commands.execute).toHaveBeenCalledWith(expect.objectContaining({commandId:h.command.id}));
  });
  it('settles an expired executing lease as unknown and never invokes the provider again',async()=>{
    const h=harness();Object.assign(h.intent,{status:'COMMAND_PENDING',secureCommandId:h.command.id});h.command.status='EXECUTING';h.command.leaseExpiresAt=new Date(0);
    await h.service.drainOnce(h.now);expect(h.commands.execute).not.toHaveBeenCalled();expect(h.prisma.notificationIntent.updateMany).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({status:'UNKNOWN_RESULT'})}));
  });
  it('binds canonical PDF hash and destination to execution and rejects tampered facts',async()=>{
    const h=harness();Object.assign(h.intent,{status:'COMMAND_PENDING',secureCommandId:h.command.id});h.command.status='EXECUTING';h.prisma.notificationIntent.findUnique.mockResolvedValue(h.intent);
    await expect(h.service.execute(h.command as unknown as CommandRecord)).resolves.toMatchObject({resultCode:'WHATSAPP_SENT'});
    expect(h.authorization.runOnce).toHaveBeenCalledWith(expect.objectContaining({usage:'cashClose',recipientIdentityHash:h.selection.groupHash,documentHash:h.document.sha256}),expect.any(Function));
    expect(h.qr.sendApprovedCashClose).toHaveBeenCalledTimes(1);
    h.facts.selection.groupHash=sha256('foreign-group');expect(()=>cashCloseGroupFacts(h.intent)).toThrow();
    await expect(h.service.execute(h.command as unknown as CommandRecord)).rejects.toThrow();expect(h.qr.sendApprovedCashClose).toHaveBeenCalledTimes(1);
  });
});
