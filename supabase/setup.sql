-- Run once in the Supabase dashboard: SQL Editor → New query → paste → Run.
-- One row per user, holding their opening repertoire. Users can only reach their own row.
create table public.repertoires (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  data jsonb not null check (pg_column_size(data) < 2000000),
  updated_at timestamptz not null default now()
);
alter table public.repertoires enable row level security;

revoke all on public.repertoires from anon, authenticated;
grant select, insert, update, delete on public.repertoires to authenticated;

create policy "Own repertoire only" on public.repertoires
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- Lets a logged-in user delete their own account. Their row above is deleted with it.
create function public.delete_account() returns void
  language sql security definer set search_path = ''
  as $$ delete from auth.users where id = (select auth.uid()) $$;
revoke execute on function public.delete_account() from public, anon;
grant execute on function public.delete_account() to authenticated;
