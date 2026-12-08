begin;

create table public.bank_import_profiles (
  account_id uuid not null references public.bank_accounts(id),
  name text not null check (length(trim(name)) between 1 and 80),
  definition jsonb not null check (jsonb_typeof(definition)='object'),
  primary key(account_id,name)
);
create table public.bank_statements (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.bank_accounts(id),
  starts_on date not null,
  ends_on date not null check (ends_on >= starts_on),
  opening_balance numeric(14,2) not null,
  closing_balance numeric(14,2) not null,
  imported_at timestamptz not null default now(),
  imported_by uuid not null references auth.users(id),
  prior_book_cleared boolean not null default false,
  closed_at timestamptz,
  closed_by uuid references auth.users(id),
  unique(account_id,starts_on,ends_on)
);
create table public.bank_statement_lines (
  id uuid primary key default gen_random_uuid(),
  statement_id uuid not null references public.bank_statements(id),
  row_number integer not null,
  transaction_date date not null,
  description text not null check (length(trim(description)) between 1 and 500),
  bank_reference text,
  amount numeric(14,2) not null check (amount <> 0),
  finance_entry_id uuid references public.finance_entries(id),
  destination boolean not null default false,
  matched_at timestamptz,
  matched_by uuid references auth.users(id),
  unique(statement_id,row_number),
  unique(finance_entry_id,destination)
);

alter table public.bank_import_profiles enable row level security;
alter table public.bank_statements enable row level security;
alter table public.bank_statement_lines enable row level security;
grant select,insert,update on public.bank_import_profiles to authenticated;
grant select on public.bank_statements,public.bank_statement_lines to authenticated;
create policy "Manage import profiles for the full account" on public.bank_import_profiles for all to authenticated
  using (public.netpos_can_view_full_finance_account(account_id))
  with check (public.netpos_can_view_full_finance_account(account_id));
create policy "Read permitted bank statements" on public.bank_statements for select to authenticated
  using (public.netpos_can_view_full_finance_account(account_id));
create policy "Read permitted statement rows" on public.bank_statement_lines for select to authenticated
  using (exists (select 1 from public.bank_statements statement where statement.id=statement_id));

create function public.netpos_import_bank_statement(bank uuid, start_day date, end_day date,
  opening numeric, closing numeric, movements jsonb, carry_prior boolean default false)
returns uuid language plpgsql security definer set search_path = '' as $$
declare statement uuid; item record; position integer := 0; total numeric := 0; previous public.bank_statements; prior_book numeric;
begin
  if not public.netpos_can_view_full_finance_account(bank) or not exists (
    select 1 from public.bank_accounts where id=bank and account_kind='bank'
  ) then raise exception 'Full bank account access required'; end if;
  if start_day is null or end_day is null or start_day>end_day or opening is null or closing is null
     or opening<>round(opening,2) or closing<>round(closing,2)
     or jsonb_typeof(movements) is distinct from 'array' or jsonb_array_length(movements)>2000
     then raise exception 'Supply valid dates, balances, and up to 2000 statement rows'; end if;
  perform pg_advisory_xact_lock(hashtextextended(bank::text,0));
  if exists (select 1 from public.bank_statements where account_id=bank and ends_on>=start_day) then
    raise exception 'Statement overlaps an existing import or predates the latest statement';
  end if;
  select * into previous from public.bank_statements where account_id=bank order by ends_on desc limit 1;
  if found and (previous.closed_at is null or start_day<>previous.ends_on+1 or opening<>previous.closing_balance)
    then raise exception 'Close the previous period and carry its balance into the next consecutive period'; end if;
  if carry_prior then
    if previous.id is not null then raise exception 'Prior book clearance is available only on the first statement'; end if;
    select account.opening_balance + coalesce((
      select sum(case when entry.destination_account_id=bank or entry.entry_type='income' then entry.amount else -entry.amount end)
      from public.finance_entries entry where entry.entry_date<start_day
        and (entry.account_id=bank or entry.destination_account_id=bank)
    ),0) into prior_book from public.bank_accounts account where account.id=bank;
    if prior_book<>opening then raise exception 'Prior book balance % does not equal the statement opening balance %',prior_book,opening; end if;
  end if;
  insert into public.bank_statements(account_id,starts_on,ends_on,opening_balance,closing_balance,imported_by,prior_book_cleared)
    values(bank,start_day,end_day,opening,closing,auth.uid(),carry_prior) returning id into statement;
  for item in select * from jsonb_to_recordset(movements)
    as row(transaction_date date,description text,bank_reference text,amount numeric) loop
    if item.transaction_date not between start_day and end_day or item.amount<>round(item.amount,2)
      then raise exception 'Statement row % has an invalid date or amount', position+1; end if;
    position := position+1;
    total := total+item.amount;
    insert into public.bank_statement_lines(statement_id,row_number,transaction_date,description,bank_reference,amount)
      values(statement,position,item.transaction_date,trim(item.description),nullif(trim(item.bank_reference),''),item.amount);
  end loop;
  if opening+total<>closing then raise exception 'Statement opening plus movements differs from closing by %', opening+total-closing; end if;
  return statement;
end;
$$;

create function public.netpos_match_bank_line(statement_line uuid, book_entry uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare statement public.bank_statements; movement public.bank_statement_lines; entry public.finance_entries; incoming boolean; signed numeric;
begin
  select parent.* into statement from public.bank_statements parent
    join public.bank_statement_lines line on line.statement_id=parent.id where line.id=statement_line;
  if not found or not public.netpos_can_view_full_finance_account(statement.account_id)
    then raise exception 'Bank statement unavailable'; end if;
  perform pg_advisory_xact_lock(hashtextextended(statement.account_id::text,0));
  select * into statement from public.bank_statements where id=statement.id;
  if statement.closed_at is not null then raise exception 'This reconciliation is closed'; end if;
  select * into movement from public.bank_statement_lines where id=statement_line;
  if book_entry is null then
    if movement.finance_entry_id is not null then
      if movement.destination then
        update public.finance_entries set destination_bank_status='unmatched', destination_bank_reference=null where id=movement.finance_entry_id;
      else
        update public.finance_entries set bank_status='unmatched', bank_reference=null where id=movement.finance_entry_id;
      end if;
    end if;
    update public.bank_statement_lines set finance_entry_id=null,destination=false,matched_at=null,matched_by=null where id=statement_line;
    return;
  end if;
  if movement.finance_entry_id = book_entry then return; end if;
  if movement.finance_entry_id is not null then raise exception 'Unmatch this statement row first'; end if;
  select * into entry from public.finance_entries where id=book_entry
    and not exists (select 1 from public.bank_statements baseline where baseline.account_id=statement.account_id
      and baseline.prior_book_cleared and finance_entries.entry_date<baseline.starts_on) and entry_date<=statement.ends_on
    and (account_id=statement.account_id or destination_account_id=statement.account_id);
  if not found then raise exception 'Select a cashbook movement for this account dated on or before statement close'; end if;
  incoming := entry.destination_account_id is not distinct from statement.account_id;
  signed := case when incoming or entry.entry_type='income' then entry.amount else -entry.amount end;
  if signed<>movement.amount then raise exception 'The signed cashbook amount must equal the statement line'; end if;
  update public.bank_statement_lines set finance_entry_id=entry.id,destination=incoming,
    matched_at=now(),matched_by=auth.uid() where id=statement_line;
  if incoming then
    update public.finance_entries set destination_bank_status='matched',
      destination_bank_reference=coalesce(movement.bank_reference,movement.id::text) where id=entry.id;
  else
    update public.finance_entries set bank_status='matched',
      bank_reference=coalesce(movement.bank_reference,movement.id::text) where id=entry.id;
  end if;
end;
$$;

create function public.netpos_bank_reconciliation(statement_key uuid)
returns table(book_balance numeric, adjusted_bank_balance numeric, outstanding numeric, difference numeric, unmatched_count bigint)
language plpgsql stable security definer set search_path = '' as $$
declare statement public.bank_statements; book_opening numeric;
begin
  select * into statement from public.bank_statements where id=statement_key;
  if not found or not public.netpos_can_view_full_finance_account(statement.account_id) then raise exception 'Bank statement unavailable'; end if;
  select opening_balance into book_opening from public.bank_accounts where id=statement.account_id;
  return query with book as (
    select entry.id,entry.entry_date, coalesce(entry.destination_account_id=statement.account_id,false) as destination,
      case when entry.destination_account_id=statement.account_id or entry.entry_type='income' then amount else -amount end as signed
    from public.finance_entries entry where entry.entry_date<=statement.ends_on
      and (entry.account_id=statement.account_id or entry.destination_account_id=statement.account_id)
  ), totals as (
    select coalesce(sum(book.signed),0) as net, coalesce(sum(book.signed) filter (where not exists (
      select 1 from public.bank_statements baseline where baseline.account_id=statement.account_id
      and baseline.prior_book_cleared and book.entry_date<baseline.starts_on
    ) and not exists (
      select 1 from public.bank_statement_lines line join public.bank_statements prior on prior.id=line.statement_id
      where line.finance_entry_id=book.id and line.destination=book.destination and prior.ends_on<=statement.ends_on
    )),0) as pending from book
  ) select book_opening+net,statement.closing_balance+pending,pending,
    book_opening+net-statement.closing_balance-pending,
    (select count(*) from public.bank_statement_lines where statement_id=statement.id and finance_entry_id is null)
  from totals;
end;
$$;

create function public.netpos_close_bank_reconciliation(statement_key uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare statement public.bank_statements; position record;
begin
  select * into statement from public.bank_statements where id=statement_key;
  if not found or not public.netpos_can_view_full_finance_account(statement.account_id) then raise exception 'Bank statement unavailable'; end if;
  perform pg_advisory_xact_lock(hashtextextended(statement.account_id::text,0));
  select * into position from public.netpos_bank_reconciliation(statement_key);
  if position.difference<>0 or position.unmatched_count<>0 then
    raise exception 'Match every statement line and resolve the balance difference before closing';
  end if;
  update public.bank_statements set closed_at=now(),closed_by=auth.uid() where id=statement_key and closed_at is null;
end;
$$;

create function public.netpos_protect_closed_bank_dates()
returns trigger language plpgsql security definer set search_path = '' as $$
declare bank uuid;
begin
  for bank in select id from public.bank_accounts where account_kind='bank'
      and id in (new.account_id,new.destination_account_id) order by id loop
    perform pg_advisory_xact_lock(hashtextextended(bank::text,0));
    if exists (select 1 from public.bank_statements where account_id=bank and ((closed_at is not null and ends_on>=new.entry_date)
        or (prior_book_cleared and starts_on>new.entry_date)))
      then raise exception 'Posting date falls in a closed bank reconciliation'; end if;
  end loop;
  return new;
end;
$$;
create trigger protect_closed_bank_dates before insert on public.finance_entries
  for each row when (new.account_id is not null) execute function public.netpos_protect_closed_bank_dates();

create function public.netpos_post_bank_adjustment(statement_line uuid, target_property uuid, ledger_code text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare statement public.bank_statements; movement public.bank_statement_lines; posted uuid;
begin
  select parent.* into statement from public.bank_statements parent
    join public.bank_statement_lines line on line.statement_id=parent.id where line.id=statement_line;
  if not found or not public.netpos_can_view_full_finance_account(statement.account_id)
    or not public.netpos_can_manage_finance(target_property) then raise exception 'Finance access required'; end if;
  perform pg_advisory_xact_lock(hashtextextended(statement.account_id::text,0));
  select * into statement from public.bank_statements where id=statement.id;
  select * into movement from public.bank_statement_lines where id=statement_line;
  if statement.closed_at is not null then raise exception 'This reconciliation is closed'; end if;
  if movement.finance_entry_id is not null then return movement.finance_entry_id; end if;
  if ledger_code is null or not exists(select 1 from public.gl_accounts where property_id=target_property
    and code=ledger_code and is_active and not is_control) then raise exception 'Choose an active ledger account'; end if;
  insert into public.finance_entries(property_id,account_id,entry_date,entry_type,category,description,
    reference,amount,vat_amount,payment_method,created_by,gl_account_code)
    values(target_property,statement.account_id,movement.transaction_date,
      case when movement.amount>0 then 'income' else 'expense' end,
      'Bank adjustment',movement.description,movement.bank_reference,abs(movement.amount),0,'eft',auth.uid(),ledger_code)
    returning id into posted;
  perform public.netpos_match_bank_line(statement_line,posted);
  return posted;
end;
$$;

create function public.netpos_discard_bank_statement(statement_key uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare bank uuid;
begin
  select account_id into bank from public.bank_statements where id=statement_key;
  if not found or not public.netpos_can_view_full_finance_account(bank) then raise exception 'Bank statement unavailable'; end if;
  perform pg_advisory_xact_lock(hashtextextended(bank::text,0));
  if exists(select 1 from public.bank_statements where id=statement_key and closed_at is not null)
    or exists(select 1 from public.bank_statement_lines where statement_id=statement_key and finance_entry_id is not null)
    then raise exception 'Only an open statement with no matches can be discarded'; end if;
  delete from public.bank_statement_lines where statement_id=statement_key;
  delete from public.bank_statements where id=statement_key;
end;
$$;
revoke all on function public.netpos_discard_bank_statement(uuid) from public;
grant execute on function public.netpos_discard_bank_statement(uuid) to authenticated;

revoke all on function public.netpos_import_bank_statement(uuid,date,date,numeric,numeric,jsonb,boolean),
  public.netpos_match_bank_line(uuid,uuid),public.netpos_bank_reconciliation(uuid),
  public.netpos_close_bank_reconciliation(uuid),public.netpos_protect_closed_bank_dates(),
  public.netpos_post_bank_adjustment(uuid,uuid,text) from public;
grant execute on function public.netpos_import_bank_statement(uuid,date,date,numeric,numeric,jsonb,boolean),
  public.netpos_match_bank_line(uuid,uuid),public.netpos_bank_reconciliation(uuid),
  public.netpos_close_bank_reconciliation(uuid),public.netpos_post_bank_adjustment(uuid,uuid,text) to authenticated;
commit;
