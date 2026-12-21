-- =============================================================================
-- Carregamento do portal em uma única chamada.
--
-- 1) public.load_portal(): devolve, num único JSON, tudo o que a tela inicial
--    precisa (perfil, missões, prêmios, perfis/ranking e extrato). Antes eram
--    3 rodadas de consultas, e o extrato do admin vinha em 5 páginas.
--    É SECURITY INVOKER: as próprias regras de RLS de cada tabela decidem o
--    que volta. Admin recebe todos os perfis e todo o extrato; usuário comum
--    recebe só o próprio perfil e extrato, e o ranking público (get_ranking).
--    A coluna `legacy` (histórico bruto da migração) não é enviada.
--
-- 2) As regras de leitura de missões, prêmios e extrato passam a avaliar
--    is_admin()/current_profile_id() uma vez por consulta (subselect), e não
--    uma vez por linha.
-- =============================================================================

drop policy if exists transactions_read on public.transactions;
create policy transactions_read on public.transactions
  for select to authenticated
  using (user_id = (select private.current_profile_id()) or (select private.is_admin()));

drop policy if exists missions_read on public.missions;
create policy missions_read on public.missions
  for select to authenticated
  using ((select private.current_profile_id()) is not null);

drop policy if exists prizes_read on public.prizes;
create policy prizes_read on public.prizes
  for select to authenticated
  using ((select private.current_profile_id()) is not null);

create or replace function public.load_portal()
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with me as (
    select p.* from public.profiles p where p.auth_user_id = (select auth.uid())
  ), adm as (
    select coalesce((select is_admin and not disabled from me), false) as is_admin
  )
  select jsonb_build_object(
    'profile', (select to_jsonb(me) from me),
    'missions', coalesce((select jsonb_agg(to_jsonb(m) order by m.created_at, m.id)
                            from public.missions m), '[]'::jsonb),
    'prizes', coalesce((select jsonb_agg(to_jsonb(z) order by z.sort_order, z.id)
                          from public.prizes z), '[]'::jsonb),
    'profiles', case when (select is_admin from adm)
                  then coalesce((select jsonb_agg(to_jsonb(p) order by p.username, p.id)
                                   from public.profiles p), '[]'::jsonb)
                end,
    'ranking', case when not (select is_admin from adm)
                 then coalesce((select jsonb_agg(to_jsonb(r)) from public.get_ranking() r), '[]'::jsonb)
               end,
    'transactions', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', t.id, 'user_id', t.user_id, 'kind', t.kind,
               'mission_id', t.mission_id, 'prize_id', t.prize_id,
               'description', t.description, 'amount', t.amount, 'status', t.status,
               'period_key', t.period_key, 'cooldown_reset', t.cooldown_reset,
               'evidence_id', t.evidence_id, 'link', t.link,
               'counterpart_id', t.counterpart_id, 'reject_reason', t.reject_reason,
               'created_at', t.created_at)
             order by t.created_at desc, t.id)
        from public.transactions t
       where (select is_admin from adm) or t.user_id = (select id from me)
    ), '[]'::jsonb)
  )
  where exists (select 1 from me)
$$;

revoke all on function public.load_portal() from public, anon;
grant execute on function public.load_portal() to authenticated;
