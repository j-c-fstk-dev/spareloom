// Run against a fresh disposable PostgreSQL database as its owner.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { Pool } from "pg";

if (!process.env.TEST_DATABASE_URL) throw Error("Set TEST_DATABASE_URL to a new disposable database.");
const pool = new Pool({connectionString:process.env.TEST_DATABASE_URL});
const admin = sql => pool.query(sql);
async function rpc(actor,name,...args) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("set local role authenticated");
    await client.query("select set_config('test.uid',$1,true)",[actor]);
    const placeholders = args.map((_,i)=>'$'+(i+1)).join(',');
    const r = await client.query('select public.net_'+name+'('+placeholders+') as value',args);
    await client.query('commit');
    return r.rows[0].value;
  } catch(e) {
    await client.query('rollback'); throw e;
  } finally {client.release();}
}
try {
  await admin("create schema auth; create role anon; create role authenticated; create table auth.users(id uuid primary key, email text, raw_user_meta_data jsonb); create function auth.uid() returns uuid language sql as $$select current_setting('test.uid')::uuid$$");
  const dir=new URL('../../supabase/migrations/',import.meta.url);
  for(const f of readdirSync(dir).sort()) await admin(readFileSync(new URL(f,dir),'utf8'));
  const [u,v,a,b,c]=Array.from({length:5},()=>randomUUID());
  for(const id of [u,v,a,b,c]) await pool.query("insert into auth.users values ($1)",[id]);
  await admin(`insert into spareloom.members(id) values ('${u}'),('${v}'); insert into spareloom.operators values ('${a}'),('${b}'),('${c}')`);
  const digest='1'.repeat(64), key='model@'+digest, otherKey='model@'+'2'.repeat(64);
  const device=()=>[randomUUID(),randomUUID()];
  const A=device(),B=device(),C=device();
  for(const [id,dev,hash] of [[a,A,digest],[b,B,digest],[c,C,'2'.repeat(64)]]) await rpc(id,'register',...dev,'model',hash);
  assert.equal((await rpc(u,'catalog')).length,2);
  await assert.rejects(rpc(u,'register',...device(),'bad',digest));
  await assert.rejects(rpc(a,'register',A[0],randomUUID(),'model',digest));
  const j=randomUUID(), k=randomUUID();
  await Promise.all([rpc(u,'submit',j,'Remember amber',null,key),rpc(v,'submit',k,'Other tester',null,key)]);
  assert.equal(await rpc(u,'submit',j,'Remember amber',null,key),j);
  assert.equal((await rpc(u,'wallet')).held,100);
  await assert.rejects(rpc(u,'submit',randomUUID(),'duplicate',null,key));
  assert.equal(await rpc(c,'claim',...C),null);
  let [t,p]=await Promise.all([rpc(a,'claim',...A),rpc(b,'claim',...B)]);
  assert.deepEqual(new Set([t.id,p.id]),new Set([j,k]));
  const owner=t.id===j?u:v;
  assert.equal(await rpc(c,'tick',...C,t.id,t.ticket,'wrong node',true),false);
  assert.equal(await rpc(a,'tick',...A,t.id,t.ticket,'Hello',true),true);
  assert.equal(await rpc(owner===u?v:u,'result',t.id),null);
  assert.equal((await rpc(a,'finish',...A,t.id,t.ticket,'Hello world',60,13)).earned,0.8);
  await rpc(a,'finish',...A,t.id,t.ticket,'Hello world',60,13);
  assert.equal((await rpc(owner,'wallet')).spent,1);
  assert.equal(Number(await rpc(a,'earnings')),0.8);
  // Expire a lease without waiting 30 seconds. Another compatible device takes it.
  await pool.query("update spareloom.jobs set deadline=now()-interval '1 second' where id=$1",[p.id]);
  t=await rpc(a,'claim',...A); assert.equal(t.id,p.id);assert.notEqual(t.ticket,p.ticket);
  assert.equal(await rpc(b,'finish',...B,p.id,p.ticket,'stale',10,2),null);
  await rpc(a,'tick',...A,t.id,t.ticket,'Partial',true);
  await pool.query("update spareloom.jobs set deadline=now()-interval '1 second' where id=$1",[t.id]);
  assert.equal(await rpc(b,'claim',...B),null);
  const partial=await rpc(owner===u?v:u,'result',p.id);
  assert.equal(partial.state,'failed');assert.equal(partial.answer,'Partial');
  const parent=t.id===j?k:j;
  const child=randomUUID();
  await rpc(owner,'submit',child,'What did I say?',parent,otherKey);
  const cc=await rpc(c,'claim',...C);
  assert.equal(cc.messages.length,3);assert.equal(cc.messages[1].content,'Hello world');
  await rpc(owner,'cancel',child);
  assert.equal(await rpc(c,'tick',...C,child,cc.ticket,null,true),false);
  assert.equal(await rpc(c,'finish',...C,child,cc.ticket,'late',99,100),null);
  assert.equal((await rpc(owner,'wallet')).available,999);
  const unknown=randomUUID();
  await rpc(owner,'submit',unknown,'Unmetered',null,otherKey);
  const uc=await rpc(c,'claim',...C);
  await rpc(c,'finish',...C,unknown,uc.ticket,'done',null,null);
  assert.equal((await rpc(owner,'result',unknown)).charge,0);
  await rpc(c,'offline',...C);
  await assert.rejects(rpc(owner,'submit',randomUUID(),'gone',null,otherKey));
  await pool.query('update spareloom.members set test_grant=1 where id=$1',[owner]);
  await assert.rejects(rpc(owner,'submit',randomUUID(),'low balance',null,key));
  assert.equal((await admin('select count(*)::int as n from spareloom.receipts')).rows[0].n,2);
  // Self-service sign-up creates a pending request only; approval grants the requested roles.
  const [s1,s2,s3]=Array.from({length:3},()=>randomUUID());
  await pool.query("insert into auth.users values ($1,'New@Example.com',$2),($3,'admin-made@example.com',null),($4,'bad@example.com',$5)",
    [s1,{spareloom_role:'both',name:'  New Person ',hardware:'RTX 3060'},s2,s3,{spareloom_role:'root'}]);
  assert.equal((await admin('select count(*)::int as n from spareloom.access_requests')).rows[0].n,1);
  assert.deepEqual(await rpc(s1,'access'),{tester:false,operator:false,request:'pending'});
  await assert.rejects(rpc(s1,'submit',randomUUID(),'too early',null,key));
  await assert.rejects(rpc(s1,'register',...device(),'model',digest));
  await admin("select spareloom.approve('new@example.com')");
  assert.deepEqual(await rpc(s1,'access'),{tester:true,operator:true,request:'approved'});
  assert.equal((await admin(`select name from spareloom.access_requests where id='${s1}'`)).rows[0].name,'New Person');
  assert.deepEqual(await rpc(s2,'access'),{tester:false,operator:false,request:null});
  await assert.rejects(admin("select spareloom.approve('nobody@example.com')"));
  console.log('PASS: access requests.');
  console.log('PASS: concurrent routing, digest isolation, account boundaries, failover, stale attempts, partial recovery, cancel, context and credit settlement.');
} finally { await pool.end(); }
