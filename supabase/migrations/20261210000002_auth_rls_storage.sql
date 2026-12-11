-- =============================================================================
-- games-mouraleite: identidade, RLS, Storage e Realtime
-- Regra geral: o navegador só LÊ dados (próprios ou públicos). Tudo que mexe
-- em pontos, cooldown, estoque ou perfil passa pelas RPCs de 0003.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Helpers de identidade (usados nas políticas e nas RPCs)
-- -----------------------------------------------------------------------------
-- Perfil do usuário logado; null se não logado, sem perfil ou desativado.
create or replace function private.current_profile_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select p.id
  from public.profiles p
  where p.auth_user_id = auth.uid()
    and not p.disabled
$$;

create or replace function private.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select p.is_admin
    from public.profiles p
    where p.auth_user_id = auth.uid()
      and not p.disabled
  ), false)
$$;

revoke all on schema private from public;
grant usage on schema private to authenticated;
revoke all on all functions in schema private from public, anon, authenticated;
grant execute on function private.current_profile_id() to authenticated;
grant execute on function private.is_admin() to authenticated;

-- -----------------------------------------------------------------------------
-- Novo usuário no Supabase Auth (login Microsoft):
--   * recusa e-mails fora de @mouraleite.com.br
--   * vincula ao perfil importado do Firestore pelo e-mail, ou cria um novo
--     (profile_completed = false -> o front pede dept/diretoria/datas)
-- -----------------------------------------------------------------------------
create or replace function private.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := lower(coalesce(new.email, new.raw_user_meta_data->>'email', ''));
  v_name  text := coalesce(nullif(new.raw_user_meta_data->>'full_name', ''),
                           nullif(new.raw_user_meta_data->>'name', ''),
                           split_part(v_email, '@', 1));
begin
  if v_email !~ '^[^@\s]+@mouraleite\.com\.br$' then
    raise exception 'Acesso permitido apenas para e-mails @mouraleite.com.br'
      using errcode = '42501';
  end if;

  update public.profiles
     set auth_user_id = new.id
   where email = v_email::extensions.citext
     and auth_user_id is null;

  if not found then
    insert into public.profiles (auth_user_id, email, username, profile_completed)
    values (new.id, v_email, v_name, false)
    on conflict (email) do nothing;
  end if;

  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.handle_new_auth_user();

-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------
alter table public.ranks        enable row level security;
alter table public.profiles     enable row level security;
alter table public.missions     enable row level security;
alter table public.prizes       enable row level security;
alter table public.evidences    enable row level security;
alter table public.transactions enable row level security;
alter table public.social_feed  enable row level security;
alter table public.mission_logs enable row level security;

-- Nada é acessível sem login.
revoke all on all tables in schema public from anon;

-- ranks: leitura para todos os logados
create policy ranks_read on public.ranks
  for select to authenticated using (true);

-- profiles: cada um lê o próprio perfil; admin lê todos.
-- Ranking e lista de colegas vêm de public.get_ranking() (sem dados pessoais).
-- Sem políticas de escrita: alterações só via RPC.
create policy profiles_read_own on public.profiles
  for select to authenticated
  using (auth_user_id = auth.uid() or private.is_admin());

-- missions / prizes: leitura para logados; escrita só admin (CRUD direto).
create policy missions_read on public.missions
  for select to authenticated using (private.current_profile_id() is not null);
create policy missions_admin_insert on public.missions
  for insert to authenticated with check (private.is_admin());
create policy missions_admin_update on public.missions
  for update to authenticated using (private.is_admin()) with check (private.is_admin());
create policy missions_admin_delete on public.missions
  for delete to authenticated using (private.is_admin());

create policy prizes_read on public.prizes
  for select to authenticated using (private.current_profile_id() is not null);
create policy prizes_admin_insert on public.prizes
  for insert to authenticated with check (private.is_admin());
create policy prizes_admin_update on public.prizes
  for update to authenticated using (private.is_admin()) with check (private.is_admin());
create policy prizes_admin_delete on public.prizes
  for delete to authenticated using (private.is_admin());

-- transactions / evidences: dono ou admin lê; escrita só via RPC.
create policy transactions_read on public.transactions
  for select to authenticated
  using (user_id = private.current_profile_id() or private.is_admin());

create policy evidences_read on public.evidences
  for select to authenticated
  using (user_id = private.current_profile_id() or private.is_admin());

-- social_feed: leitura para logados; escrita só pelo servidor.
create policy social_feed_read on public.social_feed
  for select to authenticated using (private.current_profile_id() is not null);

-- mission_logs: só admin lê.
create policy mission_logs_admin_read on public.mission_logs
  for select to authenticated using (private.is_admin());

-- Defesa extra: authenticated não tem privilégio de escrita onde não há RPC/política.
revoke insert, update, delete on public.ranks, public.profiles, public.evidences,
  public.transactions, public.social_feed, public.mission_logs from authenticated;

-- -----------------------------------------------------------------------------
-- Storage
--   evidences: privado; cada usuário envia só na própria pasta (<auth.uid()>/...);
--              dono e admin leem (via signed URL).
--   prizes:    público para leitura; só admin envia/altera/apaga.
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('evidences', 'evidences', false, 5242880,
     array['image/jpeg','image/png','image/webp','image/heic','image/heif']),
  ('prizes', 'prizes', true, 2097152,
     array['image/jpeg','image/png','image/webp','image/svg+xml'])
on conflict (id) do nothing;

create policy evidences_upload_own on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'evidences'
    and (storage.foldername(name))[1] = auth.uid()::text
    and private.current_profile_id() is not null
  );

create policy evidences_read_own_or_admin on storage.objects
  for select to authenticated
  using (
    bucket_id = 'evidences'
    and ((storage.foldername(name))[1] = auth.uid()::text or private.is_admin())
  );

create policy prizes_admin_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'prizes' and private.is_admin());
create policy prizes_admin_update on storage.objects
  for update to authenticated
  using (bucket_id = 'prizes' and private.is_admin())
  with check (bucket_id = 'prizes' and private.is_admin());
create policy prizes_admin_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'prizes' and private.is_admin());

-- -----------------------------------------------------------------------------
-- Realtime (substitui os onSnapshot). As políticas RLS acima valem também
-- para os eventos: cada usuário só recebe a própria linha de profiles.
-- -----------------------------------------------------------------------------
alter publication supabase_realtime add table
  public.missions, public.prizes, public.social_feed, public.profiles;
