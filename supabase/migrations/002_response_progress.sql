begin;

-- The existing owner-scoped result RPC already returns the answer column.
create or replace function public.pilot_progress(request_id uuid, partial_text text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not exists(select from spareloom.node where owner_id=auth.uid()) then
    raise exception 'Operator access required.';
  end if;
  if partial_text is null or length(partial_text) not between 1 and 64000 then
    raise exception 'Invalid partial response.';
  end if;
  update spareloom.jobs set answer=partial_text
    where id=request_id and state='running' and deadline>now()
      and starts_with(partial_text, coalesce(answer,''));
end; $$;

revoke all on function public.pilot_progress(uuid,text) from public, anon, authenticated;
grant execute on function public.pilot_progress(uuid,text) to authenticated;
commit;
