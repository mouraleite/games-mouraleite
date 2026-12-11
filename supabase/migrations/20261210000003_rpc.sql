-- =============================================================================
-- games-mouraleite: regras de negócio no servidor (RPCs)
-- Substituem a lógica que hoje roda no navegador (script.js) e grava pontos
-- direto no Firestore. Todas usam o relógio do servidor em America/Sao_Paulo.
--
-- Convenção de retorno: jsonb.
--   sucesso      -> {"ok": true, ...}
--   regra violada-> {"ok": false, "code": "...", "message": "..."}  (para o front exibir)
--   sem permissão/sem login -> exceção (erro HTTP)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Helpers internos (schema private: não expostos na API)
-- -----------------------------------------------------------------------------
create or replace function private.fail(p_code text, p_message text, p_extra jsonb default '{}'::jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object('ok', false, 'code', p_code, 'message', p_message) || p_extra
$$;

-- Chave do período da missão, no fuso de Brasília.
--   daily   -> 2026-12-10
--   weekly  -> 2026-W50 (semana ISO, como getWeekNumber do script.js)
--   monthly -> 2026-12
--   once    -> once
create or replace function private.period_key(p_frequency text, p_at timestamptz default now())
returns text
language sql
stable
set search_path = ''
as $$
  select case p_frequency
    when 'daily'   then to_char(p_at at time zone 'America/Sao_Paulo', 'YYYY-MM-DD')
    when 'weekly'  then to_char(p_at at time zone 'America/Sao_Paulo', 'IYYY-"W"IW')
    when 'monthly' then to_char(p_at at time zone 'America/Sao_Paulo', 'YYYY-MM')
    else 'once'
  end
$$;

create or replace function private.local_today()
returns date
language sql
stable
set search_path = ''
as $$
  select (now() at time zone 'America/Sao_Paulo')::date
$$;

-- Nível para um total gasto (primeiro nível cujo teto comporta o gasto).
create or replace function private.rank_for(p_spent int)
returns public.ranks
language sql
stable
set search_path = ''
as $$
  select r.*
  from public.ranks r
  where r.max_spent is null or p_spent <= r.max_spent
  order by r.sort_order
  limit 1
$$;

-- Multiplicador atual: nível x 2 se o boost estiver ativo.
create or replace function private.current_multiplier(p_profile public.profiles)
returns numeric
language sql
stable
set search_path = ''
as $$
  select (private.rank_for(p_profile.coins_spent)).multiplier
       * case when p_profile.boost_active_until > now() then 2 else 1 end
$$;

-- Ajusta o total gasto, recalcula o nível e publica no mural se subiu.
create or replace function private.apply_spend(p_profile_id uuid, p_delta int)
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_old_rank public.ranks;
  v_new_rank public.ranks;
  v_profile  public.profiles;
begin
  select * into v_profile from public.profiles where id = p_profile_id for update;
  v_old_rank := private.rank_for(v_profile.coins_spent);

  update public.profiles
     set coins_spent = greatest(0, coins_spent + p_delta)
   where id = p_profile_id
  returning * into v_profile;

  v_new_rank := private.rank_for(v_profile.coins_spent);

  update public.profiles set rank_name = v_new_rank.name where id = p_profile_id;

  if v_new_rank.sort_order > v_old_rank.sort_order then
    insert into public.social_feed (user_id, user_name, action, icon)
    values (p_profile_id, v_profile.username,
            'atingiu o nível ' || v_new_rank.name || '! 🚀', v_new_rank.icon)
    on conflict (user_id, action) do nothing;
  end if;

  return v_new_rank.name;
end;
$$;

-- Contadores das conquistas (missões de sistema).
create or replace function private.bump_counter(p_profile_id uuid, p_mission_id text, p_delta int)
returns void
language plpgsql
set search_path = ''
as $$
begin
  update public.profiles set
    lunch_count      = case when p_mission_id = 'sys_lunch'      then greatest(0, lunch_count      + p_delta) else lunch_count end,
    reuniao_count    = case when p_mission_id = 'sys_reuniao'    then greatest(0, reuniao_count    + p_delta) else reuniao_count end,
    linkedin_count   = case when p_mission_id = 'sys_embaixador' then greatest(0, linkedin_count   + p_delta) else linkedin_count end,
    vivaengage_count = case when p_mission_id = 'sys_vivaengage' then greatest(0, vivaengage_count + p_delta) else vivaengage_count end,
    games_count      = case when p_mission_id = 'sys_jogos'      then greatest(0, games_count      + p_delta) else games_count end
  where id = p_profile_id
    and p_mission_id in ('sys_lunch','sys_reuniao','sys_embaixador','sys_vivaengage','sys_jogos');
end;
$$;

create or replace function private.require_profile()
returns uuid
language plpgsql
stable
set search_path = ''
as $$
declare
  v_id uuid := private.current_profile_id();
begin
  if v_id is null then
    raise exception 'Usuário não autenticado ou desativado' using errcode = '42501';
  end if;
  return v_id;
end;
$$;

create or replace function private.require_admin()
returns uuid
language plpgsql
stable
set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'Apenas administradores podem executar esta ação' using errcode = '42501';
  end if;
  return private.current_profile_id();
end;
$$;

-- =============================================================================
-- RPCs de usuário
-- =============================================================================

-- Ranking e lista de colegas (para o elogio). Sem dados pessoais além do
-- e-mail corporativo. Admins e desativados ficam de fora (como hoje).
create or replace function public.get_ranking()
returns table (id uuid, username text, email text, dept text, diretoria text,
               points int, rank_name text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_profile();
  return query
    select p.id, p.username, p.email::text, p.dept, p.diretoria, p.points, p.rank_name
    from public.profiles p
    where not p.is_admin and not p.disabled
    order by p.points desc, p.username;
end;
$$;

-- Primeiro acesso via Microsoft: completa o cadastro.
create or replace function public.complete_profile(
  p_username text, p_dept text, p_diretoria text, p_birth date, p_admission date)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.require_profile();
begin
  if coalesce(trim(p_dept), '') = '' or coalesce(trim(p_diretoria), '') = '' then
    return private.fail('missing_fields', 'Informe departamento e diretoria.');
  end if;

  update public.profiles
     set username          = coalesce(nullif(trim(p_username), ''), username),
         dept              = trim(p_dept),
         diretoria         = trim(p_diretoria),
         birth             = p_birth,
         admission         = p_admission,
         profile_completed = true
   where id = v_me;

  return jsonb_build_object('ok', true);
end;
$$;

-- Visita diária (dias de acesso / conquistas). Idempotente no mesmo dia.
-- Obs.: no app atual "streak" também só incrementa (não zera ao pular dia).
create or replace function public.register_visit()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me    uuid := private.require_profile();
  v_today date := private.local_today();
  v_p     public.profiles;
begin
  update public.profiles
     set streak      = streak + 1,
         visit_count = visit_count + 1,
         last_visit  = v_today
   where id = v_me
     and last_visit is distinct from v_today
  returning * into v_p;

  if v_p.id is null then
    select * into v_p from public.profiles where id = v_me;
  end if;

  return jsonb_build_object('ok', true, 'visit_count', v_p.visit_count, 'streak', v_p.streak);
end;
$$;

-- Registra a foto já enviada ao Storage (bucket evidences, pasta <auth.uid()>/).
-- O front calcula o SHA-256 do arquivo comprimido (como hoje) para bloquear
-- reenvio da mesma foto pelo mesmo usuário.
create or replace function public.register_evidence(
  p_storage_path text, p_sha256 text, p_mission_id text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.require_profile();
  v_id uuid;
begin
  if p_storage_path is null
     or split_part(p_storage_path, '/', 1) <> auth.uid()::text then
    return private.fail('invalid_path', 'Caminho da evidência inválido.');
  end if;

  if not exists (
    select 1 from storage.objects o
    where o.bucket_id = 'evidences' and o.name = p_storage_path
  ) then
    return private.fail('file_not_found', 'Arquivo da evidência não encontrado. Envie a foto novamente.');
  end if;

  if exists (select 1 from public.evidences e where e.user_id = v_me and e.sha256 = p_sha256) then
    return private.fail('duplicate_photo',
      'Esta foto já foi enviada anteriormente por você. Tire uma nova foto para comprovar esta missão.');
  end if;

  insert into public.evidences (user_id, mission_id, storage_path, sha256)
  values (v_me, p_mission_id, p_storage_path, p_sha256)
  returning id into v_id;

  return jsonb_build_object('ok', true, 'evidence_id', v_id);
end;
$$;

-- Conclui uma missão. Valida tudo no servidor: missão ativa e não expirada,
-- cooldown do período, evidência/link/elogio e multiplicador (nível + boost).
create or replace function public.complete_mission(
  p_mission_id  text,
  p_evidence_id uuid default null,
  p_link        text default null,
  p_praised_id  uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me       uuid := private.require_profile();
  v_profile  public.profiles;
  v_mission  public.missions;
  v_praised  public.profiles;
  v_key      text;
  v_earned   int := 0;
  v_status   text;
  v_kind     text := 'mission';
  v_desc     text;
  v_tx_id    uuid;
begin
  select * into v_mission from public.missions where id = p_mission_id;

  if v_mission.id is null or not v_mission.active then
    insert into public.mission_logs (user_id, mission_id, success, reason)
    values (v_me, p_mission_id, false, 'mission_unavailable');
    return private.fail('mission_unavailable', 'Esta missão não está disponível.');
  end if;

  if v_mission.expires_at is not null and v_mission.expires_at <= now() then
    insert into public.mission_logs (user_id, mission_id, success, reason)
    values (v_me, p_mission_id, false, 'mission_expired');
    return private.fail('mission_expired', 'O prazo desta missão terminou.');
  end if;

  v_key := private.period_key(v_mission.frequency);

  if exists (
    select 1 from public.transactions t
    where t.user_id = v_me and t.mission_id = p_mission_id and t.period_key = v_key
      and t.kind in ('mission','praise_sent') and not t.cooldown_reset
  ) then
    insert into public.mission_logs (user_id, mission_id, success, reason)
    values (v_me, p_mission_id, false, 'already_completed');
    return private.fail('already_completed', 'Você já completou esta missão neste período.');
  end if;

  select * into v_profile from public.profiles where id = v_me for update;

  -- Validação por tipo
  case v_mission.validation_type
    when 'photo' then
      if p_evidence_id is null or not exists (
        select 1 from public.evidences e where e.id = p_evidence_id and e.user_id = v_me
      ) then
        return private.fail('evidence_required', 'Envie a foto de comprovação.');
      end if;
      if exists (select 1 from public.transactions t where t.evidence_id = p_evidence_id) then
        return private.fail('evidence_used', 'Esta foto já foi usada em outra missão.');
      end if;
      v_status := 'Validando';

    when 'link' then
      if coalesce(p_link, '') !~* '^https?://\S+$' then
        return private.fail('invalid_link', 'Informe um link válido (começando com http).');
      end if;
      v_status := 'Validando';

    when 'praise' then
      if coalesce(p_link, '') !~* '^https?://\S+$'
         or (p_link !~* 'engage' and p_link !~* 'yammer') then
        return private.fail('invalid_link', 'Por favor, insira um link válido do Viva Engage.');
      end if;
      select * into v_praised from public.profiles
       where id = p_praised_id and not disabled and not is_admin;
      if v_praised.id is null or v_praised.id = v_me then
        return private.fail('invalid_colleague', 'Selecione um colega válido.');
      end if;
      v_kind   := 'praise_sent';
      v_status := 'Concluído';

    else -- button
      v_status := 'Concluído';
  end case;

  -- Pontos: quem elogia não ganha; o elogiado ganha o valor base da missão.
  if v_kind = 'mission' then
    v_earned := floor(v_mission.points * private.current_multiplier(v_profile));
    v_desc   := 'Missão: ' || v_mission.name;
  else
    v_desc   := 'Elogio enviado para: ' || v_praised.username || ' (Missão: ' || v_mission.name || ')';
  end if;

  begin
    insert into public.transactions
      (user_id, kind, mission_id, description, amount, status, period_key,
       evidence_id, link, counterpart_id)
    values
      (v_me, v_kind, v_mission.id, v_desc, v_earned, v_status, v_key,
       p_evidence_id, nullif(p_link, ''), v_praised.id)
    returning id into v_tx_id;
  exception when unique_violation then
    -- Clique duplo / duas abas ao mesmo tempo.
    return private.fail('already_completed', 'Você já completou esta missão neste período.');
  end;

  update public.profiles set points = points + v_earned where id = v_me;
  perform private.bump_counter(v_me, v_mission.id, 1);

  if v_kind = 'praise_sent' then
    insert into public.transactions
      (user_id, kind, mission_id, description, amount, status, link, counterpart_id)
    values
      (v_praised.id, 'praise_received', v_mission.id,
       'Elogio recebido de: ' || v_profile.username || ' (Missão: ' || v_mission.name || ')',
       v_mission.points, 'Concluído', p_link, v_me);
    update public.profiles set points = points + v_mission.points where id = v_praised.id;
  end if;

  insert into public.mission_logs (user_id, mission_id, success)
  values (v_me, v_mission.id, true);

  return jsonb_build_object(
    'ok', true,
    'transaction_id', v_tx_id,
    'earned', v_earned,
    'status', v_status,
    'points', (select points from public.profiles where id = v_me));
end;
$$;

-- Resgate de prêmio: saldo, estoque e cooldown conferidos e debitados
-- na MESMA transação (hoje o estoque e as moedas eram gravados separados).
create or replace function public.redeem_prize(p_prize_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me        uuid := private.require_profile();
  v_prize     public.prizes;
  v_profile   public.profiles;
  v_last      timestamptz;
  v_rank      text;
begin
  select * into v_prize from public.prizes where id = p_prize_id for update;

  if v_prize.id is null or not v_prize.active then
    return private.fail('prize_unavailable', 'Este prêmio não está disponível.');
  end if;

  if v_prize.quantity = 0 then
    return private.fail('out_of_stock', 'Este prêmio está esgotado.');
  end if;

  select * into v_profile from public.profiles where id = v_me for update;

  if v_prize.cooldown_days > 0 then
    select max(t.created_at) into v_last
    from public.transactions t
    where t.user_id = v_me and t.kind = 'prize' and t.prize_id = v_prize.id
      and t.status not in ('Recusado','Cancelado');

    if v_last is not null and v_last + make_interval(days => v_prize.cooldown_days) > now() then
      return private.fail('cooldown',
        'Este prêmio ainda está no período de espera (cooldown) e não pode ser resgatado agora.',
        jsonb_build_object('available_at', v_last + make_interval(days => v_prize.cooldown_days)));
    end if;
  end if;

  if v_profile.points < v_prize.points then
    return private.fail('insufficient_funds',
      'ML Coins insuficientes! Você precisa de mais ' || (v_prize.points - v_profile.points) || ' ML Coins para este item.',
      jsonb_build_object('missing', v_prize.points - v_profile.points));
  end if;

  update public.profiles set points = points - v_prize.points where id = v_me;

  if v_prize.quantity > 0 then
    update public.prizes set quantity = quantity - 1 where id = v_prize.id;
  end if;

  insert into public.transactions (user_id, kind, prize_id, description, amount, status)
  values (v_me, 'prize', v_prize.id, v_prize.name, -v_prize.points, 'Concluído');

  v_rank := private.apply_spend(v_me, v_prize.points);

  return jsonb_build_object(
    'ok', true,
    'points', (select points from public.profiles where id = v_me),
    'rank_name', v_rank);
end;
$$;

-- Boost 2x por 24h, uma vez por mês, por 50 ML Coins.
create or replace function public.buy_boost()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_price   constant int := 50;
  v_me      uuid := private.require_profile();
  v_profile public.profiles;
  v_key     text := private.period_key('monthly');
  v_until   timestamptz := now() + interval '24 hours';
  v_rank    text;
begin
  select * into v_profile from public.profiles where id = v_me for update;

  if exists (
    select 1 from public.transactions t
    where t.user_id = v_me and t.kind = 'boost' and t.period_key = v_key and t.status <> 'Recusado'
  ) then
    return private.fail('already_used_this_month',
      'Você já usou o Boost este mês. Disponível novamente no próximo mês.');
  end if;

  if v_profile.points < c_price then
    return private.fail('insufficient_funds',
      'ML Coins insuficientes! Você precisa de mais ' || (c_price - v_profile.points) || ' ML Coins.',
      jsonb_build_object('missing', c_price - v_profile.points));
  end if;

  update public.profiles
     set points = points - c_price,
         boost_active_until = v_until
   where id = v_me;

  insert into public.transactions (user_id, kind, description, amount, status, period_key)
  values (v_me, 'boost', 'Boost de Pontos 2x (24h)', -c_price, 'Ativo', v_key);

  v_rank := private.apply_spend(v_me, c_price);

  return jsonb_build_object(
    'ok', true,
    'boost_active_until', v_until,
    'points', (select points from public.profiles where id = v_me),
    'rank_name', v_rank);
end;
$$;

-- =============================================================================
-- RPCs de administração (todas checam is_admin no servidor)
-- Missões e prêmios são editados direto nas tabelas (RLS só permite admin).
-- =============================================================================

-- Recusa um lançamento e desfaz seu efeito no saldo:
--   crédito (missão/elogio/ajuste) -> remove os pontos e o contador da missão
--   débito (prêmio/boost)          -> devolve os pontos, o estoque e o gasto do nível
-- O saldo pode ficar negativo se o usuário já gastou os pontos recusados
-- (o app antigo "zerava", o que deixava o extrato inconsistente).
create or replace function public.admin_reject_transaction(p_transaction_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin uuid := private.require_admin();
  v_tx    public.transactions;
begin
  if coalesce(trim(p_reason), '') = '' then
    return private.fail('reason_required', 'O motivo da recusa é obrigatório.');
  end if;

  select * into v_tx from public.transactions where id = p_transaction_id for update;
  if v_tx.id is null then
    return private.fail('not_found', 'Transação não encontrada.');
  end if;
  if v_tx.status in ('Recusado','Cancelado') then
    return private.fail('already_rejected', 'Esta transação já foi recusada.');
  end if;

  perform 1 from public.profiles where id = v_tx.user_id for update;

  update public.transactions
     set status = 'Recusado', reject_reason = trim(p_reason),
         rejected_by = v_admin, rejected_at = now()
   where id = v_tx.id;

  update public.profiles set points = points - v_tx.amount where id = v_tx.user_id;

  if v_tx.kind = 'mission' then
    perform private.bump_counter(v_tx.user_id, v_tx.mission_id, -1);
  elsif v_tx.kind = 'prize' then
    update public.prizes set quantity = quantity + 1
     where id = v_tx.prize_id and quantity >= 0;
    perform private.apply_spend(v_tx.user_id, v_tx.amount);  -- amount < 0
  elsif v_tx.kind = 'boost' then
    update public.profiles set boost_active_until = null where id = v_tx.user_id;
    perform private.apply_spend(v_tx.user_id, v_tx.amount);  -- amount < 0
  end if;

  return jsonb_build_object(
    'ok', true,
    'reverted', -v_tx.amount,
    'points', (select points from public.profiles where id = v_tx.user_id));
end;
$$;

-- Edição de usuário pelo admin. Mudança de saldo vira lançamento
-- "Ajuste Administrativo" no extrato (como hoje).
create or replace function public.admin_update_user(
  p_profile_id uuid, p_username text, p_dept text, p_diretoria text, p_points int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin uuid := private.require_admin();
  v_p     public.profiles;
  v_delta int;
begin
  select * into v_p from public.profiles where id = p_profile_id for update;
  if v_p.id is null then
    return private.fail('not_found', 'Usuário não encontrado.');
  end if;

  update public.profiles
     set username  = coalesce(nullif(trim(p_username), ''), username),
         dept      = p_dept,
         diretoria = p_diretoria
   where id = p_profile_id;

  v_delta := coalesce(p_points, v_p.points) - v_p.points;
  if v_delta <> 0 then
    update public.profiles set points = points + v_delta where id = p_profile_id;
    insert into public.transactions (user_id, kind, description, amount, status, counterpart_id)
    values (p_profile_id, 'admin_adjust', 'Ajuste Administrativo', v_delta, 'Concluído', v_admin);
  end if;

  return jsonb_build_object('ok', true, 'delta', v_delta);
end;
$$;

create or replace function public.admin_set_disabled(p_profile_id uuid, p_disabled boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin uuid := private.require_admin();
begin
  if p_profile_id = v_admin then
    return private.fail('self', 'Você não pode desativar a própria conta.');
  end if;
  update public.profiles set disabled = p_disabled where id = p_profile_id;
  return jsonb_build_object('ok', found);
end;
$$;

create or replace function public.admin_set_admin(p_profile_id uuid, p_is_admin boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin uuid := private.require_admin();
begin
  if p_profile_id = v_admin then
    return private.fail('self', 'Você não pode alterar o próprio perfil de administrador.');
  end if;
  update public.profiles set is_admin = p_is_admin where id = p_profile_id;
  return jsonb_build_object('ok', found);
end;
$$;

-- Exclui o usuário e todo o seu extrato. A conta Microsoft continua existindo;
-- se a pessoa entrar de novo, um perfil novo (zerado) é criado.
create or replace function public.admin_delete_user(p_profile_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin uuid := private.require_admin();
  v_auth  uuid;
begin
  if p_profile_id = v_admin then
    return private.fail('self', 'Você não pode excluir a própria conta.');
  end if;
  delete from public.profiles where id = p_profile_id returning auth_user_id into v_auth;
  if v_auth is not null then
    delete from auth.users where id = v_auth;
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

-- Libera o usuário para repetir a missão no período atual.
create or replace function public.admin_reset_cooldown(p_profile_id uuid, p_mission_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin uuid := private.require_admin();
  v_freq  text;
  v_count int;
begin
  select frequency into v_freq from public.missions where id = p_mission_id;
  if v_freq is null then
    return private.fail('not_found', 'Missão não encontrada.');
  end if;

  update public.transactions
     set cooldown_reset = true
   where user_id = p_profile_id
     and mission_id = p_mission_id
     and kind in ('mission','praise_sent')
     and period_key = private.period_key(v_freq)
     and not cooldown_reset;
  get diagnostics v_count = row_count;

  return jsonb_build_object('ok', true, 'reset', v_count);
end;
$$;

-- Conciliação: compara o saldo gravado com a soma do extrato
-- (substitui reconcileAllUsersPoints e o auditoria.html).
-- p_apply = true grava o valor do extrato no perfil.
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
           coalesce(sum(t.amount), 0)::int                              as pts,
           coalesce(sum(-t.amount) filter (where t.amount < 0), 0)::int as spent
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
             coalesce(sum(t.amount), 0)::int                              as pts,
             coalesce(sum(-t.amount) filter (where t.amount < 0), 0)::int as spent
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

-- -----------------------------------------------------------------------------
-- Permissões de execução: nada para anon; RPCs públicas só para logados.
-- -----------------------------------------------------------------------------
revoke all on all functions in schema private from public, anon, authenticated;
grant execute on function private.current_profile_id() to authenticated;
grant execute on function private.is_admin()           to authenticated;

revoke all on function
  public.get_ranking(),
  public.complete_profile(text, text, text, date, date),
  public.register_visit(),
  public.register_evidence(text, text, text),
  public.complete_mission(text, uuid, text, uuid),
  public.redeem_prize(text),
  public.buy_boost(),
  public.admin_reject_transaction(uuid, text),
  public.admin_update_user(uuid, text, text, text, int),
  public.admin_set_disabled(uuid, boolean),
  public.admin_set_admin(uuid, boolean),
  public.admin_delete_user(uuid),
  public.admin_reset_cooldown(uuid, text),
  public.admin_recalculate_balances(boolean)
from public, anon;

grant execute on function
  public.get_ranking(),
  public.complete_profile(text, text, text, date, date),
  public.register_visit(),
  public.register_evidence(text, text, text),
  public.complete_mission(text, uuid, text, uuid),
  public.redeem_prize(text),
  public.buy_boost(),
  public.admin_reject_transaction(uuid, text),
  public.admin_update_user(uuid, text, text, text, int),
  public.admin_set_disabled(uuid, boolean),
  public.admin_set_admin(uuid, boolean),
  public.admin_delete_user(uuid),
  public.admin_reset_cooldown(uuid, text),
  public.admin_recalculate_balances(boolean)
to authenticated;
