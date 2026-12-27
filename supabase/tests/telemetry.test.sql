-- Telemetry gateway: device keys and readings that arrive without an account session.
-- Run with `supabase test db` after applying schema.sql and telemetry.sql; everything is rolled back.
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
select lives_ok($$ insert into device_keys (name, key_hash) values ('crawler-07', repeat('a', 64)) $$, 'an account can issue a device key');
select is((select name from device_keys), 'crawler-07', 'an account sees the name of its key');
select throws_ok('select key_hash from device_keys', '42501', null, 'the interface cannot read a key hash');
select throws_ok('update device_keys set name = ''x''', '42501', null, 'a key cannot be altered');
select throws_ok($$ insert into device_keys (name, key_hash) values ('plain', 'rasd_secret') $$, '23514', null, 'a key that is not hashed is refused');
insert into facilities (id, name, region, lat, lng) values ('aaaaaaaa-0000-4000-8000-000000000001', 'Site A', 'sohar-port', 24.4961, 56.6186);

-- Tenant B
set local request.jwt.claims = '{"sub": "bbbbbbbb-0000-4000-8000-000000000000", "role": "authenticated"}';
select is_empty('select id from device_keys', 'another tenant sees no keys');
select is_empty('delete from device_keys returning id', 'another tenant cannot revoke a key');
select throws_ok($$
  insert into device_keys (owner_id, name, key_hash) values ('aaaaaaaa-0000-4000-8000-000000000000', 'fake', repeat('b', 64))
$$, '42501', null, 'an account cannot issue a key for another tenant');

-- Guest
set local role anon;
set local request.jwt.claims = '{"role": "anon"}';
select throws_ok('select id from device_keys', '42501', null, 'a guest cannot read keys');
select throws_ok('select 1 from latest_readings', '42501', null, 'a guest cannot read telemetry');

-- The Edge Function
set local role service_role;
select is((select owner_id from device_keys where key_hash = repeat('a', 64)), 'aaaaaaaa-0000-4000-8000-000000000000'::uuid, 'the gateway finds the owner of a key');
select throws_ok('delete from device_keys', '42501', null, 'the gateway cannot revoke keys');
select lives_ok($$
  insert into assets (id, facility_id, owner_id, code, name, asset_type, nominal_thickness, t_min, courses_count)
    values ('aaaaaaaa-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000000', 'TK-310', 'LNG', 'tank', 22, 14, 6);
  insert into inspections (owner_id, asset_id, facility_id, course_number, measured_thickness, inspection_type, has_cui, inspected_at, device_id, received_at)
    select 'aaaaaaaa-0000-4000-8000-000000000000', 'aaaaaaaa-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000001',
      1, thickness, 'UT scan', cui, day::date, 'crawler-07', received::timestamptz
    from (values (19.0, true, '2026-10-05', '2026-10-05'), (18.8, false, '2026-10-06', '2026-10-06'), (18.7, false, '2026-10-07', '2026-10-07 08:00'),
      (18.6, false, '2026-10-07', '2026-10-07 09:00'), (18.9, false, '2026-08-01', '2026-08-01')) as packet (thickness, cui, day, received)
$$, 'the gateway can save readings for the owner of the key');

-- Tenant A again
set local role authenticated;
set local request.jwt.claims = '{"sub": "aaaaaaaa-0000-4000-8000-000000000000", "role": "authenticated"}';
insert into inspections (asset_id, facility_id, course_number, measured_thickness, inspection_type, inspected_at)
  values ('aaaaaaaa-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000001', 1, 18.5, 'UT', '2026-10-01');
select results_eq(
  'select measured_thickness, has_cui, asset_code from latest_readings where received_at is not null order by measured_thickness',
  $$ values (18.6, false, 'TK-310'), (18.9, false, 'TK-310'), (19.0, true, 'TK-310') $$,
  'only the newest reading per spot and quarter is kept, and a moisture finding is not lost to a newer dry one');
select is((select measured_thickness from latest_readings where received_at is null), 18.5, 'a reading entered by a person is not hidden by a newer packet');

set local request.jwt.claims = '{"sub": "bbbbbbbb-0000-4000-8000-000000000000", "role": "authenticated"}';
select is_empty('select 1 from latest_readings', 'another tenant sees no telemetry');

reset role;
select isnt_empty($$ select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'inspections' $$, 'new inspections are delivered live');
delete from auth.users where id = 'aaaaaaaa-0000-4000-8000-000000000000';
select is_empty('select 1 from device_keys', 'deleting an account removes its keys');

select * from finish();
rollback;
