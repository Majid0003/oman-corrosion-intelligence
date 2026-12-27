-- Tenant isolation. Run with `supabase test db` after applying schema.sql; everything is rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(18);

insert into auth.users (id, email) values
  ('aaaaaaaa-0000-4000-8000-000000000000', 'a@example.test'),
  ('bbbbbbbb-0000-4000-8000-000000000000', 'b@example.test');

-- Tenant A
set local role authenticated;
set local request.jwt.claims = '{"sub": "aaaaaaaa-0000-4000-8000-000000000000", "role": "authenticated"}';
select lives_ok($$
  insert into facilities (id, name, region, lat, lng) values ('aaaaaaaa-0000-4000-8000-000000000001', 'Site A', 'sohar-port', 24.4961, 56.6186);
  insert into assets (id, facility_id, code, name, asset_type, nominal_thickness, t_min, courses_count)
    values ('aaaaaaaa-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000001', 'TK-101', 'Crude', 'tank', 22, 14, 8);
  insert into inspections (id, asset_id, facility_id, course_number, measured_thickness, inspection_type, inspected_at)
    values ('aaaaaaaa-0000-4000-8000-000000000003', 'aaaaaaaa-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000001', 1, 19.5, 'UT', '2026-11-20')
$$, 'an account can record its own site, asset and inspection');
select is((select count(*) from inspections), 1::bigint, 'an account sees its own inspection');

-- Tenant B
set local request.jwt.claims = '{"sub": "bbbbbbbb-0000-4000-8000-000000000000", "role": "authenticated"}';
select is_empty('select 1 from facilities', 'another tenant sees no facilities');
select is_empty('select 1 from assets', 'another tenant sees no assets');
select is_empty('select 1 from inspections', 'another tenant sees no inspections');
select is_empty('update facilities set name = ''x'' returning 1', 'another tenant cannot rename a facility');
select is_empty('update assets set t_min = 1 returning 1', 'another tenant cannot change an asset');
select is_empty('update inspections set measured_thickness = 1 returning 1', 'another tenant cannot change an inspection');
select is_empty('delete from inspections returning 1', 'another tenant cannot delete an inspection');
select throws_ok($$
  insert into facilities (owner_id, name, region, lat, lng) values ('aaaaaaaa-0000-4000-8000-000000000000', 'Fake', 'sur', 22, 59)
$$, '42501', null, 'an account cannot create rows for another tenant');
select throws_ok($$
  insert into assets (facility_id, code, name, asset_type, nominal_thickness, t_min, courses_count)
    values ('aaaaaaaa-0000-4000-8000-000000000001', 'TK-999', 'Intruder', 'tank', 20, 10, 5)
$$, '23503', null, 'an asset cannot be attached to another tenant''s facility');
select throws_ok($$
  insert into inspections (id, asset_id, facility_id, course_number, measured_thickness, inspection_type, inspected_at)
    values ('aaaaaaaa-0000-4000-8000-000000000003', 'aaaaaaaa-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000001', 1, 1, 'UT', '2026-11-20')
  on conflict (id) do update set measured_thickness = excluded.measured_thickness
$$, '42501', null, 'an upsert cannot overwrite another tenant''s inspection');
select throws_ok('truncate inspections', '42501', null, 'an account cannot truncate a table');

-- Guest
set local role anon;
set local request.jwt.claims = '{"role": "anon"}';
select throws_ok('select 1 from facilities', '42501', null, 'a guest cannot read facilities');
select throws_ok('select 1 from assets', '42501', null, 'a guest cannot read assets');
select throws_ok('select 1 from inspections', '42501', null, 'a guest cannot read inspections');

reset role;
select throws_ok('delete from facilities', '23503', null, 'a facility with inspection history cannot be deleted by accident');
delete from auth.users where id = 'aaaaaaaa-0000-4000-8000-000000000000';
select is_empty($$
  select 1 from (select owner_id from facilities union all select owner_id from assets union all select owner_id from inspections) as rows
  where owner_id = 'aaaaaaaa-0000-4000-8000-000000000000' $$,
  'deleting an account removes all of its data');

select * from finish();
rollback;
