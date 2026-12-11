-- =============================================================================
-- 1) Nível: volta à regra do site antigo.
--    "Gasto" (base do nível e do multiplicador) = soma de TODO lançamento
--    negativo não recusado: prêmio, boost e também Ajuste Administrativo
--    negativo. Só o "Ajuste de saldo da migração" (legacy.migration_adjustment)
--    fica de fora, porque não existia no site antigo.
--    Substitui a regra da migração 006 (que contava só prêmio e boost).
--
-- 2) E-mails externos autorizados: colaboradores sem e-mail corporativo podem
--    entrar se o e-mail estiver em private.allowed_external_emails. A lista é
--    preenchida direto no banco (não neste arquivo: o repositório é público).
-- =============================================================================

-- Lançamento que conta como gasto (regra única, usada em todo lugar).
create or replace function private.counts_as_spend(p_tx public.transactions)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_tx.amount < 0
     and p_tx.status not in ('Recusado','Cancelado')
     and not coalesce((p_tx.legacy->>'migration_adjustment')::boolean, false)
$$;

-- -----------------------------------------------------------------------------
-- Conciliação com a regra antiga
-- -----------------------------------------------------------------------------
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
           coalesce(sum(t.amount) filter (where t.status not in ('Recusado','Cancelado')), 0)::int as pts,
           coalesce(sum(-t.amount) filter (where private.counts_as_spend(t)), 0)::int as spent
    from public.transactions t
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
             coalesce(sum(t.amount) filter (where t.status not in ('Recusado','Cancelado')), 0)::int as pts,
             coalesce(sum(-t.amount) filter (where private.counts_as_spend(t)), 0)::int as spent
      from public.transactions t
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
-- Recusa: qualquer débito recusado (prêmio, boost ou ajuste negativo) devolve
-- também o gasto do nível.
-- -----------------------------------------------------------------------------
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
  elsif v_tx.kind = 'boost' then
    update public.profiles set boost_active_until = null where id = v_tx.user_id;
  end if;

  -- v_tx ainda tem o status anterior (não recusado): conta como gasto?
  if private.counts_as_spend(v_tx) then
    perform private.apply_spend(v_tx.user_id, v_tx.amount);  -- amount < 0
  end if;

  return jsonb_build_object(
    'ok', true,
    'reverted', -v_tx.amount,
    'points', (select points from public.profiles where id = v_tx.user_id));
end;
$$;

-- -----------------------------------------------------------------------------
-- Ajuste Administrativo negativo conta como gasto (como no site antigo).
-- -----------------------------------------------------------------------------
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
    if v_delta < 0 then
      perform private.apply_spend(p_profile_id, -v_delta);
    end if;
  end if;

  return jsonb_build_object('ok', true, 'delta', v_delta);
end;
$$;

-- -----------------------------------------------------------------------------
-- E-mails externos autorizados
-- -----------------------------------------------------------------------------
create table if not exists private.allowed_external_emails (
  email      extensions.citext primary key,
  note       text,
  created_at timestamptz not null default now()
);
revoke all on private.allowed_external_emails from public, anon, authenticated;

-- O CHECK de domínio em profiles.email não consegue consultar a lista; vira
-- um gatilho com a mesma regra + exceções autorizadas.
create or replace function private.email_permitido(p_email text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select lower(coalesce(p_email, '')) ~ '^[^@\s]+@mouraleite\.com\.br$'
      or exists (select 1 from private.allowed_external_emails a
                  where lower(a.email::text) = lower(coalesce(p_email, '')))
$$;
revoke all on function private.email_permitido(text) from public, anon, authenticated;

create or replace function private.check_profile_email()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.email_permitido(new.email::text) then
    raise exception 'E-mail não permitido: %', new.email using errcode = '23514';
  end if;
  return new;
end;
$$;

alter table public.profiles drop constraint if exists profiles_email_check;
drop trigger if exists profiles_email_check on public.profiles;
create trigger profiles_email_check
  before insert or update of email on public.profiles
  for each row execute function private.check_profile_email();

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
  if not private.email_permitido(v_email) then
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

-- Permissões (create or replace mantém as concessões; reforço explícito).
revoke all on function private.counts_as_spend(public.transactions) from public, anon, authenticated;
revoke all on function public.admin_reject_transaction(uuid, text) from public, anon;
revoke all on function public.admin_update_user(uuid, text, text, text, int) from public, anon;
revoke all on function public.admin_recalculate_balances(boolean) from public, anon;
grant execute on function public.admin_reject_transaction(uuid, text) to authenticated;
grant execute on function public.admin_update_user(uuid, text, text, text, int) to authenticated;
grant execute on function public.admin_recalculate_balances(boolean) to authenticated;

-- -----------------------------------------------------------------------------
-- Recalcula gasto e nível de todos com a regra antiga (saldo não muda).
-- -----------------------------------------------------------------------------
with spent as (
  select p.id,
         coalesce((select sum(-t.amount) from public.transactions t
                    where t.user_id = p.id and private.counts_as_spend(t)), 0)::int as v
  from public.profiles p
)
update public.profiles p
   set coins_spent = s.v,
       rank_name   = (private.rank_for(s.v)).name
  from spent s
 where p.id = s.id
   and (p.coins_spent <> s.v or p.rank_name is distinct from (private.rank_for(s.v)).name);
