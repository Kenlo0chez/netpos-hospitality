alter table public.bank_accounts
  drop constraint bank_accounts_account_kind_check,
  add constraint bank_accounts_account_kind_check
    check (account_kind in ('bank', 'petty_cash', 'cash_on_hand'));

create unique index bank_accounts_one_cash_on_hand_per_property
  on public.bank_accounts (property_id) where account_kind = 'cash_on_hand';

insert into public.bank_accounts (property_id, account_name, bank_name, currency_code, account_kind)
select id, 'Cash on Hand', 'Guest cash takings', currency_code, 'cash_on_hand'
from public.properties where is_active
on conflict do nothing;
