alter table public.monthly_control_items
  add column if not exists is_paid boolean not null default false,
  add column if not exists paid_at timestamptz,
  add column if not exists paid_by uuid references auth.users(id);

alter table public.monthly_control_items
  drop constraint if exists monthly_control_item_paid_state_check;

alter table public.monthly_control_items
  add constraint monthly_control_item_paid_state_check check (
    (is_paid = false and paid_at is null and paid_by is null)
    or (is_paid = true and paid_at is not null and paid_by is not null)
  );

create or replace function public.toggle_monthly_control_item_paid(
  target_item_id uuid,
  target_paid boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_household_id uuid;
  current_user_id uuid := (select auth.uid());
begin
  if current_user_id is null then
    raise exception 'authentication required';
  end if;

  select item.household_id
    into target_household_id
  from public.monthly_control_items item
  where item.id = target_item_id;

  if target_household_id is null
     or not public.is_household_member(target_household_id) then
    raise exception 'monthly control item not found or access denied';
  end if;

  update public.monthly_control_items
  set is_paid = target_paid,
      paid_at = case when target_paid then now() else null end,
      paid_by = case when target_paid then current_user_id else null end,
      updated_at = now()
  where id = target_item_id
    and household_id = target_household_id;
end;
$$;

revoke all on function public.toggle_monthly_control_item_paid(uuid, boolean) from public, anon;
grant execute on function public.toggle_monthly_control_item_paid(uuid, boolean) to authenticated;
