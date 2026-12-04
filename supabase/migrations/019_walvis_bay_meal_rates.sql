do $$
declare
  walvis uuid;
  standard_type uuid;
  room_only uuid;
  breakfast uuid;
begin
  select id into strict walvis from public.properties where code = '1003' and name = 'Walvisbay';
  select id into strict standard_type from public.room_types where property_id = walvis and name = 'STANDARD';

  update public.rate_plans
  set name = 'Room Only'
  where property_id = walvis and code = 'STANDARD'
  returning id into strict room_only;

  insert into public.rate_plans (property_id, name, code, is_active, priority,
    applies_monday, applies_tuesday, applies_wednesday, applies_thursday,
    applies_friday, applies_saturday, applies_sunday)
  values (walvis, 'With Breakfast', 'WITH_BREAKFAST', true, 0, true, true, true, true, true, true, true)
  on conflict (property_id, code) do update set name = excluded.name, is_active = true
  returning id into breakfast;

  update public.room_types set is_active = true, base_rate = 450
  where id = standard_type;

  update public.rooms set room_type_id = standard_type, updated_at = now()
  where property_id = walvis and room_type_id <> standard_type;

  update public.room_types set is_active = false
  where property_id = walvis and name in ('SINGLE', 'DOUBLE');

  update public.room_rates r set is_active = false
  where r.property_id = walvis and r.room_type_id in
    (select id from public.room_types where property_id = walvis and name in ('SINGLE', 'DOUBLE'));

  update public.room_rates
  set nightly_rate = 450, single_occupancy_rate = 450, double_occupancy_rate = 550, is_active = true
  where property_id = walvis and room_type_id = standard_type and rate_plan_id = room_only and rate_date is null;
  if not found then
    insert into public.room_rates (property_id, room_type_id, rate_plan_id, nightly_rate,
      single_occupancy_rate, double_occupancy_rate, extra_adult_rate, extra_child_rate, minimum_nights, is_active)
    values (walvis, standard_type, room_only, 450, 450, 550, 0, 0, 1, true);
  end if;

  update public.room_rates
  set nightly_rate = 550, single_occupancy_rate = 550, double_occupancy_rate = 750, is_active = true
  where property_id = walvis and room_type_id = standard_type and rate_plan_id = breakfast and rate_date is null;
  if not found then
    insert into public.room_rates (property_id, room_type_id, rate_plan_id, nightly_rate,
      single_occupancy_rate, double_occupancy_rate, extra_adult_rate, extra_child_rate, minimum_nights, is_active)
    values (walvis, standard_type, breakfast, 550, 550, 750, 0, 0, 1, true);
  end if;
end $$;
