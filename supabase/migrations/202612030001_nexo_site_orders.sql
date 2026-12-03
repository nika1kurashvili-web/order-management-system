-- Orders from the new shop (nexo.ge) land here, marked source = 'nexo.ge' (badge "NEXO.GE").
-- Only car accessories come over (appliances stay on the shop, Nick 2026-12-03).
-- The shop calls public.nexo_site_order(p_key, p_order) with its own key (public.nexo_site_check,
-- from the shop's nexo_site_sync.sql). One call per order: if the order is already here, nothing
-- changes (operators own it from then on). Stock is not touched: it drops when the warehouse
-- rings the order through the POS, as with every other order.
begin;

alter table public.orders add column if not exists source text not null default 'operator';
alter table public.orders add column if not exists site_number text;
create unique index if not exists orders_site_number_key on public.orders (site_number) where site_number is not null;

create or replace function public.nexo_site_order(p_key text, p_order jsonb)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_num text := nullif(pg_catalog.btrim(p_order ->> 'site_number'), '');
  v_row public.orders%rowtype;
  v_owner uuid;
  v_item jsonb;
  v_pid uuid;
  v_vid uuid;
begin
  perform public.nexo_site_check(p_key);
  if v_num is null then raise exception 'site_number required'; end if;

  select * into v_row from public.orders where site_number = v_num;
  if found then
    return pg_catalog.jsonb_build_object('id', v_row.id, 'order_number', v_row.order_number, 'existing', true);
  end if;

  -- the order is filed under the first active admin (site orders have no operator)
  select id into v_owner from public.profiles where role = 'admin' and active order by created_at limit 1;

  insert into public.orders (customer_name, customer_phone, customer_city, customer_city_id, customer_address, customer_comment,
                             payment_type, delivery_method, package_weight, subtotal, delivery_fee, discount, total,
                             created_by, status, source, site_number)
  values (left(coalesce(p_order ->> 'name', ''), 200), left(coalesce(p_order ->> 'phone', ''), 40),
          left(coalesce(p_order ->> 'city', ''), 120), nullif((p_order ->> 'city_id')::int, 0),
          left(coalesce(p_order ->> 'address', ''), 300), left(coalesce(p_order ->> 'comment', ''), 1000),
          case when coalesce((p_order ->> 'cod')::boolean, true) then 'cod' else 'prepaid' end,
          case when p_order ->> 'delivery_method' in ('onway', 'easy', 'private_courier', 'warehouse_pickup') then p_order ->> 'delivery_method' else 'onway' end,
          coalesce((p_order ->> 'weight')::numeric, 0),
          coalesce((p_order ->> 'subtotal')::numeric, 0), coalesce((p_order ->> 'shipping')::numeric, 0),
          coalesce((p_order ->> 'discount')::numeric, 0), coalesce((p_order ->> 'total')::numeric, 0),
          v_owner, 'current', 'nexo.ge', v_num)
  returning * into v_row;

  for v_item in select * from pg_catalog.jsonb_array_elements(coalesce(p_order -> 'items', '[]'::jsonb)) loop
    v_pid := null; v_vid := null;
    begin v_pid := nullif(v_item ->> 'product_id', '')::uuid; exception when others then v_pid := null; end;
    begin v_vid := nullif(v_item ->> 'variant_id', '')::uuid; exception when others then v_vid := null; end;
    insert into public.order_items (order_id, product_id, product_name, variant_id, variant_name, quantity, unit_price, weight_kg)
    values (v_row.id, v_pid, left(coalesce(v_item ->> 'name', ''), 300), v_vid, nullif(left(coalesce(v_item ->> 'variant_name', ''), 200), ''),
            greatest(1, coalesce((v_item ->> 'qty')::int, 1)), coalesce((v_item ->> 'price')::numeric, 0), nullif((v_item ->> 'weight')::numeric, 0));
  end loop;

  return pg_catalog.jsonb_build_object('id', v_row.id, 'order_number', v_row.order_number, 'existing', false);
end $$;

revoke all on function public.nexo_site_order(text, jsonb) from public;
grant execute on function public.nexo_site_order(text, jsonb) to anon, authenticated;

commit;
