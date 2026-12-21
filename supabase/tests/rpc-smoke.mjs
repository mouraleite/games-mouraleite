// Teste de fumaça das migrações num Postgres embutido (PGlite), com stubs de auth/storage do Supabase.
// Rodar: npm i @electric-sql/pglite@0.3  e  node supabase/tests/rpc-smoke.mjs supabase/migrations
import { PGlite } from '@electric-sql/pglite';
import { citext } from '@electric-sql/pglite/contrib/citext';
import fs from 'node:fs';
import path from 'node:path';

const migDir = process.argv[2];
const db = new PGlite({ extensions: { citext } });

const stub = `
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
grant usage on schema public to anon, authenticated;
grant usage on schema extensions to anon, authenticated;
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant execute on functions to anon, authenticated;
`;
await db.exec(stub);

for (const f of fs.readdirSync(migDir).filter(f => f.endsWith('.sql')).sort()) {
  try { await db.exec(fs.readFileSync(path.join(migDir, f), 'utf8')); console.log('OK  ', f); }
  catch (e) { console.log('FAIL', f, '->', e.message); process.exit(1); }
}

let pass = 0, failN = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : failN++; console.log(cond ? 'PASS' : 'FAIL', name, cond ? '' : extra); };
const q = async (sql, params) => (await db.query(sql, params)).rows;
const asUser = async (uid) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false); ${uid ? 'set role authenticated;' : ''}`); };
const rpc = async (sql) => (await q(sql))[0];
const one = async (sql) => Object.values((await q(sql))[0])[0];

// --- Auth trigger
const [alice] = await q(`insert into auth.users(email, raw_user_meta_data) values ('Alice@mouraleite.com.br','{"full_name":"Alice A"}') returning id`);
check('auth: cria perfil', (await one(`select count(*)::int from profiles where auth_user_id='${alice.id}'`)) === 1);
let err = null; try { await q(`insert into auth.users(email) values ('x@gmail.com')`); } catch (e) { err = e.message; }
check('auth: recusa domínio externo', err && err.includes('mouraleite'), err);
await q(`insert into profiles(email, username, points, profile_completed) values ('bob@mouraleite.com.br','Bob',10,true)`);
const [bob] = await q(`insert into auth.users(email) values ('bob@mouraleite.com.br') returning id`);
check('auth: vincula perfil importado', (await one(`select points from profiles where auth_user_id='${bob.id}'`)) === 10);
const [carol] = await q(`insert into auth.users(email) values ('carol@mouraleite.com.br') returning id`);
await q(`update profiles set is_admin=true where email='carol@mouraleite.com.br'`);
const aliceP = await one(`select id from profiles where auth_user_id='${alice.id}'`);
const bobP = await one(`select id from profiles where auth_user_id='${bob.id}'`);

// --- Usuário comum
await asUser(alice.id);
let r = (await rpc(`select complete_profile('Alice', 'TI', 'Financeira', '1990-01-01', '2020-01-01') r`)).r;
check('complete_profile', r.ok, JSON.stringify(r));
r = (await rpc(`select register_visit() r`)).r; check('register_visit 1', r.visit_count === 1, JSON.stringify(r));
r = (await rpc(`select register_visit() r`)).r; check('register_visit idempotente', r.visit_count === 1, JSON.stringify(r));
r = (await rpc(`select complete_mission('sys_checkin') r`)).r; check('check-in', r.ok && r.earned === 1, JSON.stringify(r));
r = (await rpc(`select complete_mission('sys_checkin') r`)).r; check('check-in repetido bloqueado', r.code === 'already_completed', JSON.stringify(r));
err = null; try { await q(`update profiles set points=99999 where auth_user_id=auth.uid()`); } catch (e) { err = e.message; }
check('RLS: não altera pontos direto', !!err, 'update passou');
err = null; try { await q(`insert into transactions(user_id,kind,description,amount) values ('${aliceP}','legacy','x',999)`); } catch (e) { err = e.message; }
check('RLS: não insere transação direto', !!err, 'insert passou');
check('RLS: só vê o próprio perfil', (await one(`select count(*)::int from profiles`)) === 1);
// Desde a migração 007 os administradores também jogam e aparecem no ranking.
check('get_ranking inclui admin (só exclui desativados)', (await one(`select count(*)::int from get_ranking()`)) === 3);
r = (await rpc(`select admin_reset_cooldown('${aliceP}','sys_checkin') r`).catch(e => ({ r: { err: e.message } }))).r;
check('admin RPC bloqueada p/ não-admin', !!r.err, JSON.stringify(r));
r = (await rpc(`select redeem_prize('prize_caderno') r`)).r; check('sem saldo', r.code === 'insufficient_funds', JSON.stringify(r));

await asUser(null); await q(`update profiles set points = 1000 where id='${aliceP}'`); await q(`update prizes set quantity=1 where id='prize_garrafa'`); await asUser(alice.id);
r = (await rpc(`select redeem_prize('prize_caderno') r`)).r; check('resgate caderno', r.ok && r.points === 700, JSON.stringify(r));
r = (await rpc(`select redeem_prize('prize_garrafa') r`)).r; check('resgate garrafa -> Bronze', r.ok && r.rank_name === 'Bronze', JSON.stringify(r));
check('mural: subida de nível', (await one(`select count(*)::int from social_feed where action like 'atingiu o nível Bronze%'`)) === 1);
check('estoque baixou', (await one(`select quantity from prizes where id='prize_garrafa'`)) === 0);
r = (await rpc(`select redeem_prize('prize_garrafa') r`)).r; check('esgotado', r.code === 'out_of_stock', JSON.stringify(r));
r = (await rpc(`select buy_boost() r`)).r; check('boost', r.ok && r.points === 0, JSON.stringify(r));
r = (await rpc(`select buy_boost() r`)).r; check('boost 1x/mês', r.code === 'already_used_this_month', JSON.stringify(r));
r = (await rpc(`select complete_mission('sys_embaixador', null, 'ftp://x') r`)).r; check('link inválido', r.code === 'invalid_link', JSON.stringify(r));
r = (await rpc(`select complete_mission('sys_embaixador', null, 'https://linkedin.com/p/1') r`)).r;
check('link c/ multiplicador Bronze x boost (15*1.1*2=33)', r.ok && r.earned === 33 && r.status === 'Validando', JSON.stringify(r));
check('contador linkedin', (await one(`select linkedin_count from profiles`)) === 1);

// foto
r = (await rpc(`select complete_mission('sys_lunch') r`)).r; check('foto obrigatória', r.code === 'evidence_required', JSON.stringify(r));
r = (await rpc(`select register_evidence('${bob.id}/a.jpg','h1','sys_lunch') r`)).r; check('evidência pasta alheia', r.code === 'invalid_path', JSON.stringify(r));
await q(`insert into storage.objects(bucket_id,name,owner) values ('evidences','${alice.id}/a.jpg','${alice.id}')`);
r = (await rpc(`select register_evidence('${alice.id}/a.jpg','h1','sys_lunch') r`)).r; check('register_evidence', r.ok, JSON.stringify(r));
const ev = r.evidence_id;
await q(`insert into storage.objects(bucket_id,name,owner) values ('evidences','${alice.id}/b.jpg','${alice.id}')`);
r = (await rpc(`select register_evidence('${alice.id}/b.jpg','h1','sys_lunch') r`)).r; check('foto duplicada', r.code === 'duplicate_photo', JSON.stringify(r));
r = (await rpc(`select complete_mission('sys_lunch', '${ev}') r`)).r; check('missão foto', r.ok && r.status === 'Validando', JSON.stringify(r));

// elogio
await asUser(null);
await q(`insert into missions(id,name,frequency,points,validation_type) values ('m_praise','Elogie','monthly',7,'praise')`);
await q(`insert into missions(id,name,frequency,points,validation_type,expires_at) values ('m_exp','Expirada','once',7,'button', now() - interval '1 hour')`);
await asUser(alice.id);
r = (await rpc(`select complete_mission('m_praise', null, 'https://web.yammer.com/x', '${aliceP}') r`)).r; check('elogio a si mesmo', r.code === 'invalid_colleague', JSON.stringify(r));
r = (await rpc(`select complete_mission('m_praise', null, 'https://web.yammer.com/x', '${bobP}') r`)).r; check('elogio', r.ok && r.earned === 0, JSON.stringify(r));
r = (await rpc(`select complete_mission('m_exp') r`)).r; check('missão expirada', r.code === 'mission_expired', JSON.stringify(r));
await asUser(bob.id);
check('elogiado recebeu', (await one(`select points from profiles`)) === 17);

// admin
await asUser(carol.id);
check('admin vê todos', (await one(`select count(*)::int from profiles`)) === 3);
const txLink = await one(`select id from transactions where mission_id='sys_embaixador'`);
r = (await rpc(`select admin_reject_transaction('${txLink}', '') r`)).r; check('motivo obrigatório', r.code === 'reason_required', JSON.stringify(r));
r = (await rpc(`select admin_reject_transaction('${txLink}', 'link falso') r`)).r; check('recusa crédito', r.ok && r.reverted === -33, JSON.stringify(r));
check('contador revertido', (await one(`select linkedin_count from profiles where id='${aliceP}'`)) === 0);
const txPrize = await one(`select id from transactions where prize_id='prize_garrafa'`);
r = (await rpc(`select admin_reject_transaction('${txPrize}', 'sem estoque físico') r`)).r; check('recusa prêmio (estorno)', r.ok && r.reverted === 650, JSON.stringify(r));
check('estoque devolvido', (await one(`select quantity from prizes where id='prize_garrafa'`)) === 1);
check('nível volta a Iniciante', (await one(`select rank_name from profiles where id='${aliceP}'`)) === 'Iniciante');
const rec = await q(`select * from admin_recalculate_balances(false)`);
check('conciliação acusa o crédito manual de 1000', rec.some(x => x.email === 'alice@mouraleite.com.br'), JSON.stringify(rec));
r = (await rpc(`select admin_reset_cooldown('${aliceP}','sys_checkin') r`)).r; check('reset cooldown', r.ok && r.reset === 1, JSON.stringify(r));
r = (await rpc(`select admin_update_user('${bobP}','Bob B','RH','Adm', 100) r`)).r; check('ajuste admin', r.ok && r.delta === 83, JSON.stringify(r));
// Regra antiga do nível (migração 008): ajuste negativo conta como gasto e a recusa devolve.
const spent0 = await one(`select coins_spent from profiles where id='${bobP}'`);
r = (await rpc(`select admin_update_user('${bobP}','Bob B','RH','Adm', 60) r`)).r;
check('ajuste negativo conta no gasto', r.ok && r.delta === -40 && (await one(`select coins_spent from profiles where id='${bobP}'`)) === spent0 + 40, JSON.stringify(r));
const txNeg = await one(`select id from transactions where user_id='${bobP}' and kind='admin_adjust' and amount=-40`);
r = (await rpc(`select admin_reject_transaction('${txNeg}', 'teste') r`)).r;
check('recusa do ajuste negativo devolve o gasto', r.ok && (await one(`select coins_spent from profiles where id='${bobP}'`)) === spent0, JSON.stringify(r));
check('conciliação usa a regra antiga', (await q(`select * from admin_recalculate_balances(false)`)).every(x => x.stored_spent === x.ledger_spent), JSON.stringify(await q(`select * from admin_recalculate_balances(false)`)));
r = (await rpc(`select admin_set_disabled('${bobP}', true) r`)).r; check('desativar', r.ok, JSON.stringify(r));
// E-mail externo autorizado (migração 008).
await asUser(null);
await q(`insert into private.allowed_external_emails(email) values ('Fulana@Gmail.com')`);
const [fulana] = await q(`insert into auth.users(email) values ('fulana@gmail.com') returning id`);
check('auth: externo autorizado entra', !!(await one(`select count(*)::int from profiles where auth_user_id='${fulana.id}'`)));
err = null; try { await q(`insert into auth.users(email) values ('outro@gmail.com')`); } catch (e) { err = e.message; }
check('auth: externo não autorizado continua barrado', !!err, 'passou');
// load_portal (migração 009): uma chamada com tudo, respeitando o RLS.
await asUser(alice.id);
let lp = await one(`select load_portal()`);
const lpTxAlice = await one(`select count(*)::int from transactions where user_id='${aliceP}'`);
check('load_portal comum: só o próprio perfil e extrato',
  lp.profile.id === aliceP && lp.profiles === null && Array.isArray(lp.ranking) && lp.ranking.length > 0
  && lp.transactions.length === lpTxAlice && lp.transactions.every(t => t.user_id === aliceP),
  JSON.stringify({ p: lp.profile?.id, profiles: lp.profiles, tx: lp.transactions.length }));
check('load_portal: sem a coluna legacy', lp.transactions.every(t => !('legacy' in t)));
check('load_portal: missões e prêmios', lp.missions.length > 0 && lp.prizes.length > 0);
await asUser(carol.id);
lp = await one(`select load_portal()`);
await asUser(null);
const lpTxAll = await one(`select count(*)::int from transactions`);
const lpProfAll = await one(`select count(*)::int from profiles`);
await asUser(carol.id);
check('load_portal admin: todos os perfis e extrato',
  lp.profile.is_admin && lp.ranking === null && lp.profiles.length === lpProfAll && lp.transactions.length === lpTxAll,
  JSON.stringify({ profiles: lp.profiles?.length, lpProfAll, tx: lp.transactions.length, lpTxAll }));
await asUser(null);
const [semPerfil] = await q(`insert into auth.users(email) values ('semperfil@mouraleite.com.br') returning id`);
await q(`delete from profiles where auth_user_id='${semPerfil.id}'`);
await asUser(semPerfil.id);
check('load_portal sem perfil: nada', (await one(`select load_portal()`)) === null);
await asUser(null);
err = null; try { await db.exec(`set role anon`); await q(`select load_portal()`); } catch (e) { err = e.message; }
check('load_portal: anon sem acesso', !!err, 'passou');
await asUser(carol.id);
await asUser(alice.id);
r = (await rpc(`select complete_mission('sys_checkin') r`)).r; check('check-in após reset', r.ok, JSON.stringify(r));
await asUser(bob.id);
err = null; try { await q(`select register_visit()`); } catch (e) { err = e.message; } check('desativado bloqueado', !!err, 'passou');
await asUser(null);
err = null; try { await db.exec(`set role anon`); await q(`select * from missions`); } catch (e) { err = e.message; } check('anon sem acesso', !!err, 'passou');
await asUser(null);
console.log(`\n${pass} passed, ${failN} failed`);
process.exit(failN ? 1 : 0);
