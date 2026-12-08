begin;

create table public.finance_account_properties (
  property_id uuid not null references public.properties(id),
  account_id uuid not null references public.bank_accounts(id) on delete cascade,
  primary key (property_id, account_id)
);
create index finance_account_properties_by_account
  on public.finance_account_properties(account_id, property_id);

insert into public.finance_account_properties(property_id, account_id)
select property_id, id from public.bank_accounts;

create function public.netpos_register_finance_account_property()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.finance_account_properties(property_id, account_id)
  values (new.property_id, new.id);
  return new;
end;
$$;
revoke all on function public.netpos_register_finance_account_property() from public;

create trigger register_finance_account_property
after insert on public.bank_accounts
for each row execute function public.netpos_register_finance_account_property();

alter table public.finance_entries
  drop constraint finance_entries_source_account,
  drop constraint finance_entries_destination_account,
  add constraint finance_entries_source_account
    foreign key (property_id, account_id) references public.finance_account_properties(property_id, account_id),
  add constraint finance_entries_destination_account
    foreign key (property_id, destination_account_id) references public.finance_account_properties(property_id, account_id);

alter table public.finance_account_properties enable row level security;
grant select, insert on public.finance_account_properties to authenticated;

create policy "Read finance account links for permitted properties"
on public.finance_account_properties for select to authenticated
using (public.netpos_can_manage_finance(property_id));

create policy "Read accounts linked to permitted properties"
on public.bank_accounts for select to authenticated using (
  exists (
    select 1 from public.finance_account_properties link
    where link.account_id = id
      and public.netpos_can_manage_finance(link.property_id)
  )
);

create function public.netpos_can_view_full_finance_account(requested_account_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.finance_account_properties link
    where link.account_id = requested_account_id
      and public.netpos_can_manage_finance(link.property_id)
  ) and not exists (
    select 1 from public.finance_account_properties link
    where link.account_id = requested_account_id
      and not public.netpos_can_manage_finance(link.property_id)
  );
$$;
revoke all on function public.netpos_can_view_full_finance_account(uuid) from public;
grant execute on function public.netpos_can_view_full_finance_account(uuid) to authenticated;

create policy "Link active bank accounts to permitted properties in the same currency"
on public.finance_account_properties for insert to authenticated with check (
  public.netpos_can_manage_finance(property_id)
  and public.netpos_can_view_full_finance_account(account_id)
  and exists (
    select 1 from public.bank_accounts account
    join public.properties property on property.id = finance_account_properties.property_id
    where account.id = finance_account_properties.account_id
      and account.account_kind = 'bank' and account.is_active and property.is_active
      and account.currency_code = property.currency_code
  )
);

create view public.finance_account_register with (security_invoker = true) as
select account.*,
       public.netpos_can_view_full_finance_account(account.id) as full_ledger_access
from public.bank_accounts account;
grant select on public.finance_account_register to authenticated;

commit;
