begin;

-- Per-user chat history. A chat groups the jobs sent from one conversation.
-- Chats are deleted, with their prompts and answers, 7 days after their last use
-- (a new message or opening it from the history). Receipts are kept.
create table spareloom.chats(
  id uuid primary key,
  user_id uuid not null references auth.users on delete cascade,
  title text not null,
  created_at timestamptz not null default now(),
  touched_at timestamptz not null default now()
);
create index chats_owner on spareloom.chats(user_id, touched_at desc);
create index chats_touched on spareloom.chats(touched_at);
alter table spareloom.jobs add column chat_id uuid references spareloom.chats on delete cascade;
create index jobs_chat on spareloom.jobs(chat_id, created_at);

-- Existing conversations: each chain of parent links becomes one chat.
with recursive chain as (
  select id, id as root from spareloom.jobs where parent_id is null
  union all
  select j.id, chain.root from spareloom.jobs j join chain on j.parent_id = chain.id
), roots as (
  select r.id, r.user_id, left(trim(r.prompt), 80) as title, r.created_at,
    (select max(j.created_at) from chain c join spareloom.jobs j on j.id = c.id where c.root = r.id) as touched_at
  from spareloom.jobs r where r.parent_id is null
)
insert into spareloom.chats(id, user_id, title, created_at, touched_at)
  select id, user_id, title, created_at, coalesce(touched_at, created_at) from roots;
with recursive chain as (
  select id, id as root from spareloom.jobs where parent_id is null
  union all
  select j.id, chain.root from spareloom.jobs j join chain on j.parent_id = chain.id
)
update spareloom.jobs j set chat_id = chain.root from chain where j.id = chain.id;

-- Runs opportunistically from the history endpoints; no scheduler required.
-- A job counts as active while it is queued/running with a live deadline.
create function spareloom.purge() returns void language plpgsql set search_path='' as $$
begin
  delete from spareloom.chats c where c.id in (
    select x.id from spareloom.chats x
    where x.touched_at < now() - interval '7 days'
      and not exists(select from spareloom.jobs j where j.chat_id = x.id
        and j.state in ('queued','running') and j.deadline > now() - interval '1 hour')
    order by x.touched_at limit 500 for update skip locked);
  -- Jobs sent by clients that predate chats.
  delete from spareloom.jobs where chat_id is null and created_at < now() - interval '7 days'
    and (state not in ('queued','running') or deadline < now() - interval '1 hour');
end; $$;

-- Replaces net_submit for the web client: same checks, plus the chat it belongs to.
create function public.net_send(request_id uuid, message text, previous_id uuid, model text, chat uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare owner uuid := auth.uid(); existing uuid;
begin
  if chat is null then raise exception 'Chat required.'; end if;
  perform spareloom.purge();
  if exists(select from spareloom.chats where id = chat and user_id is distinct from owner) then
    raise exception 'Chat unavailable.';
  end if;
  if previous_id is not null and not exists(select from spareloom.jobs
      where id = previous_id and user_id = owner and chat_id = chat) then
    raise exception 'Previous reply unavailable.';
  end if;
  select chat_id into existing from spareloom.jobs where id = request_id;
  if existing is not null and existing <> chat then raise exception 'Request ID conflict.'; end if;
  perform public.net_submit(request_id, message, previous_id, model);
  insert into spareloom.chats(id, user_id, title) values(chat, owner, left(trim(message), 80))
    on conflict(id) do update set touched_at = now() where spareloom.chats.user_id = owner;
  update spareloom.jobs set chat_id = chat where id = request_id and user_id = owner and chat_id is null;
  return request_id;
end; $$;

create function public.net_chats() returns jsonb language plpgsql security definer set search_path='' as $$
begin
  perform spareloom.purge();
  return (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'title', c.title, 'touched_at', c.touched_at,
      'expires_at', c.touched_at + interval '7 days') order by c.touched_at desc), '[]'::jsonb)
    from (select * from spareloom.chats where user_id = auth.uid() order by touched_at desc limit 100) c);
end; $$;

-- Opening a chat counts as use and restarts its 7-day period.
create function public.net_chat(chat uuid) returns jsonb language plpgsql security definer set search_path='' as $$
begin
  perform spareloom.recover();
  update spareloom.chats set touched_at = now() where id = chat and user_id = auth.uid();
  if not found then return null; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
      'id', j.id, 'prompt', j.prompt, 'answer', j.answer, 'model', j.model_key,
      'state', case when j.state in ('queued','running') and j.deadline <= now() then 'expired' else j.state end,
      'reason', j.reason, 'input_tokens', j.input_tokens, 'output_tokens', j.output_tokens,
      'charge', r.charge, 'time', j.created_at) order by j.created_at), '[]'::jsonb)
    from (select * from spareloom.jobs where chat_id = chat and user_id = auth.uid() order by created_at limit 300) j
    left join spareloom.receipts r on r.request_id = j.id);
end; $$;

create function public.net_forget(chat uuid) returns boolean language plpgsql security definer set search_path='' as $$
begin
  if exists(select from spareloom.jobs where chat_id = chat and state in ('queued','running') and deadline > now()) then
    raise exception 'Wait for the active reply to finish.';
  end if;
  delete from spareloom.chats where id = chat and user_id = auth.uid();
  return found;
end; $$;

revoke all on function spareloom.purge() from public, anon, authenticated;
do $$ declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('net_send','net_chats','net_chat','net_forget') loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

notify pgrst, 'reload schema';
commit;
