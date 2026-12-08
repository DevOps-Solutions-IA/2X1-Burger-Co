import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../../../../prisma/prisma.service';
import type { AuditService } from '../../../audit/audit.service';
import type { WhatsappInboundConsumer } from '../../../whatsapp-channel/whatsapp-inbound-consumer';
import type { SofiaWhatsappQrGatewayProvider } from './sofia-whatsapp-qr-gateway.provider';
import type { AuthUser } from '../../../../common/types/auth-user.type';
import { SofiaWhatsappQrGatewayService } from './sofia-whatsapp-qr-gateway.service';

const operator = {sub:'admin',roles:['admin'],permissions:['settings.update']} as AuthUser;
type State={status:string;sessionName:string;autoResume?:boolean};
type Internals={
  getSessionState():Promise<State>; getQrRuntimeGate():Promise<{allowed:boolean}>;
  hasSavedSession():Promise<boolean>; bootstrapRealSocket(name:string):Promise<void>;
  ownership:{acquire(name:string):Promise<object>; release(lease:object):Promise<boolean>};
  activeLease:object|null; startLeaseHeartbeat():void; releaseSessionOwnership():Promise<void>;
  real:{socket:object|null;connectionStatus:string}; reconnectAttempts:number;
  scheduleReconnect():Promise<void>; teardownRealSocket(reset:boolean):Promise<void>;
  saveSessionState(state:State,actor:string,action:string):Promise<void>;
  recoverLinkedSession():Promise<void>;
};
function harness(state:State={status:'CONNECTED',sessionName:'sofia-main'}, enabled=true){
  const config={get:(k:string)=>['WHATSAPP_QR_ENABLED','WHATSAPP_QR_RECONNECT_ENABLED'].includes(k)?true:k==='WHATSAPP_QR_AUTO_RESUME_ENABLED'?enabled:k==='WHATSAPP_QR_MAX_RECONNECT_ATTEMPTS'?2:undefined} as ConfigService;
  const service=new SofiaWhatsappQrGatewayService({} as PrismaService,{} as AuditService,config,{} as WhatsappInboundConsumer,{} as SofiaWhatsappQrGatewayProvider);
  const i=service as unknown as Internals;
  const stateRead=jest.spyOn(i,'getSessionState').mockImplementation(async()=>state);
  const gate=jest.spyOn(i,'getQrRuntimeGate').mockResolvedValue({allowed:true});
  const saved=jest.spyOn(i,'hasSavedSession').mockResolvedValue(true);
  const lease=jest.spyOn(i.ownership,'acquire').mockResolvedValue({fencingToken:1});
  jest.spyOn(i.ownership,'release').mockResolvedValue(true);
  jest.spyOn(i,'startLeaseHeartbeat').mockImplementation(()=>undefined);
  const bootstrap=jest.spyOn(i,'bootstrapRealSocket').mockImplementation(async()=>{i.real.socket={};i.real.connectionStatus='CONNECTED';});
  jest.spyOn(i,'teardownRealSocket').mockImplementation(async()=>{i.real.socket=null;});
  const save=jest.spyOn(i,'saveSessionState').mockImplementation(async(next)=>{state=next;});
  jest.spyOn(service,'getStatus').mockResolvedValue({} as Awaited<ReturnType<typeof service.getStatus>>);
  return {service,i,stateRead,gate,saved,lease,bootstrap,save};
}

describe('QR unattended recovery',()=>{
  beforeEach(()=>jest.useFakeTimers());
  afterEach(()=>{jest.clearAllTimers();jest.useRealTimers();jest.restoreAllMocks();});
  it('resumes a previously connected session on startup without operator or QR action',async()=>{
    const h=harness();h.service.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(1000);
    expect(h.bootstrap).toHaveBeenCalledWith('sofia-main');
    await jest.advanceTimersByTimeAsync(180000);
    expect(h.bootstrap).toHaveBeenCalledTimes(1);
    await h.service.onModuleDestroy();
    expect(jest.getTimerCount()).toBe(0);
  });
  it.each([{status:'DISCONNECTED',sessionName:'sofia-main',autoResume:false},{status:'LOGGED_OUT',sessionName:'sofia-main',autoResume:true},{status:'QR_READY',sessionName:'sofia-main'},{status:'CONNECTED',sessionName:'other'}])('does not start an unapproved or stopped session %j',async(state)=>{
    const h=harness(state);h.service.onApplicationBootstrap();await jest.advanceTimersByTimeAsync(61000);
    expect(h.lease).not.toHaveBeenCalled();await h.service.onModuleDestroy();
  });
  it('respects channel disabled or paused, then resumes when enabled',async()=>{
    const h=harness();h.gate.mockResolvedValue({allowed:false});h.service.onApplicationBootstrap();await jest.advanceTimersByTimeAsync(1000);
    expect(h.bootstrap).not.toHaveBeenCalled();h.gate.mockResolvedValue({allowed:true});await jest.advanceTimersByTimeAsync(60000);
    expect(h.bootstrap).toHaveBeenCalledTimes(1);await h.service.onModuleDestroy();
  });
  it('does not create a new session when the saved auth is absent',async()=>{
    const h=harness();h.saved.mockResolvedValue(false);h.service.onApplicationBootstrap();await jest.advanceTimersByTimeAsync(61000);
    expect(h.lease).not.toHaveBeenCalled();await h.service.onModuleDestroy();
  });
  it('retries a temporary internet failure after sixty seconds',async()=>{
    const h=harness();h.bootstrap.mockRejectedValueOnce(new Error('NETWORK_DOWN'));h.service.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(1000);expect(h.i.activeLease).toBeNull();
    expect(h.i.real.connectionStatus).toBe('RECONNECTING');await jest.advanceTimersByTimeAsync(60000);
    expect(h.bootstrap).toHaveBeenCalledTimes(2);await h.service.onModuleDestroy();
  });
  it('retries when another process holds the lease without creating a duplicate socket',async()=>{
    const h=harness();h.lease.mockRejectedValueOnce(new Error('QR_SESSION_ALREADY_OWNED'));h.service.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(1000);expect(h.bootstrap).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(60000);expect(h.bootstrap).toHaveBeenCalledTimes(1);await h.service.onModuleDestroy();
  });
  it('resumes after bounded quick reconnect attempts are exhausted',async()=>{
    const h=harness();h.i.activeLease={};h.i.reconnectAttempts=2;await h.i.scheduleReconnect();
    expect(h.i.activeLease).toBeNull();h.service.onApplicationBootstrap();await jest.advanceTimersByTimeAsync(1000);
    expect(h.bootstrap).toHaveBeenCalledTimes(1);await h.service.onModuleDestroy();
  });
  it('manual disconnect persists opt-out and cancels recovery across later polling',async()=>{
    const h=harness();h.service.onApplicationBootstrap();await jest.advanceTimersByTimeAsync(1000);
    await h.service.disconnect(operator);
    expect(h.save).toHaveBeenCalledWith(expect.objectContaining({autoResume:false,status:'DISCONNECTED'}),'admin','SOFIA_QR_DISCONNECT');
    await jest.advanceTimersByTimeAsync(180000);expect(h.bootstrap).toHaveBeenCalledTimes(1);await h.service.onModuleDestroy();
  });
  it('disabled supervisor never starts a timer',async()=>{
    const h=harness(undefined,false);h.service.onApplicationBootstrap();await jest.advanceTimersByTimeAsync(120000);
    expect(h.bootstrap).not.toHaveBeenCalled();await h.service.onModuleDestroy();
  });
});
