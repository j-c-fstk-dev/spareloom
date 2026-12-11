begin;
create or replace function public.pilot_announce(model_id text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if model_id is null or length(trim(model_id)) not between 1 and 120 then
    raise exception 'Invalid model name.';
  end if;
  update spareloom.node set model=trim(model_id), seen_at=now()
    where owner_id=auth.uid();
  if not found then raise exception 'Operator access required.'; end if;
end; $$;
revoke all on function public.pilot_announce(text) from public, anon, authenticated;
grant execute on function public.pilot_announce(text) to authenticated;
commit;
