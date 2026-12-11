-- =============================================================================
-- Ajustes apontados pelo Supabase Performance Advisor
-- =============================================================================

-- auth.uid() avaliado uma vez por consulta (e não por linha).
drop policy if exists profiles_read_own on public.profiles;
create policy profiles_read_own on public.profiles
  for select to authenticated
  using (auth_user_id = (select auth.uid()) or (select private.is_admin()));

-- Índices para chaves estrangeiras (joins e ON DELETE).
create index if not exists evidences_mission_idx         on public.evidences (mission_id);
create index if not exists profiles_rank_name_idx        on public.profiles (rank_name);
create index if not exists transactions_counterpart_idx  on public.transactions (counterpart_id);
create index if not exists transactions_evidence_idx     on public.transactions (evidence_id);
create index if not exists transactions_mission_idx      on public.transactions (mission_id);
create index if not exists transactions_prize_id_idx     on public.transactions (prize_id);
create index if not exists transactions_rejected_by_idx  on public.transactions (rejected_by);
