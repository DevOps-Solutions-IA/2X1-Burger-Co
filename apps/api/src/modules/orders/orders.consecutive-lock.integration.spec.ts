import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { closeTestApp, createTestApp } from '../../tests/helpers/test-app';
import { resetDatabase, seedTestData } from '../../tests/helpers/test-data';

describe('Order numbering serializes safely beyond the default 5s transaction timeout',()=>{
  let app:INestApplication;
  let prisma:PrismaService;
  beforeAll(async()=>{
    const raw=process.env.TEST_DATABASE_URL??process.env.DATABASE_URL??'';
    const url=new URL(raw);
    if(!url.pathname.endsWith('_test') || !['localhost','127.0.0.1'].includes(url.hostname) ||
      process.env.NODE_ENV!=='test') throw Error('ORDER_LOCK_REGRESSION_ISOLATED_POSTGRES_ONLY');
    ({app,prisma}=await createTestApp());
  },45000);
  afterAll(async()=>{await closeTestApp(app);},30000);
  beforeEach(async()=>{await resetDatabase(prisma);await seedTestData(prisma);},45000);

  it('queues three different types under one shared 7-second PostgreSQL lock, without 500s or duplicate numbers',async()=>{
    const login=await request(app.getHttpServer()).post('/auth/login')
      .set('X-Forwarded-For','10.61.0.1')
      .send({email:'admin@2x1burgerco.local',password:'Admin12345*'});
    expect(login.status).toBe(201);
    const auth={Authorization:'Bearer '+login.body.accessToken};
    const burger=await prisma.product.findUniqueOrThrow({where:{code:'HAMB-2X1'}});
    const table=await prisma.diningTable.findFirstOrThrow({where:{label:'Mesa 1'}});
    const open=await request(app.getHttpServer()).post('/cash-register/open')
      .set(auth).send({openingAmount:50000});
    expect(open.status).toBe(201);

    let unlockStarted!:()=>void;
    const acquired=new Promise<void>(resolve=>{unlockStarted=resolve;});
    const hold=prisma.$transaction(async tx=>{
      await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(20260331)');
      unlockStarted();
      await tx.$executeRawUnsafe('SELECT pg_sleep(7)');
    },{maxWait:10000,timeout:16000});
    await acquired;

    const body={items:[{productId:burger.id,quantity:1}]};
    const created=await Promise.all([
      request(app.getHttpServer()).post('/orders').set(auth).send({type:'COUNTER',...body}),
      request(app.getHttpServer()).post('/orders').set(auth).send({type:'DINE_IN',tableId:table.id,...body}),
      request(app.getHttpServer()).post('/orders').set(auth).send({
        type:'DELIVERY',customerName:'Prueba de concurrencia',customerPhone:'3001234567',
        deliveryReference:'Cra 10 # 10-10',...body}),
    ]);
    await hold;
    for(const response of created)expect(response.status).toBe(201);
    const numbers=created.map(r=>String(r.body.number));
    expect(numbers[0]).toMatch(/^MOSTRADOR-\d{3}$/);
    expect(numbers[1]).toMatch(/^MESA-\d{3}$/);
    expect(numbers[2]).toMatch(/^DOMICILIO-\d{3}$/);
    expect(new Set(numbers).size).toBe(3);
    expect(numbers.map(n=>Number(n.split('-').at(-1))).sort((a,b)=>a-b)).toEqual([1,2,3]);
    expect(await prisma.orderTicket.count()).toBe(3);
    console.log('PHASE5_ORDER_SEQUENCE_7_SECOND_LOCK_ALL_THREE_CHANNELS_PASS');
  },45000);
});
