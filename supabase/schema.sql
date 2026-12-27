-- RASD cloud database. Run once in the Supabase SQL editor; it is one transaction, so a failure changes nothing.
--
-- Tenancy: every row belongs to one signed-in account (`owner_id`), and row-level security hides all other rows.
-- Guest demo mode never reaches this database: it runs on the demonstration data shipped with the interface,
-- so `anon` gets no privileges and no policy here.

begin;

create table public.facilities (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 200),
  region text not null check (char_length(region) between 1 and 100),
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  created_at timestamptz not null default now(),
  unique (owner_id, name),
  unique (id, owner_id)
);

-- Foreign keys are checked without row-level security, so they include `owner_id`:
-- otherwise an account could attach its rows to another tenant's facility or asset.
create table public.assets (
  id uuid primary key default gen_random_uuid(),
  facility_id uuid not null,
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  code text not null check (char_length(code) between 1 and 50),
  name text not null check (char_length(name) between 1 and 200),
  asset_type text not null check (asset_type in ('tank', 'pipe')),
  nominal_thickness numeric not null check (nominal_thickness > 0),
  t_min numeric not null check (t_min > 0),
  courses_count integer not null check (courses_count > 0),
  created_at timestamptz not null default now(),
  check (t_min < nominal_thickness),
  unique (facility_id, code),
  unique (id, facility_id, owner_id),
  foreign key (facility_id, owner_id) references public.facilities (id, owner_id)
);
comment on column public.assets.nominal_thickness is 'mm, at course or CML 1';
comment on column public.assets.t_min is 'mm, at course or CML 1 (API 653 / ASME B31.3)';
comment on column public.assets.courses_count is 'Shell courses of a tank, or CMLs of a pipe';

-- `id` is created on the device, so sending a reading again never duplicates it.
create table public.inspections (
  id uuid primary key default gen_random_uuid(),
  asset_id uuid not null,
  facility_id uuid not null,
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  course_number integer not null check (course_number > 0),
  measured_thickness numeric not null check (measured_thickness > 0),
  inspection_type text not null check (char_length(inspection_type) between 1 and 50),
  has_cui boolean not null default false,
  inspected_at date not null,
  synced_from_offline boolean not null default false,
  foreign key (asset_id, facility_id, owner_id) references public.assets (id, facility_id, owner_id)
);
comment on column public.inspections.measured_thickness is 'mm';
comment on column public.inspections.inspected_at is 'Calendar day of the inspection in Oman';
comment on column public.inspections.synced_from_offline is 'Recorded while the device had no connection';

create index assets_owner_id_idx on public.assets (owner_id);
create index inspections_owner_id_idx on public.inspections (owner_id);
create index inspections_asset_idx on public.inspections (asset_id, course_number, inspected_at desc);

alter table public.facilities enable row level security;
alter table public.assets enable row level security;
alter table public.inspections enable row level security;

create policy "Owners manage their facilities" on public.facilities for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "Owners manage their assets" on public.assets for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "Owners manage their inspections" on public.inspections for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

-- Default grants can include TRUNCATE, which ignores row-level security.
revoke all on public.facilities, public.assets, public.inspections from public, anon, authenticated;
grant select, insert, update, delete on public.facilities, public.assets, public.inspections to authenticated;
grant all on public.facilities, public.assets, public.inspections to service_role;

commit;
