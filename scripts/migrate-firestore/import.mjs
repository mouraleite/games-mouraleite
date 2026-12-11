// =============================================================================
// Passo 2: transforma o JSON exportado e carrega no Supabase.
//
// Simulação (padrão, não grava nada; só gera o relatório):
//   node import.mjs
// Carga de verdade:
//   $env:SUPABASE_URL = "https://ogahgstcjtpselzginmr.supabase.co"
//   $env:SUPABASE_SERVICE_ROLE_KEY = "<chave service_role>"   (nunca no Git)
//   $env:ADMIN_EMAILS = "pessoa1@mouraleite.com.br,pessoa2@mouraleite.com.br"
//   $env:EXTERNAL_EMAILS = "pessoa@gmail.com"   (opcional: e-mails de fora do domínio autorizados)
//   node import.mjs --apply
//
// Opções: --data <pasta> (padrão ./data)  --report <pasta> (padrão ./report)
//
// Pode ser rodado várias vezes (ensaio e virada): perfis são atualizados pelo
// e-mail (mantendo id e vínculo com o login), e extrato, fotos, mural e logs
// dos usuários importados são apagados e recarregados.
// =============================================================================
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { transform, renderReport, toCsv, DEFAULT_RANKS } from './transform.mjs';

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const APPLY = args.includes('--apply');
const dataDir = path.resolve(opt('--data', 'data'));
const reportDir = path.resolve(opt('--report', 'report'));
const adminEmails = (process.env.ADMIN_EMAILS || '').split(',').map((s) => s.trim()).filter(Boolean);
const externalEmails = (process.env.EXTERNAL_EMAILS || '').split(',').map((s) => s.trim()).filter(Boolean);

const readCollection = async (name) => {
  const f = path.join(dataDir, `${name}.json`);
  if (!existsSync(f)) { console.warn(`Aviso: ${f} não existe (coleção vazia).`); return []; }
  return JSON.parse(await readFile(f, 'utf8'));
};

const raw = {};
for (const c of ['users', 'custom_missions', 'custom_prizes', 'social_feed', 'mission_evidence', 'mission_logs']) raw[c] = await readCollection(c);

// ----- Supabase (só com --apply) ---------------------------------------------
let sb = null;
let ranks = DEFAULT_RANKS;
if (APPLY) {
  const { createClient } = await import('@supabase/supabase-js');
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) { console.error('Defina SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY.'); process.exit(1); }
  if (!adminEmails.length) { console.error('Defina ADMIN_EMAILS (quem será administrador).'); process.exit(1); }
  sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await sb.from('ranks').select('name, max_spent, icon').order('sort_order');
  if (error) throw error;
  ranks = data;
}

const out = transform(raw, { adminEmails, externalEmails, ranks });

// ----- Relatório ----------------------------------------------------------------
await mkdir(reportDir, { recursive: true });
const r = out.report;
await writeFile(path.join(reportDir, 'relatorio.md'), renderReport(r));
const csvs = {
  'usuarios-ignorados.csv': r.skippedUsers, 'ajustes-de-saldo.csv': r.balanceAdjustments,
  'itens-nao-reconhecidos.csv': r.unparsedItems, 'missoes-nao-encontradas.csv': r.unmatchedMissions,
  'premios-nao-encontrados.csv': r.unmatchedPrizes, 'fotos-ausentes.csv': r.missingEvidence,
  'periodos-preservados.csv': r.cooldownMarkers, 'contadores-divergentes.csv': r.counterDiffs,
};
for (const [f, rows] of Object.entries(csvs)) if (rows.length) await writeFile(path.join(reportDir, f), toCsv(rows));
console.log('Relatório em', reportDir);
console.table(r.counts);

if (!APPLY) {
  console.log('\nSimulação: nada foi gravado. Revise o relatório e rode com --apply para carregar.');
  process.exit(0);
}

// =============================================================================
// Carga
// =============================================================================
const must = (res, what) => { if (res.error) { throw new Error(`${what}: ${res.error.message}`); } return res.data; };
const chunks = (arr, n) => { const o = []; for (let i = 0; i < arr.length; i += n) o.push(arr.slice(i, i + n)); return o; };
const strip = (row) => Object.fromEntries(Object.entries(row).filter(([k]) => !k.startsWith('_')));
const dataUrlToBuffer = (dataUrl) => {
  const m = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(dataUrl);
  if (!m) return null;
  return { type: m[1], buf: m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3])) };
};
const ext = (type) => ({ 'image/png': 'png', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/heic': 'heic', 'image/heif': 'heif' }[type] || 'jpg');
const safe = (s) => String(s).replace(/[^a-zA-Z0-9_.-]/g, '_');
const step = (s) => console.log(`\n▶ ${s}`);
const failures = [];

// 1. Missões e prêmios
step('Missões');
for (const c of chunks(out.missions.map(strip), 200)) must(await sb.from('missions').upsert(c, { onConflict: 'id' }), 'missões');

step('Prêmios (e imagens)');
for (const p of out.prizes) {
  const row = strip(p);
  if (p._image) {
    const f = dataUrlToBuffer(p._image);
    const objectPath = `legacy/${safe(p.id)}.${ext(f?.type)}`;
    const up = f && await sb.storage.from('prizes').upload(objectPath, f.buf, { contentType: f.type, upsert: true });
    if (!f || up.error) { failures.push({ tipo: 'imagem de prêmio', id: p.id, erro: up?.error?.message || 'formato inválido' }); row.icon = row.icon || 'fa-gift'; }
    else row.image_path = objectPath;
  }
  must(await sb.from('prizes').upsert(row, { onConflict: 'id' }), `prêmio ${p.id}`);
}

// 2. Perfis (upsert pelo e-mail: mantém id e vínculo com o login Microsoft)
step('Perfis');
for (const c of chunks(out.profiles, 200)) must(await sb.from('profiles').upsert(c, { onConflict: 'email' }), 'perfis');
const idByEmail = new Map();
for (let from = 0; ; from += 1000) {
  const rows = must(await sb.from('profiles').select('id, email').range(from, from + 999), 'ler perfis');
  rows.forEach((p) => idByEmail.set(String(p.email).toLowerCase(), p.id));
  if (rows.length < 1000) break;
}
const importedIds = out.profiles.map((p) => idByEmail.get(p.email));

// 3. Limpa dados anteriores dos usuários importados (reexecução)
step('Limpando extrato, fotos, mural e logs anteriores dos usuários importados');
for (const c of chunks(importedIds, 200)) {
  must(await sb.from('transactions').delete().in('user_id', c), 'limpar extrato');
  must(await sb.from('social_feed').delete().in('user_id', c), 'limpar mural');
  must(await sb.from('mission_logs').delete().in('user_id', c), 'limpar logs');
  must(await sb.from('evidences').delete().in('user_id', c), 'limpar evidências');
}
must(await sb.from('social_feed').delete().is('user_id', null), 'limpar mural sem usuário');
must(await sb.from('mission_logs').delete().is('user_id', null), 'limpar logs sem usuário');

// 4. Fotos de evidência -> Storage (bucket privado "evidences", pasta legacy/)
step(`Fotos de evidência (${out.evidences.length})`);
const evIdByLegacy = new Map();
let done = 0;
for (const c of chunks(out.evidences, 8)) {
  const rows = (await Promise.all(c.map(async (e) => {
    const userId = idByEmail.get(e.user_email);
    const f = dataUrlToBuffer(e._photo);
    const objectPath = `legacy/${userId}/${safe(e.legacy_id)}.${ext(f?.type)}`;
    const up = f && await sb.storage.from('evidences').upload(objectPath, f.buf, { contentType: f.type, upsert: true });
    if (!f || up.error) { failures.push({ tipo: 'foto de evidência', id: e.legacy_id, erro: up?.error?.message || 'formato inválido' }); return null; }
    return { user_id: userId, mission_id: e.mission_id, storage_path: objectPath, sha256: e.sha256, legacy_id: e.legacy_id, created_at: e.created_at };
  }))).filter(Boolean);
  if (rows.length) {
    const ins = must(await sb.from('evidences').insert(rows).select('id, legacy_id'), 'evidências');
    ins.forEach((x) => evIdByLegacy.set(x.legacy_id, x.id));
  }
  done += c.length;
  process.stdout.write(`\r  ${done}/${out.evidences.length}`);
}
process.stdout.write('\n');

// 5. Extrato
step(`Extrato (${out.transactions.length} lançamentos)`);
const txRows = out.transactions.map((t) => ({
  user_id: idByEmail.get(t.user_email), kind: t.kind, mission_id: t.mission_id, prize_id: t.prize_id,
  description: t.description, amount: t.amount, status: t.status, period_key: t.period_key,
  cooldown_reset: t.cooldown_reset, evidence_id: t.evidence_legacy_id ? (evIdByLegacy.get(t.evidence_legacy_id) || null) : null,
  link: t.link, counterpart_id: t.counterpart_email ? (idByEmail.get(t.counterpart_email) || null) : null,
  reject_reason: t.reject_reason, legacy: t.legacy, created_at: t.created_at,
}));
done = 0;
for (const c of chunks(txRows, 500)) {
  must(await sb.from('transactions').insert(c), 'extrato');
  done += c.length; process.stdout.write(`\r  ${done}/${txRows.length}`);
}
process.stdout.write('\n');

// 6. Mural e logs
step('Mural de conquistas');
const feedRows = out.feed.map((f) => ({ user_id: f.user_email ? idByEmail.get(f.user_email) : null, user_name: f.user_name, action: f.action, icon: f.icon, created_at: f.created_at }));
for (const c of chunks(feedRows, 500)) must(await sb.from('social_feed').insert(c), 'mural');
step('Logs de tentativas');
const logRows = out.logs.map((l) => ({ user_id: l.user_email ? idByEmail.get(l.user_email) : null, mission_id: l.mission_id, success: l.success, reason: l.reason, created_at: l.created_at }));
for (const c of chunks(logRows, 1000)) must(await sb.from('mission_logs').insert(c), 'logs');

// 7. Conferência: saldo e gasto gravados x soma do extrato
step('Conferência');
const sums = new Map();
const importedSet = new Set(importedIds);
for (let from = 0; ; from += 1000) {
  const rows = must(await sb.from('transactions').select('user_id, amount, kind, status, legacy').order('id').range(from, from + 999), 'ler extrato');
  for (const t of rows) {
    if (['Recusado', 'Cancelado'].includes(t.status)) continue;
    const s = sums.get(t.user_id) || { pts: 0, spent: 0 };
    s.pts += t.amount;
    if (t.amount < 0 && !t.legacy?.migration_adjustment) s.spent -= t.amount;
    sums.set(t.user_id, s);
  }
  if (rows.length < 1000) break;
}
const diverg = [];
for (let from = 0; ; from += 1000) {
  const rows = must(await sb.from('profiles').select('id, email, points, coins_spent').order('id').range(from, from + 999), 'ler perfis');
  for (const p of rows) {
    if (!importedSet.has(p.id)) continue;
    const s = sums.get(p.id) || { pts: 0, spent: 0 };
    if (s.pts !== p.points || s.spent !== p.coins_spent) diverg.push({ email: p.email, saldo: p.points, extrato: s.pts, gasto: p.coins_spent, gasto_extrato: s.spent });
  }
  if (rows.length < 1000) break;
}
if (diverg.length) await writeFile(path.join(reportDir, 'divergencias-pos-carga.csv'), toCsv(diverg));
if (failures.length) await writeFile(path.join(reportDir, 'falhas-de-upload.csv'), toCsv(failures));

console.log(`\nCarga concluída. Perfis: ${importedIds.length}, lançamentos: ${txRows.length}, fotos: ${evIdByLegacy.size}/${out.evidences.length}.`);
console.log(diverg.length ? `⚠️  ${diverg.length} divergência(s) após a carga: ver divergencias-pos-carga.csv` : '✅ Saldo e gasto de todos os perfis importados conferem com o extrato.');
if (failures.length) console.log(`⚠️  ${failures.length} arquivo(s) não enviados: ver falhas-de-upload.csv`);
