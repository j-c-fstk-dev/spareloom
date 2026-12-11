begin;

-- Renew the running lease only for new text, bounded by the original request time.
create or replace function public.pilot_progress(request_id uuid, partial_text text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not exists(select from spareloom.node where owner_id=auth.uid()) then
    raise exception 'Operator access required.';
  end if;
  if partial_text is null or length(partial_text) not between 1 and 64000 then
    raise exception 'Invalid partial response.';
  end if;
  update spareloom.jobs set answer=partial_text,
      deadline=least(created_at + interval '16 minutes', now() + interval '3 minutes')
    where id=request_id and state='running' and deadline>now()
      and partial_text <> coalesce(answer,'')
      and starts_with(partial_text, coalesce(answer,''));
end; $$;

revoke all on function public.pilot_progress(uuid,text) from public, anon, authenticated;
grant execute on function public.pilot_progress(uuid,text) to authenticated;
create or replace function public.pilot_finish(request_id uuid, result_text text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists(select from spareloom.node where owner_id=auth.uid()) then raise exception 'Operator access required.'; end if;
  if length(result_text)>64000 then raise exception 'Response too large.'; end if;
  update spareloom.jobs set state=case when result_text is null then 'failed' else 'completed' end,
    answer=coalesce(result_text,answer) where id=request_id and state='running' and deadline>now();
end; $$;

commit;
