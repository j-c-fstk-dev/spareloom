begin;
create schema spareloom;
revoke all on schema spareloom from public, anon, authenticated;

-- Add invited Auth user IDs here using the dashboard's SQL editor.
create table spareloom.members (id uuid primary key references auth.users);
create table spareloom.node (
  singleton boolean primary key default true check (singleton),
  owner_id uuid not null references auth.users,
  model text not null check (length(model) between 1 and 120),
  seen_at timestamptz
);
create table spareloom.jobs (
  id uuid primary key,
  user_id uuid not null references auth.users,
  prompt text not null,
  state text not null check (state in ('queued','running','completed','failed')),
  answer text,
  deadline timestamptz not null,
  created_at timestamptz not null default now()
);
create index on spareloom.jobs (state, created_at);

create function public.pilot_status() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('model',model,'online',coalesce(seen_at > now()-interval '20 seconds',false))
  from spareloom.node where singleton;
$$;

create function public.pilot_submit(request_id uuid, message text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare actor uuid := auth.uid(); existing spareloom.jobs;
begin
  if not exists(select from spareloom.members where id=actor for update) then
    raise exception 'This account needs a pilot invitation.';
  end if;
  select * into existing from spareloom.jobs where id=request_id;
  if found then
    if existing.user_id=actor and existing.prompt=message then return existing.id; end if;
    raise exception 'Request ID conflict.';
  end if;
  if message is null or length(trim(message)) not between 1 and 4000 or length(message)>4000 then
    raise exception 'Use between 1 and 4,000 characters.';
  end if;
  if not exists(select from spareloom.node where seen_at > now()-interval '20 seconds') then
    raise exception 'The pilot node is offline.';
  end if;
  if exists(select from spareloom.jobs where user_id=actor and state in ('queued','running') and deadline>now()) then
    raise exception 'A request is already active.';
  end if;
  insert into spareloom.jobs values (request_id,actor,message,'queued',null,now()+interval '60 seconds',now());
  return request_id;
end; $$;

create function public.pilot_result(request_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('state',case when state in ('queued','running') and deadline<=now()
    then 'expired' else state end,'answer',answer)
  from spareloom.jobs where id=request_id and user_id=auth.uid();
$$;

create function public.pilot_claim() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare task spareloom.jobs;
begin
  update spareloom.node set seen_at=now() where owner_id=auth.uid();
  if not found then raise exception 'Operator access required.'; end if;
  if exists(select from spareloom.jobs where state='running' and deadline>now()) then return null; end if;
  select * into task from spareloom.jobs where state='queued' and deadline>now()
    order by created_at limit 1 for update skip locked;
  if not found then return null; end if;
  update spareloom.jobs set state='running', deadline=now()+interval '3 minutes' where id=task.id;
  return jsonb_build_object('id',task.id,'prompt',task.prompt);
end; $$;

create function public.pilot_heartbeat() returns void
language plpgsql security definer set search_path = '' as $$
begin
  update spareloom.node set seen_at=now() where owner_id=auth.uid();
  if not found then raise exception 'Operator access required.'; end if;
end; $$;

create function public.pilot_finish(request_id uuid, result_text text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists(select from spareloom.node where owner_id=auth.uid()) then raise exception 'Operator access required.'; end if;
  if length(result_text)>64000 then raise exception 'Response too large.'; end if;
  update spareloom.jobs set state=case when result_text is null then 'failed' else 'completed' end,
    answer=result_text where id=request_id and state='running' and deadline>now();
end; $$;

revoke all on function public.pilot_status(), public.pilot_submit(uuid,text), public.pilot_result(uuid),
  public.pilot_claim(), public.pilot_heartbeat(), public.pilot_finish(uuid,text) from public, anon, authenticated;
grant execute on function public.pilot_status() to anon,authenticated;
grant execute on function public.pilot_submit(uuid,text), public.pilot_result(uuid), public.pilot_claim(),
  public.pilot_heartbeat(), public.pilot_finish(uuid,text) to authenticated;
commit;
