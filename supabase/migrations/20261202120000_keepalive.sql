create or replace function public.keepalive()
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select pg_catalog.now();
$$;

revoke all on function public.keepalive() from public;
grant execute on function public.keepalive() to anon;
