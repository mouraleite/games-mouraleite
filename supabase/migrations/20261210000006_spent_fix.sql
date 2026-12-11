-- Conciliação: o "gasto" (base do nível) considera só resgates de prêmio e
-- boost, igual a private.apply_spend. Antes, ajustes administrativos e o ajuste
-- de saldo da migração (valores negativos) também entravam no gasto.
create or replace function public.admin_recalculate_balances(p_apply boolean default false)
returns table (profile_id uuid, email text, username text,
               stored_points int, ledger_points int,
               stored_spent int, ledger_spent int)
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_admin();

  return query
  with ledger as (
    select t.user_id,
           coalesce(sum(t.amount), 0)::int as pts,
           coalesce(sum(-t.amount) filter (where t.amount < 0 and t.kind in ('prize','boost')), 0)::int as spent
    from public.transactions t
    where t.status not in ('Recusado','Cancelado')
    group by t.user_id
  )
  select p.id, p.email::text, p.username,
         p.points, coalesce(l.pts, 0), p.coins_spent, coalesce(l.spent, 0)
  from public.profiles p
  left join ledger l on l.user_id = p.id
  where p.points <> coalesce(l.pts, 0) or p.coins_spent <> coalesce(l.spent, 0)
  order by p.username;

  if p_apply then
    with ledger as (
      select t.user_id,
             coalesce(sum(t.amount), 0)::int as pts,
             coalesce(sum(-t.amount) filter (where t.amount < 0 and t.kind in ('prize','boost')), 0)::int as spent
      from public.transactions t
      where t.status not in ('Recusado','Cancelado')
      group by t.user_id
    )
    , target as (
      select p2.id, coalesce(l.pts, 0) as pts, coalesce(l.spent, 0) as spent
      from public.profiles p2
      left join ledger l on l.user_id = p2.id
    )
    update public.profiles p
       set points      = x.pts,
           coins_spent = x.spent,
           rank_name   = (private.rank_for(x.spent)).name
      from target x
     where p.id = x.id
       and (p.points <> x.pts or p.coins_spent <> x.spent);
  end if;
end;
$$;

revoke all on function public.admin_recalculate_balances(boolean) from public, anon;
grant execute on function public.admin_recalculate_balances(boolean) to authenticated;
