-- =============================================================================
-- games-mouraleite: schema base (substitui as coleções do Firestore)
--   users[]            -> profiles + transactions (history[])
--   custom_missions    -> missions
--   custom_prizes      -> prizes
--   social_feed        -> social_feed
--   mission_evidence   -> evidences (arquivo no Storage, bucket "evidences")
--   mission_logs       -> mission_logs
--   _server_time       -> removido (o servidor usa now())
-- =============================================================================

create extension if not exists citext with schema extensions;

-- Funções internas ficam fora do schema exposto pela API.
create schema if not exists private;

-- -----------------------------------------------------------------------------
-- Níveis (antes fixos no script.js, linhas 2285-2292).
-- O nível é definido pelos ML Coins GASTOS (loja + boost), não pelo saldo.
-- O cliente escolhia o primeiro nível com gasto <= max_spent.
-- -----------------------------------------------------------------------------
create table public.ranks (
  name        text primary key,
  sort_order  int  not null unique,
  min_spent   int  not null,
  max_spent   int,               -- null = sem teto
  icon        text not null,
  css_class   text not null,
  multiplier  numeric(4,2) not null default 1.0
);

-- -----------------------------------------------------------------------------
-- Perfis. O id é próprio (não é o auth.users.id) para permitir importar
-- usuários do Firestore antes de eles entrarem pela Microsoft; o vínculo com
-- auth.users é feito pelo e-mail no primeiro login (ver 0002 / trigger).
-- Sem senha e sem CPF.
-- -----------------------------------------------------------------------------
create table public.profiles (
  id                  uuid primary key default gen_random_uuid(),
  auth_user_id        uuid unique references auth.users(id) on delete set null,
  email               extensions.citext not null unique
                        check (email::text ~* '^[^@\s]+@mouraleite\.com\.br$'),
  username            text not null,
  dept                text,
  diretoria           text,
  birth               date,
  admission           date,
  points              int  not null default 0,   -- saldo atual de ML Coins
  coins_spent         int  not null default 0,   -- base do nível
  rank_name           text not null default 'Iniciante' references public.ranks(name),
  streak              int  not null default 0,
  visit_count         int  not null default 0,
  last_visit          date,
  lunch_count         int  not null default 0,
  reuniao_count       int  not null default 0,
  linkedin_count      int  not null default 0,
  vivaengage_count    int  not null default 0,
  games_count         int  not null default 0,
  boost_active_until  timestamptz,
  is_admin            boolean not null default false,
  disabled            boolean not null default false,
  profile_completed   boolean not null default false,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- Missões (custom_missions). IDs mantidos como text para preservar sys_* e os
-- IDs Date.now() já existentes.
-- -----------------------------------------------------------------------------
create table public.missions (
  id               text primary key default (extract(epoch from clock_timestamp()) * 1000)::bigint::text,
  name             text not null,
  description      text,
  frequency        text not null check (frequency in ('once','daily','weekly','monthly')),
  points           int  not null check (points >= 0),
  icon             text,
  color            text,
  validation_type  text not null default 'button'
                     check (validation_type in ('button','photo','link','praise')),
  active           boolean not null default true,
  surprise         boolean not null default false,
  duration_hours   int,
  expires_at       timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- Prêmios (custom_prizes). Imagem vai para o bucket público "prizes".
-- quantity: -1 = ilimitado, 0 = esgotado.
-- -----------------------------------------------------------------------------
create table public.prizes (
  id             text primary key default (extract(epoch from clock_timestamp()) * 1000)::bigint::text,
  name           text not null,
  points         int  not null check (points > 0),
  description    text,
  icon           text,
  color          text,
  image_path     text,           -- caminho no bucket "prizes"
  active         boolean not null default true,
  sort_order     int  not null default 0,
  quantity       int  not null default -1 check (quantity >= -1),
  cooldown_days  int  not null default 0 check (cooldown_days >= 0),
  discount_type  text not null default ''
                   check (discount_type in ('','oferta','desconto','imperdivel','limitada','promocao','especial')),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- Evidências de missão com foto. O arquivo fica em storage "evidences",
-- caminho "<auth.uid()>/<arquivo>". O hash bloqueia reenvio da mesma foto
-- pelo mesmo usuário (usuários diferentes podem usar a mesma foto de grupo).
-- -----------------------------------------------------------------------------
create table public.evidences (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references public.profiles(id) on delete cascade,
  mission_id    text references public.missions(id) on delete set null,
  storage_path  text not null unique,
  sha256        text not null,
  legacy_id     text unique,     -- id do documento em mission_evidence
  created_at    timestamptz not null default now(),
  unique (user_id, sha256)
);

-- -----------------------------------------------------------------------------
-- Extrato (substitui users.history[]). O valor fica em "amount" (com sinal),
-- e não mais embutido no texto "(+N ML Coins)".
-- period_key: chave do período da missão (ver private.period_key).
-- -----------------------------------------------------------------------------
create table public.transactions (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references public.profiles(id) on delete cascade,
  kind             text not null check (kind in
                     ('mission','praise_sent','praise_received','prize','boost','admin_adjust','legacy')),
  mission_id       text references public.missions(id) on delete set null,
  prize_id         text references public.prizes(id) on delete set null,
  description      text not null,
  amount           int  not null default 0,
  status           text not null default 'Concluído'
                     check (status in ('Concluído','Validando','Recusado','Cancelado','Ativo')),
  period_key       text,
  cooldown_reset   boolean not null default false,  -- admin liberou repetir no período
  evidence_id      uuid references public.evidences(id) on delete set null,
  link             text,
  counterpart_id   uuid references public.profiles(id) on delete set null,
  reject_reason    text,
  rejected_by      uuid references public.profiles(id) on delete set null,
  rejected_at      timestamptz,
  legacy           jsonb,        -- item original do Firestore (auditoria da migração)
  created_at       timestamptz not null default now()
);

-- Cooldown garantido pelo banco: uma conclusão por missão/período/usuário.
-- Recusas continuam bloqueando o período (mesmo comportamento de hoje);
-- o admin libera com admin_reset_cooldown (cooldown_reset = true).
create unique index transactions_mission_period_uq
  on public.transactions (user_id, mission_id, period_key)
  where kind in ('mission','praise_sent') and not cooldown_reset;

-- Boost: um por mês.
create unique index transactions_boost_month_uq
  on public.transactions (user_id, period_key)
  where kind = 'boost' and status <> 'Recusado';

create index transactions_user_created_idx on public.transactions (user_id, created_at desc);
create index transactions_created_idx      on public.transactions (created_at desc);
create index transactions_prize_idx        on public.transactions (user_id, prize_id, created_at desc) where kind = 'prize';
create index transactions_status_idx       on public.transactions (status) where status = 'Validando';

-- -----------------------------------------------------------------------------
-- Mural de conquistas (subidas de nível). Gerado só pelo servidor.
-- -----------------------------------------------------------------------------
create table public.social_feed (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid references public.profiles(id) on delete cascade,
  user_name   text not null,
  action      text not null,
  icon        text not null default 'fa-star',
  created_at  timestamptz not null default now()
);
-- Evita mural duplicado (antes era deduplicado em cada navegador).
create unique index social_feed_user_action_uq on public.social_feed (user_id, action);
create index social_feed_created_idx on public.social_feed (created_at desc);

-- -----------------------------------------------------------------------------
-- Log de tentativas de missão (auditoria). Só o servidor grava.
-- -----------------------------------------------------------------------------
create table public.mission_logs (
  id          bigint generated always as identity primary key,
  user_id     uuid references public.profiles(id) on delete set null,
  mission_id  text,
  success     boolean not null,
  reason      text,
  created_at  timestamptz not null default now()
);
create index mission_logs_user_idx on public.mission_logs (user_id, created_at desc);

-- -----------------------------------------------------------------------------
-- updated_at automático
-- -----------------------------------------------------------------------------
create or replace function private.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger profiles_touch before update on public.profiles
  for each row execute function private.touch_updated_at();
create trigger missions_touch before update on public.missions
  for each row execute function private.touch_updated_at();
create trigger prizes_touch before update on public.prizes
  for each row execute function private.touch_updated_at();
