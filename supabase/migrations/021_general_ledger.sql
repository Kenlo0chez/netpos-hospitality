begin;

create table public.gl_accounts (
  property_id uuid not null references public.properties(id),
  code text not null check (code ~ '^[A-Z0-9-]{1,48}$'),
  name text not null check (length(trim(name)) between 1 and 120),
  kind text not null check (kind in ('asset','liability','equity','income','expense')),
  is_control boolean not null default false,
  is_active boolean not null default true,
  primary key (property_id, code)
);

create table public.gl_journals (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id),
  posting_date date not null,
  memo text not null check (length(trim(memo)) between 1 and 500),
  finance_entry_id uuid unique references public.finance_entries(id),
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  reverses_id uuid unique references public.gl_journals(id),
  unique (property_id, id)
);

create table public.gl_lines (
  property_id uuid not null,
  journal_id uuid not null,
  line_number integer not null,
  account_code text not null,
  debit numeric(14,2) not null default 0,
  credit numeric(14,2) not null default 0,
  primary key (journal_id, line_number),
  foreign key (property_id, journal_id) references public.gl_journals(property_id, id),
  foreign key (property_id, account_code) references public.gl_accounts(property_id, code),
  check ((debit > 0 and credit = 0) or (debit = 0 and credit > 0))
);

create index gl_journals_property_date on public.gl_journals(property_id, posting_date, id);
create index gl_lines_property_account on public.gl_lines(property_id, account_code);

alter table public.gl_accounts enable row level security;
alter table public.gl_journals enable row level security;
alter table public.gl_lines enable row level security;
grant select on public.gl_accounts, public.gl_journals, public.gl_lines to authenticated;
grant insert (property_id, code, name, kind), update (name, is_active) on public.gl_accounts to authenticated;

create policy "Read permitted chart" on public.gl_accounts for select to authenticated
  using (public.netpos_can_manage_finance(property_id));
create policy "Create permitted chart accounts" on public.gl_accounts for insert to authenticated
  with check (public.netpos_can_manage_finance(property_id) and code ~ '^[1-9][0-9]{3,7}$' and not is_control);
create policy "Update permitted chart accounts" on public.gl_accounts for update to authenticated
  using (public.netpos_can_manage_finance(property_id) and not is_control)
  with check (public.netpos_can_manage_finance(property_id) and not is_control and (code not in ('4000','5000') or is_active));
create policy "Read permitted journals" on public.gl_journals for select to authenticated
  using (public.netpos_can_manage_finance(property_id));
create policy "Read permitted ledger" on public.gl_lines for select to authenticated
  using (public.netpos_can_manage_finance(property_id));

create function public.netpos_seed_gl_chart(target_property uuid)
returns void language sql security definer set search_path = '' as $$
  insert into public.gl_accounts(property_id, code, name, kind, is_control)
  select target_property, row.code, row.name, row.kind, row.control
  from (values
    ('1990','Unassigned cashbook clearing','asset',true),
    ('2100','Output VAT','liability',true), ('1200','Input VAT','asset',true),
    ('3000','Opening balance equity','equity',true),
    ('4000','Other receipts','income',false), ('5000','Other expenses','expense',false),
    ('5010','Bank charges','expense',false), ('5020','Supplier payments clearing','asset',false),
    ('5030','Card settlements clearing','asset',false)
  ) row(code,name,kind,control)
  on conflict do nothing;
$$;

create function public.netpos_seed_gl_property()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform public.netpos_seed_gl_chart(new.id);
  return new;
end;
$$;
create trigger seed_gl_property after insert on public.properties
  for each row execute function public.netpos_seed_gl_property();
select public.netpos_seed_gl_chart(id) from public.properties;

create function public.netpos_seed_gl_account_link()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.gl_accounts(property_id, code, name, kind, is_control)
  select new.property_id, 'B-' || upper(account.id::text), left(account.account_name, 120), 'asset', true
  from public.bank_accounts account where account.id = new.account_id on conflict do nothing;
  return new;
end;
$$;
create trigger seed_gl_account_link after insert on public.finance_account_properties
  for each row execute function public.netpos_seed_gl_account_link();

insert into public.gl_accounts(property_id, code, name, kind, is_control)
select link.property_id, 'B-' || upper(account.id::text), left(account.account_name,120), 'asset', true
from public.finance_account_properties link join public.bank_accounts account on account.id=link.account_id
on conflict do nothing;

alter table public.finance_entries
  add column gl_account_code text,
  add column reversal_of uuid unique references public.finance_entries(id);

create policy "Cashbook reversals use the audited function"
on public.finance_entries as restrictive for insert to authenticated with check (reversal_of is null);
alter table public.finance_entries add constraint finance_entries_gl_account
  foreign key (property_id, gl_account_code) references public.gl_accounts(property_id, code);

create function public.netpos_gl_from_cashbook(item public.finance_entries)
returns void language plpgsql security definer set search_path = '' as $$
declare
  journal uuid;
  cash_code text := coalesce('B-' || upper(item.account_id::text), '1990');
  counter_code text;
  tax numeric := item.vat_amount;
  gross numeric := item.amount;
  journal_memo text := coalesce(nullif(left(trim(item.description),500),''),'Cashbook entry');
begin
  if item.reversal_of is not null then
    insert into public.gl_journals(property_id,posting_date,memo,finance_entry_id,created_by,reverses_id)
      select item.property_id,item.entry_date,journal_memo,item.id,item.created_by,original.id
      from public.gl_journals original where original.finance_entry_id=item.reversal_of
      returning id into journal;
    if journal is null then raise exception 'Original cashbook journal unavailable'; end if;
    insert into public.gl_lines
      select line.property_id,journal,line.line_number,line.account_code,line.credit,line.debit
      from public.gl_lines line join public.gl_journals original on original.id=line.journal_id
      where original.finance_entry_id=item.reversal_of;
    return;
  end if;
  if tax > gross then
    tax := 0;
    journal_memo := '[Review legacy VAT] ' || left(journal_memo,480);
  end if;
  if item.entry_type = 'transfer' then
    counter_code := 'B-' || upper(item.destination_account_id::text);
  else
    counter_code := coalesce(item.gl_account_code, case when item.entry_type = 'income' then '4000' else '5000' end);
  end if;
  if item.gl_account_code is not null and (
    item.entry_type = 'transfer' or not exists (
      select 1 from public.gl_accounts where property_id = item.property_id and code = counter_code
        and is_active and not is_control
    )
  ) then raise exception 'Choose an active non-control ledger account'; end if;

  insert into public.gl_journals(property_id, posting_date, memo, finance_entry_id, created_by)
  values (item.property_id, item.entry_date, journal_memo, item.id, item.created_by)
  on conflict (finance_entry_id) do nothing returning id into journal;
  if journal is null then return; end if;

  insert into public.gl_lines values
    (item.property_id, journal, 1, cash_code,
      case when item.entry_type='income' then gross else 0 end,
      case when item.entry_type='income' then 0 else gross end);
  if gross > tax then
    insert into public.gl_lines values
      (item.property_id, journal, 2, counter_code,
       case when item.entry_type='income' then 0 else gross-tax end,
       case when item.entry_type='income' then gross-tax else 0 end);
  end if;
  if tax > 0 then
    insert into public.gl_lines values
      (item.property_id, journal, 3, case when item.entry_type='income' then '2100' else '1200' end,
       case when item.entry_type='income' then 0 else tax end,
       case when item.entry_type='income' then tax else 0 end);
  end if;
end;
$$;

create function public.netpos_post_cashbook_to_gl()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op <> 'INSERT' then
    if tg_op = 'DELETE' then raise exception 'Posted cashbook entries must be reversed'; end if;
    if (to_jsonb(new) - array['bank_status','bank_reference','destination_bank_status','destination_bank_reference','updated_at'])
       is distinct from
       (to_jsonb(old) - array['bank_status','bank_reference','destination_bank_status','destination_bank_reference','updated_at'])
    then raise exception 'Posted cashbook entries must be reversed'; end if;
    return new;
  end if;
  if new.vat_amount > new.amount then raise exception 'VAT cannot exceed the transaction amount'; end if;
  perform public.netpos_gl_from_cashbook(new);
  return new;
end;
$$;

-- Preserve existing cashbook records. Legacy descriptions remain visible on the journal.
-- Journal invalid historical VAT at gross and flag it for review without changing cashbook history.
do $$
declare item public.finance_entries;
begin
  for item in select * from public.finance_entries loop
    perform public.netpos_gl_from_cashbook(item);
  end loop;
end;
$$;

-- One opening balance per cash account, held by its original property.
create function public.netpos_gl_opening(account public.bank_accounts)
returns void language plpgsql security definer set search_path = '' as $$
declare journal uuid; effective_date date;
begin
  if account.opening_balance = 0 then return; end if;
  select least(account.created_at::date, coalesce(min(entry_date),account.created_at::date))
    into effective_date from public.finance_entries
    where account_id=account.id or destination_account_id=account.id;
  insert into public.gl_journals(property_id,posting_date,memo)
    values(account.property_id,effective_date,'Opening balance: '||left(account.account_name,120))
    returning id into journal;
  insert into public.gl_lines values
    (account.property_id,journal,1,'B-'||upper(account.id::text),greatest(account.opening_balance,0),greatest(-account.opening_balance,0)),
    (account.property_id,journal,2,'3000',greatest(-account.opening_balance,0),greatest(account.opening_balance,0));
end;
$$;
select public.netpos_gl_opening(account) from public.bank_accounts account;

create function public.netpos_gl_opening_on_create()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform public.netpos_gl_opening(new);
  return new;
end;
$$;
create trigger write_finance_opening_balance after insert on public.bank_accounts
  for each row execute function public.netpos_gl_opening_on_create();

create trigger cashbook_gl_insert after insert on public.finance_entries
  for each row execute function public.netpos_post_cashbook_to_gl();
create trigger cashbook_gl_protect before update or delete on public.finance_entries
  for each row execute function public.netpos_post_cashbook_to_gl();

create function public.netpos_reverse_cashbook(original_id uuid, posting_day date, reason text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare original public.finance_entries; reversal uuid;
begin
  select * into original from public.finance_entries where id=original_id;
  if not found or not public.netpos_can_manage_finance(original.property_id) then raise exception 'Cashbook entry unavailable'; end if;
  if original.reversal_of is not null or posting_day is null or posting_day<original.entry_date
    or length(trim(coalesce(reason,''))) not between 1 and 450 then raise exception 'Enter a valid reversal reason and date'; end if;
  insert into public.finance_entries(property_id,account_id,destination_account_id,entry_date,
    entry_type,category,description,payment_method,reference,amount,vat_amount,created_by,reversal_of)
    values(original.property_id,
      case when original.entry_type='transfer' then original.destination_account_id else original.account_id end,
      case when original.entry_type='transfer' then original.account_id end,
      posting_day,
      case when original.entry_type='transfer' then 'transfer' when original.entry_type='income' then 'expense' else 'income' end,
      original.category,'Reversal: '||trim(reason),original.payment_method,original.reference,
      original.amount,least(original.vat_amount,original.amount),auth.uid(),original.id)
    on conflict (reversal_of) do nothing returning id into reversal;
  if reversal is null then select id into reversal from public.finance_entries where reversal_of=original.id; end if;
  return reversal;
end;
$$;

create function public.netpos_post_gl_journal(target_property uuid, posting_day date, description text, details jsonb, request_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare item record; line_no integer := 0; debit_total numeric := 0; credit_total numeric := 0;
begin
  if not public.netpos_can_manage_finance(target_property) then raise exception 'Finance access required'; end if;
  if request_id is null or jsonb_typeof(details) is distinct from 'array'
     or jsonb_array_length(details) not between 2 and 100 then raise exception 'Enter 2 to 100 journal lines'; end if;
  insert into public.gl_journals(id,property_id,posting_date,memo,created_by)
    values(request_id,target_property,posting_day,trim(description),auth.uid())
    on conflict (id) do nothing;
  if not found then
    if not exists (select 1 from public.gl_journals where id=request_id and property_id=target_property
      and posting_date=posting_day and memo=trim(description) and created_by=auth.uid() and finance_entry_id is null
      and reverses_id is null and (select jsonb_agg(jsonb_build_object('code',account_code,'debit',debit,'credit',credit) order by line_number)
        from public.gl_lines where journal_id=request_id)=details) then raise exception 'Journal request already used with different details'; end if;
    return request_id;
  end if;
  for item in select * from jsonb_to_recordset(details) as row(code text,debit numeric,credit numeric) loop
    if item.debit is null or item.credit is null or round(item.debit,2) <> item.debit or round(item.credit,2) <> item.credit or
      not exists (select 1 from public.gl_accounts where property_id=target_property and code=item.code and is_active and not is_control)
      then raise exception 'Use active non-control accounts and valid amounts'; end if;
    line_no := line_no+1;
    insert into public.gl_lines values(target_property,request_id,line_no,item.code,item.debit,item.credit);
    debit_total := debit_total+item.debit;
    credit_total := credit_total+item.credit;
  end loop;
  if debit_total <> credit_total then raise exception 'Journal debits must equal credits'; end if;
  return request_id;
end;
$$;

create function public.netpos_reverse_gl_journal(target_journal uuid, posting_day date, reason text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare original public.gl_journals; reversal uuid;
begin
  select * into original from public.gl_journals where id=target_journal;
  if not found or not public.netpos_can_manage_finance(original.property_id) then raise exception 'Journal unavailable'; end if;
  if original.finance_entry_id is not null or original.reverses_id is not null
    or posting_day < original.posting_date
    or exists (select 1 from public.gl_lines line join public.gl_accounts account
      on account.property_id=line.property_id and account.code=line.account_code
      where line.journal_id=target_journal and account.is_control)
    then raise exception 'Only manual journals can be reversed here, on or after their posting date'; end if;
  insert into public.gl_journals(property_id,posting_date,memo,reverses_id,created_by)
    values(original.property_id,posting_day,trim(reason),target_journal,auth.uid()) returning id into reversal;
  insert into public.gl_lines
    select property_id,reversal,line_number,account_code,credit,debit from public.gl_lines where journal_id=target_journal;
  return reversal;
end;
$$;

create function public.netpos_trial_balance(target_property uuid, through_day date, from_day date default null)
returns table(code text, name text, kind text, debit numeric, credit numeric)
language sql security invoker set search_path = '' as $$
  select account.code,account.name,account.kind,
    coalesce(sum(line.debit) filter (where journal.posting_date <= through_day and (from_day is null or journal.posting_date >= from_day)),0),
    coalesce(sum(line.credit) filter (where journal.posting_date <= through_day and (from_day is null or journal.posting_date >= from_day)),0)
  from public.gl_accounts account
  left join public.gl_lines line on line.property_id=account.property_id and line.account_code=account.code
  left join public.gl_journals journal on journal.id=line.journal_id
  where account.property_id=target_property group by account.code,account.name,account.kind order by account.code;
$$;

revoke all on function public.netpos_seed_gl_chart(uuid), public.netpos_seed_gl_property(),
  public.netpos_seed_gl_account_link(), public.netpos_gl_from_cashbook(public.finance_entries),
  public.netpos_gl_opening(public.bank_accounts), public.netpos_gl_opening_on_create(),
  public.netpos_post_cashbook_to_gl(), public.netpos_reverse_cashbook(uuid,date,text), public.netpos_post_gl_journal(uuid,date,text,jsonb,uuid),
  public.netpos_reverse_gl_journal(uuid,date,text), public.netpos_trial_balance(uuid,date,date) from public;
grant execute on function public.netpos_reverse_cashbook(uuid,date,text), public.netpos_post_gl_journal(uuid,date,text,jsonb,uuid),
  public.netpos_reverse_gl_journal(uuid,date,text), public.netpos_trial_balance(uuid,date,date) to authenticated;

commit;
