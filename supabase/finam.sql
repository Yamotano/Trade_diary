-- Finam sync: защита от повторного импорта одной и той же сделки.
-- Выполните в Supabase → SQL Editor перед первым запуском sync-агента.
alter table public.trades add column if not exists external_id text;

create unique index if not exists trades_user_external_idx
  on public.trades (user_id, external_id);

-- Портфель: операции из брокера тоже должны быть идемпотентными.
alter table public.operations add column if not exists external_id text;

create unique index if not exists operations_user_external_idx
  on public.operations (user_id, external_id);

-- service_role обходит RLS, но табличные права всё равно нужны.
grant usage on schema public to service_role;
grant select, insert, update, delete
  on public.accounts, public.instruments, public.trades, public.journal, public.cashflows
  to service_role;
grant select, insert, update, delete
  on public.assets, public.operations
  to service_role;
grant usage, select on all sequences in schema public to service_role;
