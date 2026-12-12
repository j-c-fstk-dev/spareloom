begin;

-- Self-service access requests from the landing page.
-- Signing up only creates an Auth user and a pending request. It grants nothing:
-- an administrator still approves each person into spareloom.members/operators.
create table spareloom.access_requests(
  id uuid primary key references auth.users on delete cascade,
  email text,
  name text not null,
  wants_tester boolean not null default false,
  wants_operator boolean not null default false,
  hardware text,
  note text,
  status text not null default 'pending' check (status in ('pending','approved','declined')),
  created_at timestamptz not null default now(),
  decided_at timestamptz
);
create index access_pending on spareloom.access_requests(created_at) where status='pending';

-- Reads the metadata the landing page sends with supabase.auth.signUp.
-- Users created by an administrator (no spareloom_role) are ignored. Never raises,
-- so a malformed request cannot block account creation.
create function spareloom.capture_request() returns trigger
language plpgsql security definer set search_path='' as $$
declare meta jsonb := coalesce(new.raw_user_meta_data,'{}'::jsonb); wanted text := meta->>'spareloom_role';
begin
  if wanted is null or wanted not in ('tester','operator','both') then return new; end if;
  insert into spareloom.access_requests(id,email,name,wants_tester,wants_operator,hardware,note)
  values(new.id, lower(new.email),
    left(coalesce(nullif(trim(meta->>'name'),''),'(no name)'),80),
    wanted in ('tester','both'), wanted in ('operator','both'),
    left(nullif(trim(meta->>'hardware'),''),300), left(nullif(trim(meta->>'note'),''),600))
  on conflict do nothing;
  return new;
exception when others then
  return new;
end; $$;
create trigger spareloom_access_request after insert on auth.users
  for each row execute function spareloom.capture_request();

-- Administrator helpers, run from the SQL Editor. Not exposed through the Data API.
-- select spareloom.approve('person@example.com');            -- grants the requested roles
-- select spareloom.approve('person@example.com', true, false); -- tester only
create function spareloom.approve(account text, as_tester boolean default null, as_operator boolean default null)
returns text language plpgsql set search_path='' as $$
declare r spareloom.access_requests;
begin
  select * into r from spareloom.access_requests where id::text=account or email=lower(trim(account)) for update;
  if not found then raise exception 'No access request for %', account; end if;
  if coalesce(as_tester,r.wants_tester) then
    insert into spareloom.members(id) values(r.id) on conflict do nothing;
  end if;
  if coalesce(as_operator,r.wants_operator) then
    insert into spareloom.operators(id) values(r.id) on conflict(id) do update set enabled=true;
  end if;
  update spareloom.access_requests set status='approved',decided_at=now() where id=r.id;
  return format('%s approved: tester=%s operator=%s', coalesce(r.email,r.id::text),
    coalesce(as_tester,r.wants_tester), coalesce(as_operator,r.wants_operator));
end; $$;

create function spareloom.decline(account text) returns text language plpgsql set search_path='' as $$
begin
  update spareloom.access_requests set status='declined',decided_at=now()
    where id::text=account or email=lower(trim(account));
  if not found then raise exception 'No access request for %', account; end if;
  return account || ' declined';
end; $$;
revoke all on function spareloom.approve(text,boolean,boolean), spareloom.decline(text), spareloom.capture_request()
  from public, anon, authenticated;

-- Lets a signed-in person see whether they are enrolled or still waiting.
create function public.net_access() returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'tester', exists(select from spareloom.members where id=auth.uid()),
    'operator', exists(select from spareloom.operators where id=auth.uid() and enabled),
    'request', (select status from spareloom.access_requests where id=auth.uid()));
$$;
revoke all on function public.net_access() from public, anon, authenticated;
grant execute on function public.net_access() to authenticated;

notify pgrst,'reload schema';
commit;
