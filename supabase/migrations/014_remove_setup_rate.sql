begin;

create or replace function public.netpos_remove_setup_room(
  requested_property_id uuid,
  requested_id uuid,
  requested_kind text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  removed_id uuid;
begin
  if not exists (
    select 1 from public.staff_users
    where auth_user_id = auth.uid() and is_active and lower(role) = 'owner'
  ) then
    raise insufficient_privilege using message = 'Only an owner can remove rooms, room types, or rates.';
  end if;

  if requested_kind = 'roomType' then
    perform 1 from public.room_types
    where id = requested_id and property_id = requested_property_id
    for update;

    if not found then
      return null;
    end if;

    if exists (select 1 from public.rooms where room_type_id = requested_id) then
      raise foreign_key_violation using message = 'Remove or reassign the physical rooms that use this room type first.';
    end if;

    delete from public.room_rates
    where room_type_id = requested_id and property_id = requested_property_id;

    delete from public.room_types
    where id = requested_id and property_id = requested_property_id
    returning id into removed_id;
  elsif requested_kind = 'room' then
    delete from public.rooms
    where id = requested_id and property_id = requested_property_id
    returning id into removed_id;
  elsif requested_kind = 'rate' then
    delete from public.room_rates
    where id = requested_id and property_id = requested_property_id
    returning id into removed_id;
  else
    raise invalid_parameter_value using message = 'Select a valid room, room type, or rate.';
  end if;

  return removed_id;
end;
$$;

revoke all on function public.netpos_remove_setup_room(uuid, uuid, text) from public, anon;
grant execute on function public.netpos_remove_setup_room(uuid, uuid, text) to authenticated;

commit;
