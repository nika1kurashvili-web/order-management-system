-- Nick, 2026-12-13: once an Easy order is "return_pending" (უნდა დაბრუნდეს), Easy must not change it
-- any more. Easy sometimes still shows such a parcel as "ჩაბარებულია" and the team registers the
-- return again, so flipping it back to "delivered" counts it wrong.
-- After return_pending the ONLY automatic change is -> returned (POS "არ ჩაბარდა" scan, trigger
-- nexo_pos_return_mark_returned, unchanged). Everything else is done by hand by the team.
-- Change: "ჩაბარებულია" from Easy now moves ONLY shipping -> delivered (return_pending is left as is
-- and the function answers 'skipped_return_pending'). OnWay (nexo_mark_onway_delivered) is not touched.
-- Safe to run again.
begin;

create or replace function public.nexo_mark_easy_delivered(p_tracking text)
returns text language plpgsql security definer set search_path = ''
as $$
declare
  target public.orders%rowtype;
  matches integer;
  previous_marker text;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Server authorization required';
  end if;
  if nullif(btrim(p_tracking), '') is null then return 'no_tracking'; end if;

  select count(*) into matches from public.orders
    where btrim(tracking_code) = btrim(p_tracking) and delivery_method::text = 'easy';
  if matches = 0 then return 'not_found'; end if;
  if matches > 1 then return 'ambiguous'; end if;

  select * into target from public.orders
    where btrim(tracking_code) = btrim(p_tracking) and delivery_method::text = 'easy'
    for update;
  if target.status = 'delivered' then return 'already_delivered'; end if;
  if target.status::text <> 'shipping' then
    return 'skipped_' || coalesce(target.status::text, 'null');
  end if;

  previous_marker := current_setting('nexo.onway_result_order', true);
  perform set_config('nexo.onway_result_order', target.id::text, true);
  update public.orders set status = 'delivered' where id = target.id;
  perform set_config('nexo.onway_result_order', coalesce(previous_marker, ''), true);
  return 'updated';
end $$;
revoke all on function public.nexo_mark_easy_delivered(text) from public, anon, authenticated;
grant execute on function public.nexo_mark_easy_delivered(text) to service_role;

commit;

-- Rollback: re-run section 3 of 202611130001_easy_courier.sql (shipping or return_pending -> delivered).
