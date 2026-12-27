-- RASD telemetry gateway. Run once in the Supabase SQL editor, after schema.sql; it is one transaction and safe to repeat.
--
-- Robots and sensors have no account session. Each account issues its own device keys, and the Edge Function
-- `ingest-telemetry` turns a valid key into that account's `owner_id`.

begin;

-- Only the SHA-256 of a key is stored, so reading this table never reveals a working key.
create table if not exists public.device_keys (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 40),
  key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now()
);
create index if not exists device_keys_owner_id_idx on public.device_keys (owner_id);

alter table public.device_keys enable row level security;
drop policy if exists "Owners manage their device keys" on public.device_keys;
create policy "Owners manage their device keys" on public.device_keys for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

revoke all on public.device_keys from public, anon, authenticated, service_role;
grant select (id, owner_id, name, created_at), insert (owner_id, name, key_hash), delete on public.device_keys to authenticated;
grant select on public.device_keys to service_role;

alter table public.inspections
  add column if not exists device_id text check (char_length(device_id) between 1 and 40),
  add column if not exists received_at timestamptz;
comment on column public.inspections.device_id is 'Name the robot or sensor gave itself';
comment on column public.inspections.received_at is 'When the telemetry gateway accepted the reading; null for readings entered by a person';
create index if not exists inspections_received_idx on public.inspections (owner_id, received_at desc) where received_at is not null;

-- A sensor can send thousands of rows, but the twin only needs the newest per spot and quarter. Moisture findings and
-- entries by a person are kept apart, because a newer dry reading from a device does not cancel either of them.
create or replace view public.latest_readings with (security_invoker = true) as
select distinct on (i.asset_id, i.course_number, date_trunc('quarter', i.inspected_at::timestamp), i.has_cui, i.received_at is null)
  i.id, i.owner_id, i.asset_id, a.code as asset_code, i.course_number, i.measured_thickness, i.inspection_type,
  i.has_cui, i.inspected_at, i.device_id, i.received_at
from public.inspections i
join public.assets a on a.id = i.asset_id
order by i.asset_id, i.course_number, date_trunc('quarter', i.inspected_at::timestamp), i.has_cui, i.received_at is null,
  i.inspected_at desc, i.received_at desc nulls last;

revoke all on public.latest_readings from public, anon, authenticated, service_role;
grant select on public.latest_readings to authenticated, service_role;

-- Live delivery to the open interface. Realtime applies the same row-level security to every subscriber.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime' and not puballtables) and not exists (
    select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'inspections'
  ) then
    alter publication supabase_realtime add table public.inspections;
  end if;
end $$;

commit;
