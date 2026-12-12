begin;

-- Operators accept a confidentiality commitment when requesting access.
alter table spareloom.access_requests add column operator_terms_at timestamptz;

create or replace function spareloom.capture_request() returns trigger
language plpgsql security definer set search_path='' as $$
declare meta jsonb := coalesce(new.raw_user_meta_data,'{}'::jsonb); wanted text := meta->>'spareloom_role';
begin
  if wanted is null or wanted not in ('tester','operator','both') then return new; end if;
  insert into spareloom.access_requests(id,email,name,wants_tester,wants_operator,hardware,note,operator_terms_at)
  values(new.id, lower(new.email),
    left(coalesce(nullif(trim(meta->>'name'),''),'(no name)'),80),
    wanted in ('tester','both'), wanted in ('operator','both'),
    left(nullif(trim(meta->>'hardware'),''),300), left(nullif(trim(meta->>'note'),''),600),
    case when wanted in ('operator','both') and meta->>'operator_terms' = 'v1' then now() end)
  on conflict do nothing;
  return new;
exception when others then
  return new;
end; $$;

-- The operator role needs the accepted commitment unless the administrator grants it explicitly.
create or replace function spareloom.approve(account text, as_tester boolean default null, as_operator boolean default null)
returns text language plpgsql set search_path='' as $$
declare r spareloom.access_requests; tester boolean; operator boolean;
begin
  select * into r from spareloom.access_requests where id::text=account or email=lower(trim(account)) for update;
  if not found then raise exception 'No access request for %', account; end if;
  tester := coalesce(as_tester, r.wants_tester);
  operator := coalesce(as_operator, r.wants_operator and r.operator_terms_at is not null);
  if tester then insert into spareloom.members(id) values(r.id) on conflict do nothing; end if;
  if operator then
    insert into spareloom.operators(id) values(r.id) on conflict(id) do update set enabled=true;
  end if;
  update spareloom.access_requests set status='approved',decided_at=now() where id=r.id;
  return format('%s approved: tester=%s operator=%s%s', coalesce(r.email,r.id::text), tester::text, operator::text,
    case when r.wants_operator and as_operator is null and r.operator_terms_at is null
      then ' (operator commitment not accepted)' else '' end);
end; $$;
revoke all on function spareloom.approve(text,boolean,boolean), spareloom.capture_request() from public, anon, authenticated;

commit;
