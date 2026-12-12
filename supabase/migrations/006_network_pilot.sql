begin;

create table spareloom.operators(id uuid primary key references auth.users, enabled boolean not null default true);
insert into spareloom.operators(id) select owner_id from spareloom.node on conflict do nothing;
create table spareloom.nodes(
  id uuid primary key, owner_id uuid not null references spareloom.operators,
  session_id uuid not null, model_key text not null, seen_at timestamptz not null,
  accepting boolean not null default true
);
alter table spareloom.members add column test_grant integer not null default 1000 check(test_grant>=0);
alter table spareloom.jobs
  add column model_key text, add column node_id uuid references spareloom.nodes,
  add column lease uuid, add column attempts integer not null default 0,
  add column claimed_at timestamptz, add column first_at timestamptz, add column ended_at timestamptz,
  add column reason text;
create unique index network_one_slot on spareloom.jobs(node_id) where state='running' and model_key is not null;
create index network_queue on spareloom.jobs(model_key,created_at) where state='queued';
-- Receipts survive prompt retention and cannot charge a request twice.
create table spareloom.receipts(
  request_id uuid primary key, tester uuid not null, operator_id uuid not null,
  node_id uuid not null, model_key text not null, input_count integer, output_count integer,
  charge integer not null check(charge between 0 and 100),
  earned numeric generated always as (charge * 0.8) stored,
  posted_at timestamptz not null default now()
);
create index receipt_tester on spareloom.receipts(tester);
create index receipt_operator on spareloom.receipts(operator_id);

create function spareloom.recover() returns void language plpgsql set search_path='' as $$
begin
  -- SKIP LOCKED keeps independent machines from waiting on a job being settled.
  with stale as (select id from spareloom.jobs where model_key is not null
    and state in ('queued','running') and deadline<=now() for update skip locked)
  update spareloom.jobs j set state=case when j.state='running' and j.answer is null and j.attempts<2 and j.deadline+interval '60 seconds'>now() then 'queued' else 'failed' end,
    reason=case when j.state='running' and j.answer is null and j.attempts<2 and j.deadline+interval '60 seconds'>now() then 'rerouting' else 'expired' end,
    deadline=j.deadline+interval '60 seconds', lease=null
  from stale where j.id=stale.id;
end; $$;

create function public.net_catalog() returns jsonb language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(to_jsonb(c) order by c.model_key),'[]') from (
    select n.model_key,count(*) as nodes,count(*) filter(where j.id is null) as idle
    from spareloom.nodes n join spareloom.operators o on o.id=n.owner_id and o.enabled
    left join spareloom.jobs j on j.node_id=n.id and j.state='running' and j.deadline>now()
    where n.accepting and n.seen_at>now()-interval '30 seconds' group by n.model_key
  ) c;
$$;

create function public.net_register(device uuid, session_key uuid, model_name text, digest text)
returns void language plpgsql security definer set search_path='' as $$
begin
  if not exists(select from spareloom.operators where id=auth.uid() and enabled) then raise exception 'Operator invitation required.'; end if;
  if length(model_name) not between 1 and 120 or model_name !~ '^[A-Za-z0-9._:/-]+$' or digest !~ '^[0-9a-f]{64}$'
     or model_name is null or digest is null then raise exception 'Invalid model identity.'; end if;
  insert into spareloom.nodes(id,owner_id,session_id,model_key,seen_at)
    values(device,auth.uid(),session_key,model_name||'@'||digest,now())
    on conflict(id) do update set session_id=excluded.session_id,model_key=excluded.model_key,seen_at=now(),accepting=true
    where spareloom.nodes.owner_id=auth.uid() and
      (spareloom.nodes.session_id=session_key or not spareloom.nodes.accepting or spareloom.nodes.seen_at<=now()-interval '30 seconds');
  if not found then raise exception 'Device session already active. Wait 30 seconds and retry.'; end if;
end; $$;

create function public.net_wallet() returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('grant',m.test_grant,'spent',s.total,'held',h.total,'available',m.test_grant-s.total-h.total,
   'recent',(select coalesce(jsonb_agg(to_jsonb(x) order by x.time desc),'[]') from
     (select model_key as model,charge,posted_at as time from spareloom.receipts where tester=m.id order by posted_at desc limit 5) x))
 from spareloom.members m cross join lateral (select coalesce(sum(charge),0) total from spareloom.receipts where tester=m.id) s
 cross join lateral (select count(*)*100 total from spareloom.jobs where user_id=m.id and model_key is not null
   and state in ('queued','running') and (deadline>now() or (state='running' and answer is null and attempts<2 and deadline+interval '60 seconds'>now()))) h
 where m.id=auth.uid();
$$;

create function public.net_submit(request_id uuid,message text,previous_id uuid,model text) returns uuid
language plpgsql security definer set search_path='' as $$
declare j spareloom.jobs;
begin
  perform 1 from spareloom.members where id=auth.uid() for update;
  if not found then raise exception 'Tester invitation required.'; end if;
  perform spareloom.recover();
  select * into j from spareloom.jobs where id=request_id;
  if found then
    if j.user_id=auth.uid() and j.prompt=message and j.model_key=model and j.parent_id is not distinct from previous_id then return j.id; end if;
    raise exception 'Request ID conflict.';
  end if;
  if message is null or length(trim(message))=0 or length(message)>4000 then raise exception 'Use 1–4000 characters.'; end if;
  if not exists(select from spareloom.nodes n join spareloom.operators o on o.id=n.owner_id and o.enabled where n.model_key=model and n.accepting and n.seen_at>now()-interval '30 seconds') then raise exception 'This model is offline.'; end if;
  if previous_id is not null and not exists(select from spareloom.jobs where id=previous_id and user_id=auth.uid() and state='completed') then raise exception 'Previous reply unavailable.'; end if;
  if exists(select from spareloom.jobs where user_id=auth.uid() and state in ('queued','running') and deadline>now()) then raise exception 'A request is already active.'; end if;
  if (public.net_wallet()->>'available')::bigint<100 then raise exception 'At least 100 test credits must be available.'; end if;
  insert into spareloom.jobs(id,user_id,prompt,state,deadline,parent_id,model_key)
    values(request_id,auth.uid(),message,'queued',now()+interval '60 seconds',previous_id,model);
  return request_id;
end; $$;

create function public.net_claim(device uuid,session_key uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare n spareloom.nodes; j spareloom.jobs; p spareloom.jobs; prior uuid; msgs jsonb; used integer; turns integer:=0;
begin
  if not exists(select from spareloom.operators where id=auth.uid() and enabled) then raise exception 'Operator invitation required.'; end if;
  update spareloom.nodes set seen_at=now() where id=device and owner_id=auth.uid() and session_id=session_key and accepting returning * into n;
  if not found then raise exception 'Reconnect this device.'; end if;
  perform spareloom.recover();
  if exists(select from spareloom.jobs where state='running' and node_id=device) then return null; end if;
  select * into j from spareloom.jobs where model_key=n.model_key and state='queued' and deadline>now() and node_id is distinct from device
    order by created_at limit 1 for update skip locked;
  if not found then return null; end if;
  msgs:=jsonb_build_array(jsonb_build_object('role','user','content',j.prompt));
  prior:=j.parent_id; used:=length(j.prompt);
  while prior is not null and turns<6 loop
    select * into p from spareloom.jobs where id=prior and user_id=j.user_id and state='completed';
    exit when not found;
    used:=used+length(p.prompt)+length(p.answer); exit when used>8000;
    msgs:=jsonb_build_array(jsonb_build_object('role','user','content',p.prompt),jsonb_build_object('role','assistant','content',p.answer))||msgs;
    prior:=p.parent_id; turns:=turns+1;
  end loop;
  update spareloom.jobs set state='running',claimed_at=now(),context_turns=turns,node_id=device,lease=gen_random_uuid(),attempts=attempts+1,
    reason=null,deadline=now()+interval '30 seconds' where id=j.id returning * into j;
  return jsonb_build_object('id',j.id,'ticket',j.lease,'messages',msgs);
end; $$;

-- Lock the authenticated device before the job in every worker mutation.
create function spareloom.touch(device uuid,session_key uuid,open_for_work boolean) returns boolean
language plpgsql set search_path='' as $$
begin
  if not exists(select from spareloom.operators where id=auth.uid() and enabled) then return false; end if;
  update spareloom.nodes set seen_at=now(),accepting=open_for_work where id=device and owner_id=auth.uid() and session_id=session_key;
  return found;
end; $$;

create function public.net_tick(device uuid,session_key uuid,request_id uuid,ticket uuid,partial_text text,accepting boolean)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if not spareloom.touch(device,session_key,accepting) then return false; end if;
  if length(partial_text)>64000 then raise exception 'Response too large.'; end if;
  update spareloom.jobs set deadline=least(claimed_at+interval '16 minutes',now()+interval '30 seconds'),
    answer=case when partial_text is not null and starts_with(partial_text,coalesce(answer,'')) then partial_text else answer end,
    first_at=case when coalesce(partial_text,'')<>'' then coalesce(first_at,now()) else first_at end
    where id=request_id and node_id=device and lease=ticket and state='running' and deadline>now();
  return found;
end; $$;

create function public.net_finish(device uuid,session_key uuid,request_id uuid,ticket uuid,result_text text,input_count integer,output_count integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare j spareloom.jobs; cost integer:=0;
begin
  if not exists(select from spareloom.operators where id=auth.uid() and enabled) then return null; end if;
  if not exists(select from spareloom.nodes where id=device and owner_id=auth.uid() and session_id=session_key for update) then return null; end if;
  select * into j from spareloom.jobs where id=request_id and node_id=device and lease=ticket for update;
  if not found then return null; end if;
  if j.state='completed' then return (select jsonb_build_object('earned',earned) from spareloom.receipts r where r.request_id=j.id); end if;
  if j.state<>'running' or j.deadline<=now() then return null; end if;
  if result_text is null then
    update spareloom.jobs set state=case when answer is null and attempts<2 then 'queued' else 'failed' end,
      reason=case when answer is null and attempts<2 then 'rerouting' else 'interrupted' end,
      deadline=now()+interval '60 seconds',lease=null where id=j.id;
    return null;
  end if;
  if length(result_text) not between 1 and 64000 or not starts_with(result_text,coalesce(j.answer,'')) or input_count<0 or output_count<0 then raise exception 'Invalid completion.'; end if;
  if input_count is not null and output_count is not null then cost:=least(100,ceil((input_count::numeric+output_count)/100))::int; end if;
  update spareloom.jobs set state='completed',answer=result_text,input_tokens=input_count,output_tokens=output_count,
    ended_at=now(),first_at=coalesce(first_at,now()) where id=j.id;
  insert into spareloom.receipts(request_id,tester,operator_id,node_id,model_key,input_count,output_count,charge)
    values(j.id,j.user_id,auth.uid(),device,j.model_key,input_count,output_count,cost);
  return jsonb_build_object('earned',cost*0.8);
end; $$;

create function public.net_cancel(request_id uuid) returns void language plpgsql security definer set search_path='' as $$
begin
  update spareloom.jobs set state='failed',reason='cancelled',ended_at=now(),lease=null
    where id=request_id and user_id=auth.uid() and model_key is not null and state in ('queued','running');
end; $$;

create function public.net_result(request_id uuid) returns jsonb language plpgsql security definer set search_path='' as $$
begin
  perform spareloom.recover();
  return (select public.pilot_result(j.id)||jsonb_build_object('reason',j.reason,'attempts',j.attempts,'charge',r.charge,
    'queue_s',extract(epoch from j.claimed_at-j.created_at),'first_s',extract(epoch from j.first_at-j.claimed_at))
    from spareloom.jobs j left join spareloom.receipts r on r.request_id=j.id where j.id=net_result.request_id and j.user_id=auth.uid());
end; $$;

create function public.net_offline(device uuid,session_key uuid) returns void language sql security definer set search_path='' as $$
  update spareloom.nodes set accepting=false where id=device and owner_id=auth.uid() and session_id=session_key;
$$;
create function public.net_earnings() returns numeric language sql stable security definer set search_path='' as $$
  select coalesce(sum(earned),0) from spareloom.receipts where operator_id=auth.uid();
$$;
-- Old worker and submit endpoints must not access or bypass the leased queue.
do $$ declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname in ('pilot_announce','pilot_submit','pilot_claim','pilot_heartbeat','pilot_progress','pilot_finish',
      'pilot_submit_turn','pilot_claim_turn','pilot_finish_turn') loop
    execute format('revoke execute on function %s from public,anon,authenticated',f);
  end loop;
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname in ('net_catalog','net_register','net_wallet','net_submit','net_claim','net_tick','net_finish','net_cancel','net_result','net_offline','net_earnings') loop
    execute format('revoke all on function %s from public,anon,authenticated',f);
    execute format('grant execute on function %s to authenticated',f);
  end loop;
end $$;
grant execute on function public.net_catalog() to anon;
notify pgrst,'reload schema';
commit;
