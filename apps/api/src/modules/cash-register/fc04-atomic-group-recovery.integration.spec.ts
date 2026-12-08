import type { INestApplication } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { closeTestApp, createTestApp } from '../../tests/helpers/test-app';
import { resetDatabase } from '../../tests/helpers/test-data';
import { createGlobalAdjustmentFixture, useGlobalAdjustmentTestDatabase } from '../../tests/helpers/global-adjustment.fixture';
import { AutomaticNoticeService } from '../whatsapp-channel/automatic-notices/automatic-notice.service';
import { CashRegisterService } from './cash-register.service';
import { WhatsappCashCloseGroupService } from '../whatsapp-channel/transactional-send/whatsapp-cash-close-group.service';
import { WhatsappTransactionalRuntimeGate } from '../whatsapp-channel/whatsapp-transactional-runtime-gate.service';
import { SecureCommandService } from '../secure-command/secure-command.service';
import { PrismaCommandRepository } from '../secure-command/persistence/prisma-command.repository';
import { sha256 } from '../whatsapp-channel/transactional-send/transactional-send.types';
import { cashCloseGroupFacts } from '../whatsapp-channel/transactional-send/whatsapp-cash-close-group.contract';
import { SofiaWhatsappQrGatewayService } from '../sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-gateway.service';

const groupJid='120363000000001@g.us';const groupHash=sha256(groupJid);const accountHash=sha256('fixture-account');
const selection={revision:1,groupHash,accountHash};
const where=(id:string)=>({aggregateType:'CASH_CLOSE_GROUP',aggregateId:id});
describe('FC04 durable cash notification recovery (real isolated PostgreSQL, no provider I/O)',()=>{
 let app:INestApplication;let db:PrismaService;
 async function boot(){const t=await createTestApp();app=t.app;db=t.prisma;const [row]=await db.$queryRaw<Array<{name:string}>>`SELECT current_database() AS name`;expect(row?.name).toBe('pos_global_adjustment_fc04_atomic_recovery_test');}
 beforeAll(async()=>{expect(useGlobalAdjustmentTestDatabase()).toBe('pos_global_adjustment_fc04_atomic_recovery_test');await boot();});
 afterAll(async()=>closeTestApp(app));afterEach(()=>jest.restoreAllMocks());
 beforeEach(async()=>resetDatabase(db));
 async function fixture(selected=true){const f=await createGlobalAdjustmentFixture(db);const account=await db.whatsappProviderAccount.create({data:{provider:'qr_gateway',externalAccountHash:accountHash,businessIdentityHash:sha256('business'),sessionOwnerHash:sha256('session'),status:'VERIFIED_RECEIVE_ONLY',lastVerifiedAt:new Date()}});
  await db.setting.createMany({data:[{key:'whatsapp.channel.v1',value:{schemaVersion:1,revision:1,enabled:true,paused:false},category:'whatsapp',isPublic:false},{key:'whatsapp.control-plane.v1',value:{schemaVersion:1,revision:1,requested:{invoice:false,paymentReceipt:false,orderReady:false,deliveryDispatch:false,cashClose:true,sofia:false}},category:'whatsapp',isPublic:false},...(selected?[{key:'WHATSAPP_CLOSING_GROUP_SELECTION_V1',value:{schemaVersion:1,...selection,groupJid,groupLabel:'Fixture group',selectedAt:new Date().toISOString()},category:'whatsapp',isPublic:false}]:[])]});return {...f,account};}
 function worker(accountId:string){const s=app.get(WhatsappCashCloseGroupService);jest.spyOn(s,'readiness').mockResolvedValue({ready:true,accountId,selection});jest.spyOn(app.get(WhatsappTransactionalRuntimeGate),'assertAllowed').mockResolvedValue(undefined);return s;}
 // Exercise the historical capture contract with an explicit fixture hook.
 // The current close entry point uses FC05 and does not create V4 requests.
 async function closeV4(actorId: string) {
  const legacy = app.get(WhatsappCashCloseGroupService);
  jest.spyOn(app.get(AutomaticNoticeService), 'captureClosure').mockImplementationOnce(async (tx, session, actor) => {
    const result = await legacy.captureAtClose(session.id, actor, tx);
    return { status: result.status, reason: result.reasonCode, key: result.notificationIntentId ?? 'legacy-test',
      sourceId: session.id, event: 'CASH_CLOSE', occurredAt: session.closedAt!, acceptedAt: null, deliveredAt: null };
  });
  return app.get(CashRegisterService).close({ actualAmount: 100000 }, actorId);
 }
 it('rolls back close, snapshot and intent if the actual PostgreSQL transaction connection is terminated',async()=>{
  const f=await fixture();const group=app.get(WhatsappCashCloseGroupService);const original=group.captureAtClose.bind(group);
  const spy=jest.spyOn(group,'captureAtClose').mockImplementationOnce(async(id,actor,tx:Prisma.TransactionClient)=>{const result=await original(id,actor,tx);const [backend]=await tx.$queryRaw<Array<{pid:number;name:string}>>`SELECT pg_backend_pid() AS pid,current_database() AS name`;expect(backend?.name).toBe('pos_global_adjustment_fc04_atomic_recovery_test');const [killed]=await db.$queryRaw<Array<{ok:boolean}>>`SELECT pg_terminate_backend(pid) AS ok FROM pg_stat_activity WHERE pid=${backend!.pid} AND datname='pos_global_adjustment_fc04_atomic_recovery_test' AND pid<>pg_backend_pid()`;expect(killed?.ok).toBe(true);return result;});
  await expect(closeV4(f.actor.sub)).rejects.toThrow();spy.mockRestore();expect((await db.cashSession.findUniqueOrThrow({where:{id:f.cashSession.id}})).status).toBe('OPEN');expect(await db.reportSnapshot.count()).toBe(0);expect(await db.cashMovement.count({where:{cashSessionId:f.cashSession.id,type:'CLOSING'}})).toBe(0);expect(await db.notificationIntent.count({where:where(f.cashSession.id)})).toBe(0);
  const closed=await closeV4(f.actor.sub);expect(closed.status).toBe('CLOSED');expect(closed.notifications.whatsapp.status).toBe('APPROVAL_PENDING');expect(await db.notificationIntent.count({where:where(f.cashSession.id)})).toBe(1);expect(await db.cashMovement.count({where:{cashSessionId:f.cashSession.id,type:'CLOSING'}})).toBe(1);
 });
 it('retains pending intent across a fresh Nest/DB lifecycle and relinks the same command after interruption',async()=>{
  const f=await fixture();const old=app.get(WhatsappCashCloseGroupService);const live=jest.spyOn(old,'readiness');const c=await closeV4(f.actor.sub);expect(live).not.toHaveBeenCalled();expect(c.notifications.whatsapp.status).toBe('APPROVAL_PENDING');const before=await db.notificationIntent.findFirstOrThrow({where:where(f.cashSession.id)});expect(cashCloseGroupFacts(before).selection).toEqual(selection);expect(before.status).toBe('PENDING');await closeTestApp(app);jest.restoreAllMocks();await boot();
  const s=worker(f.account.id);const commands=app.get(SecureCommandService);const original=commands.receive.bind(commands);const cut=jest.spyOn(commands,'receive').mockImplementationOnce(async input=>{await original(input);throw Error('INDUCED_AFTER_COMMAND_COMMIT');});await s.drainOnce();expect((await db.notificationIntent.findUniqueOrThrow({where:{id:before.id}})).status).toBe('PENDING');const first=await db.sofiaCommand.findFirstOrThrow({where:{targetId:before.id}});cut.mockRestore();await closeTestApp(app);jest.restoreAllMocks();await boot();const resumed=worker(f.account.id);const send=jest.spyOn(app.get(SofiaWhatsappQrGatewayService),'sendApprovedCashClose');await resumed.drainOnce();await resumed.drainOnce();const after=await db.notificationIntent.findUniqueOrThrow({where:{id:before.id}});expect(after.status).toBe('COMMAND_PENDING');expect(after.secureCommandId).toBe(first.id);expect(await db.sofiaCommand.count({where:{targetId:before.id}})).toBe(1);expect(await db.cashMovement.count({where:{cashSessionId:f.cashSession.id,type:'CLOSING'}})).toBe(1);expect(send).not.toHaveBeenCalled();
 });
 it('does not retarget after group selection changes or recreate suppressed historical requests',async()=>{
  const f=await fixture(false);const closed=await closeV4(f.actor.sub);expect(closed.notifications.whatsapp.reason).toBe('CASH_CLOSE_GROUP_SELECTION_REQUIRED');const before=await db.notificationIntent.findFirstOrThrow({where:where(f.cashSession.id)});expect(before.status).toBe('SUPPRESSED');const s=worker(f.account.id);await s.drainOnce();expect(await s.enqueue(f.cashSession.id,f.actor.sub)).toMatchObject({status:'BLOCKED'});expect(await db.notificationIntent.count({where:where(f.cashSession.id)})).toBe(1);expect(await db.sofiaCommand.count()).toBe(0);
 });
 it.each(['RECEIVED','VALIDATED'] as const)('resumes the same command interrupted at %s',async stage=>{
  const f=await fixture();await closeV4(f.actor.sub);
  const before=await db.notificationIntent.findFirstOrThrow({where:where(f.cashSession.id)});
  const s=worker(f.account.id);const repo=app.get(PrismaCommandRepository);const original=repo.transition.bind(repo);
  const cut=jest.spyOn(repo,'transition').mockImplementation(async input=>{if(input.from.includes(stage))throw Error('INDUCED_REGISTRATION_INTERRUPTION');return original(input);});
  await s.drainOnce();const partial=await db.sofiaCommand.findFirstOrThrow({where:{targetId:before.id}});expect(partial.status).toBe(stage);expect((await db.notificationIntent.findUniqueOrThrow({where:{id:before.id}})).status).toBe('PENDING');
  cut.mockRestore();await closeTestApp(app);jest.restoreAllMocks();await boot();const resumed=worker(f.account.id);await resumed.drainOnce();await resumed.drainOnce();
  const after=await db.notificationIntent.findUniqueOrThrow({where:{id:before.id}});expect(after.secureCommandId).toBe(partial.id);expect(after.status).toBe('COMMAND_PENDING');const cmd=await db.sofiaCommand.findUniqueOrThrow({where:{id:partial.id}});expect(cmd.status).toBe('APPROVAL_REQUIRED');expect(cmd.expiresAt).toEqual(partial.expiresAt);expect(await db.sofiaCommand.count({where:{targetId:before.id}})).toBe(1);
 });
 it('keeps the original destination and expires safely after a changed selection',async()=>{
  const f=await fixture();await closeV4(f.actor.sub);const before=await db.notificationIntent.findFirstOrThrow({where:where(f.cashSession.id)});const s=app.get(WhatsappCashCloseGroupService);
  const changedJid='120363000000002@g.us';const changed={revision:2,groupHash:sha256(changedJid),accountHash};
  await db.setting.update({where:{key:'WHATSAPP_CLOSING_GROUP_SELECTION_V1'},data:{value:{schemaVersion:1,...changed,groupJid:changedJid,groupLabel:'Fixture group 2',selectedAt:new Date().toISOString()}}});
  jest.spyOn(s,'readiness').mockResolvedValue({ready:true,accountId:f.account.id,selection:changed});await s.drainOnce();expect(await db.sofiaCommand.count()).toBe(0);const pending=await db.notificationIntent.findUniqueOrThrow({where:{id:before.id}});expect(cashCloseGroupFacts(pending).selection).toEqual(selection);expect(pending.status).toBe('PENDING');await s.drainOnce(new Date(before.expiresAt!.getTime()+1));expect((await db.notificationIntent.findUniqueOrThrow({where:{id:before.id}})).status).toBe('EXPIRED');expect(await db.sofiaCommand.count()).toBe(0);
 });

});
