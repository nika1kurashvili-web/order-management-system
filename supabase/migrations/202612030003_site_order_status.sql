-- nexo.ge orders: when Orders sends one to OnWay/Easy (or it is delivered/cancelled), the shop learns it.
-- 1) nexo_site_order_status(p_key, p_numbers): the shop asks (with its own key) for status + tracking of its orders.
-- 2) a row trigger pings the shop (keyless /api/supa-ping, same as for POS products) when such an order's
--    status or tracking code changes; the shop then pulls with its key. The shop sends no SMS for these
--    changes (Orders already sent it).
-- 3) nexo_site_ping() now calls https://nexo.ge (the site moved from test.nexo.ge on 2026-12-03).
begin;

create or replace function public.nexo_site_order_status(p_key text, p_numbers text[])
returns jsonb language plpgsql security definer set search_path = ''
as $$
begin
  perform public.nexo_site_check(p_key);
  return coalesce((
    select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'site_number', o.site_number, 'order_number', o.order_number, 'status', o.status,
             'tracking', coalesce(o.tracking_code, ''), 'delivery_method', o.delivery_method))
      from public.orders o
     where o.source = 'nexo.ge' and o.site_number = any(p_numbers)), '[]'::jsonb);
end $$;
revoke all on function public.nexo_site_order_status(text, text[]) from public;
grant execute on function public.nexo_site_order_status(text, text[]) to anon, authenticated;

create extension if not exists pg_net with schema extensions;
create or replace function public.nexo_site_ping() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform net.http_post(url := 'https://nexo.ge/api/supa-ping', body := '{}'::jsonb, timeout_milliseconds := 3000);
  return null;
exception when others then return null;  -- never block a sale or an order update
end $$;

drop trigger if exists nexo_site_order_ping on public.orders;
create trigger nexo_site_order_ping after update of status, tracking_code on public.orders
  for each row when (new.source = 'nexo.ge' and (old.status is distinct from new.status or old.tracking_code is distinct from new.tracking_code))
  execute function public.nexo_site_ping();

commit;
