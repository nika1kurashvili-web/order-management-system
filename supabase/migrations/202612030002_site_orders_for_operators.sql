-- Orders from nexo.ge (source = 'nexo.ge') have no creator. Nick 2026-12-03: operators must see and
-- handle them like their own: read them, send them to OnWay / Easy (and re-send in the first 24 hours),
-- and mark them packed. Editing customer data stays as before (admins; operators only status / tracking).
-- The courier / packed functions are patched in place from their live definitions, so nothing else
-- in them changes. Idempotent: running it twice changes nothing more.
begin;

drop policy if exists orders_select_own_or_admin on public.orders;
create policy orders_select_own_or_admin on public.orders for select to authenticated
  using (public.is_active_user() and (public.is_admin() or created_by = auth.uid() or source = 'nexo.ge'));

do $$
declare
  f record;
  def text;
  patched text;
begin
  for f in select p.oid, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public'
             and p.proname in ('nexo_record_onway_result', 'nexo_record_easy_result', 'nexo_record_onway_resend', 'nexo_record_easy_resend', 'nexo_set_packed') loop
    def := pg_get_functiondef(f.oid);
    if position('nexo.ge' in def) > 0 then continue; end if;   -- already patched
    patched := replace(def, 'target.created_by is distinct from p_actor',
                            '(target.created_by is distinct from p_actor and target.source is distinct from ''nexo.ge'')');
    patched := replace(patched, 'target.created_by is distinct from actor',
                            '(target.created_by is distinct from actor and target.source is distinct from ''nexo.ge'')');
    if patched = def then raise exception 'nothing to patch in %', f.proname; end if;
    execute patched;
  end loop;
end $$;

commit;
