-- POS return "არ ჩაბარდა" -> orders.nexo.ge order becomes "returned".
-- Problem: the POS scanner sometimes stores the tracking as "nexoge151", sometimes as
-- "EASYNEXOGE151", so the exact text match with orders.tracking_code failed
-- (example: order EASYNEXOGE151 stayed "return_pending" after the POS return of 2026-11-28).
-- Fix (Nick, 2026-12-02): match by the DIGITS ONLY, for OnWay and Easy alike.
--   * letters, dashes, spaces and case are ignored on both sides
--   * if several orders share the same digits, only those still "shipping" /
--     "return_pending" are considered; if that is still more than one -> 'ambiguous'
--     (nothing is changed, the row in nexo_pos_return_log says so)
-- Safe to run again.
begin;

create or replace function public.nexo_tracking_digits(p text)
returns text language sql immutable set search_path = ''
as $$ select nullif(pg_catalog.regexp_replace(coalesce(p, ''), '[^0-9]', '', 'g'), '') $$;

create index if not exists orders_tracking_digits_idx
  on public.orders (public.nexo_tracking_digits(tracking_code))
  where delivery_method::text in ('onway', 'easy');

create or replace function public.nexo_pos_return_mark_returned()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  trk text;
  dig text;
  matches integer;
  open_matches integer;
  target public.orders%rowtype;
  previous_marker text;
  outcome text;
begin
  begin
    select nullif(pg_catalog.btrim(tracking_code), '') into trk from public.pos_sales where id = new.sale_id;
    dig := public.nexo_tracking_digits(trk);
    if trk is null then
      outcome := 'no_tracking';
    elsif dig is null then
      outcome := 'no_digits';
    else
      select count(*) into matches from public.orders
        where public.nexo_tracking_digits(tracking_code) = dig and delivery_method::text in ('onway', 'easy');
      select count(*) into open_matches from public.orders
        where public.nexo_tracking_digits(tracking_code) = dig and delivery_method::text in ('onway', 'easy')
          and status::text in ('shipping', 'return_pending');
      if matches = 0 then outcome := 'not_found';
      elsif open_matches > 1 then outcome := 'ambiguous';
      elsif open_matches = 0 and matches > 1 then outcome := 'ambiguous_closed';
      else
        select * into target from public.orders
          where public.nexo_tracking_digits(tracking_code) = dig and delivery_method::text in ('onway', 'easy')
            and (open_matches = 0 or status::text in ('shipping', 'return_pending'))
          limit 1 for update;
        if target.status::text = 'returned' then outcome := 'already_returned';
        elsif target.status::text not in ('shipping', 'return_pending') then
          outcome := 'skipped_' || target.status::text;
        else
          previous_marker := current_setting('nexo.pos_return_order', true);
          perform set_config('nexo.pos_return_order', target.id::text, true);
          update public.orders set status = 'returned' where id = target.id;
          perform set_config('nexo.pos_return_order', coalesce(previous_marker, ''), true);
          outcome := 'returned';
        end if;
      end if;
    end if;
    insert into public.nexo_pos_return_log (return_id, tracking, result)
      values (new.id, trk, outcome || case when target.id is not null then ' #' || target.order_number::text else '' end);
  exception when others then
    begin
      insert into public.nexo_pos_return_log (return_id, tracking, result)
        values (new.id, trk, 'error: ' || sqlerrm);
    exception when others then null;
    end;
  end;
  return null;
end $$;

commit;

-- Check what happened to recent POS returns:
--   select * from public.nexo_pos_return_log order by id desc limit 20;
