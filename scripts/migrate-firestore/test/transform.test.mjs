// Teste da migração: transformação + carga num Postgres embutido (PGlite) com
// todas as migrações do Supabase, validando restrições, saldo e cooldown.
//
// Rodar (na pasta scripts/migrate-firestore):
//   npm install          (ou só: npm i --no-save @electric-sql/pglite@0.3)
//   npm test
// Opcional: PGLITE_FROM=<pasta com node_modules/@electric-sql/pglite>
import { pathToFileURL, fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { transform, renderReport } from '../transform.mjs';
import { raw, NOW } from './fixture.mjs';

let pass = 0; let fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(cond ? 'PASS' : 'FAIL', name, cond ? '' : extra); };
const j = (x) => JSON.stringify(x);

// ----------------------------------------------------------------------------
// 1. Transformação
// ----------------------------------------------------------------------------
const out = transform(raw, { now: NOW, adminEmails: ['ana@mouraleite.com.br'] });
const r = out.report;
const ana = out.profiles.find((p) => p.email === 'ana@mouraleite.com.br');
const bruno = out.profiles.find((p) => p.email === 'bruno@mouraleite.com.br');
const anaTx = out.transactions.filter((t) => t.user_email === ana.email);
const brunoTx = out.transactions.filter((t) => t.user_email === bruno.email);

check('ignora e-mail de fora do domínio', r.skippedUsers.length === 1 && r.skippedUsers[0].email === 'externo@gmail.com', j(r.skippedUsers));
check('importa 3 perfis (inclui admin genérico)', out.profiles.length === 3, out.profiles.length);
check('e-mail pelo id do documento', !!bruno);
check('sem senha/CPF', out.profiles.every((p) => !('password' in p) && !('cpf' in p)));
check('admin pela lista ADMIN_EMAILS', ana.is_admin && !out.profiles.find((p) => p.email === 'admin@mouraleite.com.br').is_admin);
check('admissão dd/mm/aaaa', ana.admission === '2020-06-05', ana.admission);
check('última visita', ana.last_visit === '2026-12-09', ana.last_visit);
check('cadastro incompleto sem dept/diretoria', bruno.profile_completed === false && ana.profile_completed === true);
check('remove duplicata exata', r.duplicatesRemoved === 1, r.duplicatesRemoved);
check('item antigo sem valor (Almoço) = 5 -> sys_lunch', anaTx.some((t) => t.description === 'Missão: Almoço Moura Leite' && t.amount === 5 && t.mission_id === 'sys_lunch'));
check('Moura Coins reconhecido', anaTx.some((t) => t.mission_id === 'sys_reuniao' && t.amount === 8));
check('status desconhecido -> Concluído', r.unknownStatus.length === 1);
check('item irreconhecível -> legado 0', r.unparsedItems.length === 1 && anaTx.some((t) => t.kind === 'legacy' && t.description === 'Item estranho sem valor'));
check('prêmio identificado', anaTx.some((t) => t.kind === 'prize' && t.prize_id === 'prize_garrafa' && t.amount === -650));
check('boost com período do mês', anaTx.some((t) => t.kind === 'boost' && t.period_key === '2026-12'));
check('ajuste administrativo', anaTx.some((t) => t.kind === 'admin_adjust' && t.amount === -5));
const praise = anaTx.find((t) => t.kind === 'praise_sent');
check('elogio enviado: missão e colega', praise && praise.mission_id === 'm_elogio' && praise.counterpart_email === 'bruno@mouraleite.com.br' && praise.period_key === '2026-12', j(praise));
check('elogio recebido', brunoTx.some((t) => t.kind === 'praise_received' && t.amount === 10 && t.counterpart_email === 'ana@mouraleite.com.br'));
check('período semanal ISO', anaTx.some((t) => t.mission_id === 'm_foto' && t.period_key === '2026-W50'));
check('repetição no mesmo período marcada', r.repeatedInPeriod === 2 && anaTx.filter((t) => t.cooldown_reset).length === 2, r.repeatedInPeriod);
check('marcador do período atual (reunião W50)', r.cooldownMarkers.length === 1 && anaTx.some((t) => t.legacy?.cooldown_marker && t.mission_id === 'sys_reuniao' && t.period_key === '2026-W50' && t.amount === 0), j(r.cooldownMarkers));
check('sem marcador quando já há lançamento (check-in hoje)', !anaTx.some((t) => t.legacy?.cooldown_marker && t.mission_id === 'sys_checkin'));
check('foto repetida unificada', r.duplicatePhotos === 1 && out.evidences.filter((e) => e.user_email === ana.email).length === 1);
check('lançamento aponta p/ foto mantida', anaTx.filter((t) => t.evidence_legacy_id === 'ev1').length === 2);
check('foto ausente reportada', r.missingEvidence.length === 1 && r.missingEvidence[0].evidenceId === 'ev404');
check('foto embutida no histórico vira evidência', out.evidences.some((e) => e.user_email === bruno.email) && brunoTx.some((t) => t.evidence_legacy_id?.startsWith('hist:')));
check('legacy sem base64', out.transactions.every((t) => !JSON.stringify(t.legacy).includes('base64')));
const sum = (txs) => txs.filter((t) => !['Recusado', 'Cancelado'].includes(t.status)).reduce((s, t) => s + t.amount, 0);
check('saldo da Ana mantido (30) com ajuste', ana.points === 30 && sum(anaTx) === 30 && r.balanceAdjustments.some((a) => a.email === ana.email && a.ajuste === 694), j(r.balanceAdjustments));
check('saldo do Bruno fecha sem ajuste', bruno.points === 30 && sum(brunoTx) === 30 && !r.balanceAdjustments.some((a) => a.email === bruno.email));
// Regra do site antigo: todo negativo não recusado conta (prêmio 650 + boost 50 + ajuste admin 5).
check('gasto e nível (650+50+5 -> Bronze)', ana.coins_spent === 705 && ana.rank_name === 'Bronze', `${ana.coins_spent} ${ana.rank_name}`);
{
  // Ajuste de saldo da migração negativo NÃO conta como gasto.
  const o = transform({ users: [{ __id: 'dora@mouraleite.com.br', username: 'Dora', points: 0,
    history: [{ item: 'Missão: Check-in Diário (+50 ML Coins)', status: 'Concluído', serverTime: Date.parse('2026-12-01T12:00:00Z') }] }] }, { now: NOW });
  const dora = o.profiles[0];
  check('ajuste da migração negativo não vira gasto', dora && dora.coins_spent === 0 && o.report.balanceAdjustments[0]?.ajuste === -50, j([dora?.coins_spent, o.report.balanceAdjustments]));
  // E-mail externo só entra se autorizado.
  const ext = { users: [{ __id: 'fulana@gmail.com', username: 'Fulana', points: 3, history: [] }] };
  check('externo ignorado sem autorização', transform(ext, { now: NOW }).profiles.length === 0);
  check('externo importado com EXTERNAL_EMAILS', transform(ext, { now: NOW, externalEmails: ['Fulana@Gmail.com'] }).profiles[0]?.points === 3);
}
check('recusado não conta no gasto', bruno.coins_spent === 0);
check('contadores: maior valor', ana.lunch_count === 2 && ana.reuniao_count === 1 && bruno.games_count === 1, j([ana.lunch_count, ana.reuniao_count, bruno.games_count]));
check('boost ativo mantido', ana.boost_active_until === '2026-12-11T10:00:00.000Z');
check('mural sem duplicata e sem regerar existente', out.feed.filter((f) => f.user_email === ana.email).length === 1 && out.feed.find((f) => f.user_email === ana.email).created_at === '2026-07-01T15:00:05.000Z');
check('mural sem usuário reportado', r.unmatchedFeed.length === 1 && out.feed.some((f) => f.user_email === null));
check('prêmio inválido ignorado; desconto inválido limpo', r.skippedPrizes.length === 1 && out.prizes.find((p) => p.id === 'prize_caneca').discount_type === '');
check('imagem do prêmio separada', out.prizes.find((p) => p.id === 'prize_garrafa')._image?.startsWith('data:image/png') && out.prizes.find((p) => p.id === 'prize_garrafa').icon === null);
check('missão de sistema editada no Firestore prevalece', out.missions.find((m) => m.id === 'sys_jogos').description === 'Editada pelo admin');
// Ana (extrato não fecha) e o admin genérico (1500 sem histórico)
check('relatório gerado', renderReport(r).includes('Ajustes de saldo (2)'), r.balanceAdjustments.map((a) => a.email).join(','));

// ----------------------------------------------------------------------------
// 2. Carga no Postgres (PGlite) com as migrações reais
// ----------------------------------------------------------------------------
const loadPglite = async () => {
  const from = process.env.PGLITE_FROM;
  if (from) {
    const base = path.join(path.resolve(from), 'node_modules', '@electric-sql', 'pglite');
    return {
      PGlite: (await import(pathToFileURL(path.join(base, 'dist', 'index.js')))).PGlite,
      citext: (await import(pathToFileURL(path.join(base, 'dist', 'contrib', 'citext.js')))).citext,
    };
  }
  return { PGlite: (await import('@electric-sql/pglite')).PGlite, citext: (await import('@electric-sql/pglite/contrib/citext')).citext };
};

let pg;
try { pg = await loadPglite(); } catch (e) { console.log('\n(PGlite não instalado: pulando a carga no banco)', e.message); }
if (pg) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const migDir = path.resolve(here, '../../../supabase/migrations');
  const db = new pg.PGlite({ extensions: { citext: pg.citext } });
  await db.exec(`
    create role anon nologin; create role authenticated nologin;
    create schema auth; create schema extensions; create schema storage;
    create table auth.users(id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
    grant usage on schema auth to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;
    create table storage.buckets(id text primary key, name text, public bool, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid);
    alter table storage.objects enable row level security;
    create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name,'/'))[1:array_length(string_to_array(name,'/'),1)-1] $$;
    grant usage on schema storage to authenticated; grant select, insert on storage.objects to authenticated;
    create publication supabase_realtime;
    grant usage on schema public to anon, authenticated; grant usage on schema extensions to anon, authenticated;
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated;`);
  for (const f of fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort()) await db.exec(fs.readFileSync(path.join(migDir, f), 'utf8'));
  const q = async (sql, p) => (await db.query(sql, p)).rows;
  const insert = async (table, row, ret = 'id') => {
    const cols = Object.keys(row);
    const vals = cols.map((c) => (row[c] !== null && typeof row[c] === 'object' ? JSON.stringify(row[c]) : row[c]));
    return (await q(`insert into public.${table} (${cols.join(',')}) values (${cols.map((_, i) => `$${i + 1}`).join(',')}) returning ${ret}`, vals))[0];
  };
  const strip = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => !k.startsWith('_')));

  // O banco usa o relógio real (now()). Para testar o bloqueio do período
  // atual, acrescenta uma usuária com lançamentos feitos "agora".
  const t0 = Date.now() - 60000;
  const rawDb = structuredClone(raw);
  rawDb.users.push({
    __id: 'carla@mouraleite.com.br', username: 'Carla Dias', dept: 'obras', diretoria: 'engenharia', points: 0,
    history: [
      { user: 'Carla Dias', item: 'Missão: Check-in Diário (+1 ML Coins)', status: 'Concluído', serverTime: t0 },
      { user: 'Carla Dias', item: 'Boost de Pontos 2x (24h) (-50 ML Coins)', status: 'Ativo', serverTime: t0 },
      { user: 'Carla Dias', item: 'Elogio enviado para: Bruno Lima (Missão: Elogie um colega) (+0 ML Coins)', status: 'Concluído', praisedUser: 'bruno@mouraleite.com.br', serverTime: t0 },
    ],
  });
  const outDb = transform(rawDb, { adminEmails: ['ana@mouraleite.com.br', 'carla@mouraleite.com.br'] });

  // Mesma sequência do import.mjs
  let err = null;
  try {
    for (const m of outDb.missions) await q(`insert into missions select * from json_populate_record(null::missions, $1) on conflict (id) do update set name=excluded.name, description=excluded.description, frequency=excluded.frequency, points=excluded.points, validation_type=excluded.validation_type`, [JSON.stringify({ created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...strip(m) })]);
    for (const p of outDb.prizes) await q(`insert into prizes select * from json_populate_record(null::prizes, $1) on conflict (id) do update set name=excluded.name, points=excluded.points, quantity=excluded.quantity, image_path=excluded.image_path, icon=excluded.icon`, [JSON.stringify({ created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...strip(p), image_path: p._image ? `legacy/${p.id}.png` : null })]);
    const idByEmail = new Map();
    for (const p of outDb.profiles) idByEmail.set(p.email, (await insert('profiles', p)).id);
    const evId = new Map();
    for (const e of outDb.evidences) {
      const uid = idByEmail.get(e.user_email);
      evId.set(e.legacy_id, (await insert('evidences', { user_id: uid, mission_id: e.mission_id, storage_path: `legacy/${uid}/${e.legacy_id}.jpg`, sha256: e.sha256, legacy_id: e.legacy_id, created_at: e.created_at })).id);
    }
    for (const t of outDb.transactions) {
      await insert('transactions', {
        user_id: idByEmail.get(t.user_email), kind: t.kind, mission_id: t.mission_id, prize_id: t.prize_id, description: t.description,
        amount: t.amount, status: t.status, period_key: t.period_key, cooldown_reset: t.cooldown_reset,
        evidence_id: t.evidence_legacy_id ? evId.get(t.evidence_legacy_id) : null, link: t.link,
        counterpart_id: t.counterpart_email ? idByEmail.get(t.counterpart_email) : null, reject_reason: t.reject_reason, legacy: t.legacy, created_at: t.created_at,
      });
    }
    for (const f of outDb.feed) await insert('social_feed', { user_id: f.user_email ? idByEmail.get(f.user_email) : null, user_name: f.user_name, action: f.action, icon: f.icon, created_at: f.created_at });
    for (const l of outDb.logs) await insert('mission_logs', { user_id: l.user_email ? idByEmail.get(l.user_email) : null, mission_id: l.mission_id, success: l.success, reason: l.reason, created_at: l.created_at });
  } catch (e) { err = e.message; }
  check('carga respeita todas as restrições do banco', !err, err);

  if (!err) {
    const rows = await q(`select p.email, p.points, p.coins_spent,
        coalesce(sum(t.amount) filter (where t.status not in ('Recusado','Cancelado')),0)::int as ledger,
        coalesce(sum(-t.amount) filter (where t.status not in ('Recusado','Cancelado') and t.amount<0 and not coalesce((t.legacy->>'migration_adjustment')::boolean,false)),0)::int as spent
      from profiles p left join transactions t on t.user_id=p.id group by p.id`);
    check('saldo = soma do extrato (todos)', rows.every((x) => x.points === x.ledger && x.coins_spent === x.spent), j(rows));

    // Primeiro login: vincula o perfil importado (saldo e admin preservados).
    const [anaAuth] = await q(`insert into auth.users(email) values ('ana@mouraleite.com.br') returning id`);
    const anaRow = (await q(`select points, is_admin from profiles where auth_user_id=$1`, [anaAuth.id]))[0];
    check('login vincula perfil importado', anaRow?.points === 30 && anaRow.is_admin === true, j(anaRow));
    // Carla fez check-in, boost e elogio "agora": o novo app deve bloquear a repetição.
    const [carlaAuth] = await q(`insert into auth.users(email) values ('carla@mouraleite.com.br') returning id`);
    await db.exec(`select set_config('request.jwt.claim.sub', '${carlaAuth.id}', false); set role authenticated;`);
    const r1 = (await q(`select complete_mission('sys_checkin') r`))[0].r;
    check('check-in de hoje já migrado bloqueia repetição', r1.code === 'already_completed', j(r1));
    const r2 = (await q(`select buy_boost() r`))[0].r;
    check('boost do mês já migrado bloqueia repetição', r2.code === 'already_used_this_month', j(r2));
    const r3 = (await q(`select complete_mission('m_elogio', null, 'https://engage.cloud.microsoft/y', (select id from profiles where email='bruno@mouraleite.com.br')) r`))[0].r;
    check('elogio do mês já migrado bloqueia repetição', r3.code === 'already_completed', j(r3));
    const r4 = (await q(`select count(*)::int n from admin_recalculate_balances(false)`))[0].n;
    check('conferência do admin sem divergências', r4 === 0, r4);
    await db.exec('reset role;');
  }
}

console.log(`\n${pass} passaram, ${fail} falharam`);
process.exit(fail ? 1 : 0);
