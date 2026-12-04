alter table public.quotations
  add column rate_plan_id uuid references public.rate_plans(id);
