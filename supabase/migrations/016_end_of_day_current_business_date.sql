-- Each trading session has its own ID and immutable snapshot. Several
-- sessions may close on a single date, with only one open per property.
alter table public.trading_days
  drop constraint trading_days_property_id_business_date_key,
  alter column business_date set default ((clock_timestamp() at time zone 'Africa/Windhoek')::date);

create or replace function public.netpos_end_of_day(
  p_trading_day_id uuid
)
returns public.trading_days
language plpgsql
security definer
set search_path = public
as $$
declare
  current_day public.trading_days;
  next_day public.trading_days;
  staff_role text;
  snapshot_transactions jsonb;
  snapshot_cancellations jsonb;
  snapshot_totals jsonb;
  snapshot_closed_at timestamptz := now();
begin
  select * into current_day
  from public.trading_days
  where id = p_trading_day_id
  for update;

  if not found then
    raise exception 'Trading day not found.';
  end if;

  if current_day.status <> 'open' then
    raise exception 'This trading day has already been closed.';
  end if;

  staff_role := public.netpos_current_staff_role();
  if staff_role not in ('owner', 'manager', 'reception')
    or not public.netpos_can_access_property(current_day.property_id)
  then
    raise exception 'You do not have permission to complete End of Day.';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', p.id,
    'received_at', p.received_at,
    'reservation_id', p.reservation_id,
    'reservation_number', r.reservation_number,
    'guest', trim(coalesce(g.first_name, '') || ' ' || coalesce(g.last_name, '')),
    'room', coalesce(room_data.room_number, '-'),
    'payment_reference', p.payment_reference,
    'payment_method', p.payment_method,
    'transaction_type', p.transaction_type,
    'amount', p.amount,
    'notes', p.notes
  ) order by p.received_at), '[]'::jsonb)
  into snapshot_transactions
  from public.payments p
  left join public.reservations r on r.id = p.reservation_id
  left join public.guests g on g.id = coalesce(p.guest_id, r.guest_id)
  left join lateral (
    select rm.room_number
    from public.reservation_rooms rr
    left join public.rooms rm on rm.id = rr.room_id
    where rr.reservation_id = r.id
    order by rr.created_at
    limit 1
  ) room_data on true
  where p.trading_day_id = current_day.id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', r.id,
    'reservation_number', r.reservation_number,
    'guest', trim(coalesce(g.first_name, '') || ' ' || coalesce(g.last_name, '')),
    'cancelled_at', r.cancelled_at,
    'status', r.status
  ) order by r.cancelled_at), '[]'::jsonb)
  into snapshot_cancellations
  from public.reservations r
  left join public.guests g on g.id = r.guest_id
  where r.cancelled_trading_day_id = current_day.id;

  select jsonb_build_object(
    'cash_total', coalesce(sum(case when payment_method = 'cash' then case when transaction_type = 'refund' then -amount else amount end else 0 end), 0),
    'card_total', coalesce(sum(case when payment_method = 'card' then case when transaction_type = 'refund' then -amount else amount end else 0 end), 0),
    'eft_total', coalesce(sum(case when payment_method = 'eft' then case when transaction_type = 'refund' then -amount else amount end else 0 end), 0),
    'account_total', coalesce(sum(case when payment_method = 'account' then case when transaction_type = 'refund' then -amount else amount end else 0 end), 0),
    'gross_payments', coalesce(sum(case when transaction_type <> 'refund' then amount else 0 end), 0),
    'refunds_total', coalesce(sum(case when transaction_type = 'refund' then amount else 0 end), 0),
    'net_total', coalesce(sum(case when transaction_type = 'refund' then -amount else amount end), 0),
    'transaction_count', count(*)
  ) into snapshot_totals
  from public.payments
  where trading_day_id = current_day.id;

  insert into public.end_of_day_snapshots (
    trading_day_id, property_id, business_date, closed_at, closed_by,
    cash_total, card_total, eft_total, account_total,
    gross_payments, refunds_total, net_total,
    transaction_count, cancellation_count,
    transactions, cancellations, snapshot_hash
  ) values (
    current_day.id, current_day.property_id, current_day.business_date,
    snapshot_closed_at, auth.uid(),
    (snapshot_totals ->> 'cash_total')::numeric,
    (snapshot_totals ->> 'card_total')::numeric,
    (snapshot_totals ->> 'eft_total')::numeric,
    (snapshot_totals ->> 'account_total')::numeric,
    (snapshot_totals ->> 'gross_payments')::numeric,
    (snapshot_totals ->> 'refunds_total')::numeric,
    (snapshot_totals ->> 'net_total')::numeric,
    (snapshot_totals ->> 'transaction_count')::integer,
    jsonb_array_length(snapshot_cancellations),
    snapshot_transactions,
    snapshot_cancellations,
    md5(snapshot_totals::text || snapshot_transactions::text || snapshot_cancellations::text)
  );

  update public.trading_days
  set status = 'closed', closed_at = snapshot_closed_at
  where id = current_day.id;

  insert into public.audit_logs (
    property_id, user_id, action, entity_type, entity_id,
    new_values, reason
  ) values (
    current_day.property_id, auth.uid(), 'close', 'trading_days', current_day.id,
    jsonb_build_object(
      'business_date', current_day.business_date,
      'snapshot_hash', md5(snapshot_totals::text || snapshot_transactions::text || snapshot_cancellations::text)
    ),
    'End of Day completed'
  );

  insert into public.trading_days (property_id, business_date, status)
  values (current_day.property_id, (clock_timestamp() at time zone 'Africa/Windhoek')::date, 'open')
  returning * into next_day;

  return next_day;
end;
$$;

revoke all on function public.netpos_end_of_day(uuid) from public;
grant execute on function public.netpos_end_of_day(uuid)
  to authenticated, service_role;
