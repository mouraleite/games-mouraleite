-- =============================================================================
-- games-mouraleite: dados iniciais
-- (antes criados por cada navegador: seedDefaultMissions / seedDefaultPrizes)
-- O script de migração do Firestore sobrescreve missões e prêmios com os
-- valores reais de produção (upsert pelo id).
-- =============================================================================

-- Níveis: script.js linhas 2285-2292 (gasto até max_spent => aquele nível).
-- Obs.: Diamante tem multiplicador 1.0 no app atual (menor que Platina 2.0);
-- mantido igual para não mudar regra na migração. Revisar com o RH.
insert into public.ranks (name, sort_order, min_spent, max_spent, icon, css_class, multiplier) values
  ('Iniciante', 1,     0,   500, 'fa-seedling', 'rank-iniciante', 1.0),
  ('Bronze',    2,   501,  1500, 'fa-medal',    'rank-bronze',    1.1),
  ('Prata',     3,  1501,  3000, 'fa-award',    'rank-prata',     1.2),
  ('Ouro',      4,  3001,  6000, 'fa-trophy',   'rank-ouro',      1.5),
  ('Platina',   5,  6001, 10000, 'fa-crown',    'rank-platina',   2.0),
  ('Diamante',  6, 10001,  null, 'fa-gem',      'rank-diamante',  1.0)
on conflict (name) do update set
  sort_order = excluded.sort_order, min_spent = excluded.min_spent,
  max_spent = excluded.max_spent, icon = excluded.icon,
  css_class = excluded.css_class, multiplier = excluded.multiplier;

-- Missões de sistema: script.js linhas 1286-1291.
insert into public.missions (id, name, description, frequency, points, icon, color, validation_type, active, surprise) values
  ('sys_checkin',    'Check-in Diário',          'Garanta seu ponto diário apenas acessando o portal.', 'daily',   1,  'fa-calendar-check',  '#1976d2', 'button', true, false),
  ('sys_lunch',      'Integração entre Times',   'Almoço com você + 2 pessoas de departamentos diferentes.', 'weekly', 5, 'fa-people-arrows', '#f57c00', 'photo', true, false),
  ('sys_reuniao',    'Reunião de Integração',    'Participe de um encontro com colegas de outro setor.', 'weekly',  8,  'fa-handshake',       '#4caf50', 'photo',  true, false),
  ('sys_embaixador', 'Embaixador Digital',       'Compartilhe o novo lançamento da Moura Leite no seu LinkedIn pessoal.', 'monthly', 15, 'fa-brands fa-linkedin', '#0077b5', 'link', true, false),
  ('sys_vivaengage', 'Engajamento Viva Engage',  'Faça uma postagem no Viva Engage da empresa.', 'monthly', 12, 'fa-share-nodes', '#7b2cbf', 'link', true, false),
  ('sys_jogos',      'Dinâmica de Jogos',        'Participe da dinâmica de interação dos nossos jogos de tabuleiro durante a semana. Procure o Alex ou a Mariana do RH para alinhar o dia e horário.', 'weekly', 20, 'fa-people-group', '#F1863B', 'photo', true, false)
on conflict (id) do nothing;

-- Prêmios padrão: script.js linhas 1722-1726.
insert into public.prizes (id, name, points, icon, color, active, sort_order) values
  ('prize_caneca',  'Caneca Personalizada', 450, 'fa-mug-hot',      '#f39c12', true, 1),
  ('prize_caderno', 'Caderno de Anotações', 300, 'fa-book',         '#1976d2', true, 2),
  ('prize_garrafa', 'Garrafa Térmica',      650, 'fa-bottle-water', '#2ecc71', true, 3),
  ('prize_bone',    'Boné Moura Leite',     300, 'svg-cap',         '#9b59b6', true, 4),
  ('prize_oculos',  'Óculos de Sol',        450, 'fa-glasses',      '#e74c3c', true, 5)
on conflict (id) do nothing;

-- Administradores: preencher com os e-mails Entra definidos (Fase 0, item 7)
-- e rodar DEPOIS do import de usuários ou do primeiro login dessas pessoas.
-- update public.profiles set is_admin = true
--  where email in ('pessoa1@mouraleite.com.br', 'pessoa2@mouraleite.com.br');
