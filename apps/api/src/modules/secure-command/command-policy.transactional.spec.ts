import { CommandHandlerRegistry } from './command-handler.registry';
import { CommandPolicyService } from './command-policy.service';
import type { CommandRecord } from './secure-command.types';

describe('transactional WhatsApp uses the existing engine with independent strong gates',()=>{
  const registry=new CommandHandlerRegistry();
  const input={commandType:'WHATSAPP_SEND_TRANSACTIONAL',actorId:'notification-outbox',source:'notification_outbox',
    scope:'whatsapp_transactional:orderReady',expiresAt:new Date(Date.now()+60_000),releaseVersion:'local-test'} as unknown as CommandRecord;
  function subject(allowed=true){
    const actorAuthorization=jest.fn().mockResolvedValue({active:true,roles:['admin'],permissions:['settings.update']});
    const oldSafety={current:jest.fn().mockResolvedValue({globalPaused:true,killSwitchActive:true,productionEnabled:false})};
    const gate={assertAllowed:jest.fn(async()=>{if(!allowed)throw new Error('WHATSAPP_OWNER_AUTHORIZATION_REQUIRED');})};
    const policy=new CommandPolicyService({actorAuthorization} as never,oldSafety,registry);
    Object.assign(policy,{moduleRef:{get:()=>gate}});
    return {policy,gate,oldSafety,actorAuthorization};
  }
  it('keeps the command operational and human-approved instead of disguising it as internal',()=>{
    expect(registry.definition('WHATSAPP_SEND_TRANSACTIONAL')).toMatchObject({enabled:true,operational:true,approvalRequired:true,
      allowedSources:['notification_outbox'],allowedRoles:['system']});
    expect(registry.definition('SOFIA_SEND_WHATSAPP').enabled).toBe(false);
  });
  it('allows only the bound outbox identity when external/global authorization passes, even with SOFIA paused',async()=>{
    const {policy,gate,oldSafety}=subject();
    await expect(policy.assertAllowed({command:input,actor:{actorId:'notification-outbox',actorType:'SYSTEM',roles:['system']},stage:'BEFORE_HANDLER'}))
      .resolves.toMatchObject({definition:{operational:true}});
    expect(gate.assertAllowed).toHaveBeenCalledWith(input.scope);
    expect(oldSafety.current).not.toHaveBeenCalled();
  });
  it('admin JWT alone does not permit operational execution',async()=>{
    const {policy}=subject();
    await expect(policy.assertAllowed({command:input,actor:{actorId:'admin',actorType:'USER',roles:['admin']},stage:'BEFORE_HANDLER'})).rejects.toThrow();
  });
  it('blocks when the additional external authorization is missing',async()=>{
    const {policy}=subject(false);
    await expect(policy.assertAllowed({command:input,actor:{actorId:'notification-outbox',actorType:'SYSTEM',roles:['system']},stage:'BEFORE_HANDLER'})).rejects.toThrow();
  });
  it.each([{...input,source:'admin'},{...input,scope:'whatsapp_transactional:sofia'},
    {...input,expiresAt:new Date(0)},{...input,actorId:'arbitrary-system'}])('does not broaden other actor/source/scope/time combinations',async command=>{
    const {policy}=subject();
    await expect(policy.assertAllowed({command,actor:{actorId:'notification-outbox',actorType:'SYSTEM',roles:['system']},stage:'BEFORE_CLAIM'})).rejects.toThrow();
  });
});
