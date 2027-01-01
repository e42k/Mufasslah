create table if not exists public.menu_order_rate_limits (
  ip_hash text primary key,
  window_started_at timestamptz not null,
  request_count integer not null default 0 check (request_count >= 0),
  updated_at timestamptz not null default now()
);

alter table public.menu_order_rate_limits enable row level security;
revoke all on table public.menu_order_rate_limits from public, anon, authenticated, service_role;

create index if not exists menu_order_rate_limits_updated_at_idx
  on public.menu_order_rate_limits (updated_at);

create or replace function public.consume_menu_order_rate_limit(p_ip_hash text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_count integer;
begin
  if p_ip_hash is null or length(p_ip_hash) <> 64 or p_ip_hash !~ '^[0-9a-f]{64}$' then
    return false;
  end if;

  insert into public.menu_order_rate_limits(ip_hash, window_started_at, request_count, updated_at)
  values (p_ip_hash, now(), 1, now())
  on conflict (ip_hash) do update
    set window_started_at = case
          when public.menu_order_rate_limits.window_started_at <= now() - interval '10 minutes' then now()
          else public.menu_order_rate_limits.window_started_at
        end,
        request_count = case
          when public.menu_order_rate_limits.window_started_at <= now() - interval '10 minutes' then 1
          else public.menu_order_rate_limits.request_count + 1
        end,
        updated_at = now()
  returning request_count into v_count;

  if mod(v_count, 8) = 0 then
    delete from public.menu_order_rate_limits
    where updated_at < now() - interval '2 days';
  end if;

  return v_count <= 8;
end;
$function$;

revoke all on function public.consume_menu_order_rate_limit(text) from public, anon, authenticated;
grant execute on function public.consume_menu_order_rate_limit(text) to service_role;
