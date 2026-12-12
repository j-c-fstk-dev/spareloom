begin;
alter table spareloom.jobs
  add column parent_id uuid references spareloom.jobs on delete set null,
  add column context_turns integer,
  add column input_tokens integer check (input_tokens >= 0),
  add column output_tokens integer check (output_tokens >= 0);
create index on spareloom.jobs(parent_id) where parent_id is not null;

create function public.pilot_submit_turn(request_id uuid, message text, previous_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare existing_parent uuid; existing boolean;
begin
  perform 1 from spareloom.members where id=auth.uid() for update;
  select parent_id into existing_parent from spareloom.jobs where id=request_id and user_id=auth.uid();
  existing := found;
  if existing and existing_parent is distinct from previous_id then
    raise exception 'Request ID conflict.';
  end if;
  if previous_id is not null and not exists (
    select from spareloom.jobs where id=previous_id and user_id=auth.uid() and state='completed'
  ) then raise exception 'Previous response unavailable. Start a new chat.'; end if;
  perform public.pilot_submit(request_id,message);
  if not existing then
    update spareloom.jobs set parent_id=previous_id where id=request_id;
  end if;
  return request_id;
end; $$;

create function public.pilot_claim_turn() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare task jsonb; current_job spareloom.jobs; prior spareloom.jobs;
  messages jsonb; used integer; turns integer := 0;
begin
  task := public.pilot_claim();
  if task is null then return null; end if;
  select * into strict current_job from spareloom.jobs where id=(task->>'id')::uuid;
  used := length(current_job.prompt);
  messages := jsonb_build_array(jsonb_build_object('role','user','content',current_job.prompt));
  while current_job.parent_id is not null and turns < 6 loop
    select * into prior from spareloom.jobs where id=current_job.parent_id
      and user_id=current_job.user_id and state='completed';
    exit when not found;
    used := used + length(prior.prompt) + length(prior.answer);
    exit when used > 8000;
    messages := jsonb_build_array(jsonb_build_object('role','user','content',prior.prompt),
      jsonb_build_object('role','assistant','content',prior.answer)) || messages;
    turns := turns + 1;
    current_job := prior;
  end loop;
  update spareloom.jobs set context_turns=turns where id=(task->>'id')::uuid;
  return task || jsonb_build_object('messages',messages);
end; $$;

create function public.pilot_finish_turn(request_id uuid,result_text text,input_count integer,output_count integer)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not exists(select from spareloom.node where owner_id=auth.uid()) then raise exception 'Operator access required.'; end if;
  update spareloom.jobs set input_tokens=input_count,output_tokens=output_count
    where id=request_id and state='running' and deadline>now();
  perform public.pilot_finish(request_id,result_text);
end; $$;

create or replace function public.pilot_result(request_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('state',case when state in ('queued','running') and deadline<=now()
    then 'expired' else state end,'answer',answer,'input_tokens',input_tokens,'output_tokens',output_tokens,
    'context_turns',context_turns) from spareloom.jobs where id=request_id and user_id=auth.uid();
$$;

revoke all on function public.pilot_submit_turn(uuid,text,uuid),public.pilot_claim_turn(),
  public.pilot_finish_turn(uuid,text,integer,integer) from public, anon, authenticated;
grant execute on function public.pilot_submit_turn(uuid,text,uuid),public.pilot_claim_turn(),
  public.pilot_finish_turn(uuid,text,integer,integer) to authenticated;
notify pgrst, 'reload schema';
commit;
