-- Reuse the bank account register and its existing property-scoped finance policy.
grant select, insert on public.bank_accounts to authenticated;
alter table public.bank_accounts
  add column account_kind text not null default 'bank'
    check (account_kind in ('bank', 'petty_cash')),
  add constraint bank_accounts_property_identity unique (property_id, id);

create unique index bank_accounts_one_petty_cash_per_property
  on public.bank_accounts (property_id) where account_kind = 'petty_cash';

alter table public.finance_entries
  drop constraint finance_entries_entry_type_check,
  add constraint finance_entries_entry_type_check
    check (entry_type in ('income', 'expense', 'payout', 'transfer')),
  add column account_id uuid,
  add column destination_account_id uuid,
  add column destination_bank_status text not null default 'unmatched'
    check (destination_bank_status in ('unmatched', 'matched', 'excluded')),
  add column destination_bank_reference text,
  add constraint finance_entries_source_account
    foreign key (property_id, account_id) references public.bank_accounts(property_id, id),
  add constraint finance_entries_destination_account
    foreign key (property_id, destination_account_id) references public.bank_accounts(property_id, id),
  add constraint finance_entries_transfer_shape check (
    (entry_type = 'transfer' and account_id is not null and destination_account_id is not null
      and account_id <> destination_account_id and vat_amount = 0)
    or (entry_type <> 'transfer' and destination_account_id is null)
  );

create index finance_entries_account_date on public.finance_entries(account_id, entry_date);
create index finance_entries_destination_date on public.finance_entries(destination_account_id, entry_date)
  where destination_account_id is not null;

insert into public.bank_accounts (property_id, account_name, bank_name, currency_code, account_kind)
select id, 'Petty Cash', 'Cash on hand', currency_code, 'petty_cash'
from public.properties where is_active
on conflict do nothing;

insert into public.bank_accounts (property_id, account_name, bank_name, account_number_masked, currency_code)
select id, bank_name || ' •' || right(account_digits, 4), bank_name,
       '••••' || right(account_digits, 4), currency_code
from (
  select id, trim(bank_name) as bank_name, currency_code,
         regexp_replace(coalesce(bank_account_number, ''), '[^0-9]', '', 'g') as account_digits
  from public.properties where is_active
) as configured
where bank_name <> '' and length(account_digits) >= 4
on conflict do nothing;
