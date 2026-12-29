-- Automatic checkouts are opt-in per property and never change financial records.
alter table public.properties
  add column if not exists automatic_checkout_mode text not null default 'off'
    check (automatic_checkout_mode in ('off', 'scheduled', 'settled_due')),
  add column if not exists checkout_time time without time zone not null default '10:00';

alter table public.reservations
  add column if not exists scheduled_checkout_date date,
  add column if not exists automatic_checkout_hold boolean not null default false,
  add column if not exists automatic_checkout_at timestamptz;

create index if not exists netpos_checkout_due_idx
  on public.reservations (property_id, departure_date)
  where status = 'checked_in' and checked_out_at is null;

-- Install the database scheduler. This job uses no HTTP requests or application browser.
create extension if not exists pg_cron with schema pg_catalog;

select cron.schedule('netpos-automatic-checkout', '*/5 * * * *', $checkout_job$
with clock as (
  select (now() at time zone 'Africa/Windhoek')::date as local_date,
         (now() at time zone 'Africa/Windhoek')::time as local_time
), eligible as materialized (
  select r.id
  from public.reservations r
  join public.properties p on p.id = r.property_id
  cross join clock c
  where p.is_active
    and p.automatic_checkout_mode in ('scheduled', 'settled_due')
    and r.status = 'checked_in'
    and r.checked_out_at is null
    and not r.automatic_checkout_hold
    and r.arrival_date <= c.local_date
    and r.departure_date <= c.local_date
    and c.local_time >= p.checkout_time
    and (
      r.scheduled_checkout_date = r.departure_date
      or (p.automatic_checkout_mode = 'settled_due' and r.departure_date = c.local_date)
    )
    and r.total_amount is not null
    and r.total_amount <= coalesce((
      select sum(case when py.transaction_type = 'refund' then -py.amount else py.amount end)
      from public.payments py where py.reservation_id = r.id
    ), 0)
    and not exists (
      select 1 from public.reservation_rooms rr
      where rr.reservation_id = r.id and rr.departure_date > r.departure_date
    )
  for update of r skip locked
), departed as (
  update public.reservations r
  set status = 'checked_out', checked_out_at = now(),
      automatic_checkout_at = now(), updated_at = now()
  from eligible e
  where r.id = e.id and r.status = 'checked_in' and r.checked_out_at is null
  returning r.id, r.property_id
), affected_rooms as (
  select distinct rr.room_id, d.property_id
  from departed d join public.reservation_rooms rr on rr.reservation_id = d.id
  where rr.room_id is not null
), cleaned_up as (
  update public.rooms rm
  set housekeeping_status = 'dirty', updated_at = now()
  from affected_rooms ar
  where rm.id = ar.room_id and rm.property_id = ar.property_id
    and rm.operational_status = 'active'
    and not exists (
      select 1 from public.reservation_rooms other_rr
      join public.reservations other on other.id = other_rr.reservation_id
      where other_rr.room_id = rm.id and other.property_id = rm.property_id
        and other.status = 'checked_in' and other.checked_out_at is null
        and not exists (select 1 from departed d where d.id = other.id)
    )
  returning rm.id
)
select (select count(*) from departed) as checked_out,
       (select count(*) from cleaned_up) as housekeeping_rooms;
$checkout_job$);

-- Start in the safer schedule-only mode at Walvis Bay.
-- Existing reservations have no scheduled checkout, and other properties remain off.
update public.properties
set automatic_checkout_mode = 'scheduled'
where is_active and lower(regexp_replace(name, '[^[:alnum:]]', '', 'g')) = 'walvisbay'
  and automatic_checkout_mode = 'off';
