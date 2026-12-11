// =============================================================================
// Transformação pura: dados exportados do Firestore -> linhas das tabelas do
// Supabase + relatório. Não acessa rede nem disco (testável).
//
// As linhas referenciam usuários por e-mail e evidências pelo id antigo; o
// import.mjs troca isso pelos ids do banco na hora da carga.
// =============================================================================
import { createHash } from 'node:crypto';

const TZ = 'America/Sao_Paulo';
const EMAIL_RE = /^[^@\s]+@mouraleite\.com\.br$/i;
const VALID_STATUS = ['Concluído', 'Validando', 'Recusado', 'Cancelado', 'Ativo'];
const NOT_COUNTED = ['Recusado', 'Cancelado'];
const DISCOUNT_TYPES = ['', 'oferta', 'desconto', 'imperdivel', 'limitada', 'promocao', 'especial'];

export const DEFAULT_RANKS = [
  { name: 'Iniciante', max_spent: 500, icon: 'fa-seedling' },
  { name: 'Bronze', max_spent: 1500, icon: 'fa-medal' },
  { name: 'Prata', max_spent: 3000, icon: 'fa-award' },
  { name: 'Ouro', max_spent: 6000, icon: 'fa-trophy' },
  { name: 'Platina', max_spent: 10000, icon: 'fa-crown' },
  { name: 'Diamante', max_spent: null, icon: 'fa-gem' },
];

// Missões de sistema (iguais ao seed do banco) e nomes antigos usados no histórico.
export const SYSTEM_MISSIONS = [
  { id: 'sys_checkin', name: 'Check-in Diário', frequency: 'daily', points: 1, validation_type: 'button', icon: 'fa-calendar-check', color: '#1976d2' },
  { id: 'sys_lunch', name: 'Integração entre Times', frequency: 'weekly', points: 5, validation_type: 'photo', icon: 'fa-people-arrows', color: '#f57c00' },
  { id: 'sys_reuniao', name: 'Reunião de Integração', frequency: 'weekly', points: 8, validation_type: 'photo', icon: 'fa-handshake', color: '#4caf50' },
  { id: 'sys_embaixador', name: 'Embaixador Digital', frequency: 'monthly', points: 15, validation_type: 'link', icon: 'fa-brands fa-linkedin', color: '#0077b5' },
  { id: 'sys_vivaengage', name: 'Engajamento Viva Engage', frequency: 'monthly', points: 12, validation_type: 'link', icon: 'fa-share-nodes', color: '#7b2cbf' },
  { id: 'sys_jogos', name: 'Dinâmica de Jogos', frequency: 'weekly', points: 20, validation_type: 'photo', icon: 'fa-people-group', color: '#F1863B' },
];
const MISSION_ALIASES = {
  'café de integração': 'sys_lunch',
  'almoço moura leite': 'sys_lunch',
  'tarde dos jogos': 'sys_jogos',
};
// Valores conhecidos para itens antigos sem "(±N ML Coins)" no texto (mesma regra do auditoria.html).
const KNOWN_MISSION_POINTS = {
  'Check-in Diário': 1, 'Integração entre Times': 5, 'Café de Integração': 5, 'Almoço Moura Leite': 5,
  'Reunião de Integração': 8, 'Embaixador Digital': 15, 'Engajamento Viva Engage': 12, 'Dinâmica de Jogos': 20,
};
const KNOWN_ITEMS = { 'Caneca': -450, 'Caderno': -300, 'Garrafa': -650, 'Boné': -300, 'Óculos de Sol': -450, 'Boost de Pontos 2x': -50 };
// Contadores de conquistas por missão de sistema.
const COUNTER_BY_MISSION = {
  sys_lunch: 'lunch_count', sys_reuniao: 'reuniao_count', sys_embaixador: 'linkedin_count',
  sys_vivaengage: 'vivaengage_count', sys_jogos: 'games_count',
};

// ---------------------------------------------------------------------------
// Datas
// ---------------------------------------------------------------------------
const spParts = (d) => {
  const p = {};
  new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(d).forEach((x) => { p[x.type] = x.value; });
  return { y: +p.year, m: +p.month, d: +p.day };
};
const pad2 = (n) => String(n).padStart(2, '0');
const isoWeek = (y, m, d) => {
  const dt = new Date(Date.UTC(y, m - 1, d));
  const day = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - day);
  const ys = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  return { year: dt.getUTCFullYear(), week: Math.ceil(((dt - ys) / 86400000 + 1) / 7) };
};
// Igual a private.period_key no banco.
export const periodKey = (freq, date) => {
  const { y, m, d } = spParts(date);
  if (freq === 'daily') return `${y}-${pad2(m)}-${pad2(d)}`;
  if (freq === 'weekly') { const w = isoWeek(y, m, d); return `${w.year}-W${pad2(w.week)}`; }
  if (freq === 'monthly') return `${y}-${pad2(m)}`;
  return 'once';
};
// Chaves que o app antigo gravava nos campos last* (para saber o que já foi feito no período atual).
const legacyKeys = (now) => {
  const { y, m, d } = spParts(now);
  const w = isoWeek(y, m, d);
  return { daily: new Date(y, m - 1, d).toDateString(), weekly: `${w.week}-${w.year}`, monthly: `${m}-${y}`, once: 'completed' };
};

// Converte os vários formatos de data do Firestore/app antigo para Date (ou null).
export const toDate = (v) => {
  if (v == null || v === '') return null;
  if (typeof v === 'object' && v.__ts) return new Date(v.__ts);
  if (typeof v === 'object' && typeof v._seconds === 'number') return new Date(v._seconds * 1000);
  if (typeof v === 'object' && typeof v.seconds === 'number') return new Date(v.seconds * 1000);
  if (typeof v === 'number') return new Date(v);
  if (typeof v === 'string') {
    if (/^\d{12,}$/.test(v)) return new Date(Number(v));
    const d = new Date(v);
    return isNaN(d) ? null : d;
  }
  return null;
};
// "dd/mm/aaaa" + "HH:MM" (horário de Brasília, sem horário de verão desde 2019)
const fromPtBr = (date, time) => {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(date || '').trim());
  if (!m) return null;
  const t = /^(\d{1,2}):(\d{2})/.exec(String(time || '').trim());
  const iso = `${m[3]}-${pad2(m[2])}-${pad2(m[1])}T${t ? pad2(t[1]) + ':' + t[2] : '12:00'}:00-03:00`;
  const d = new Date(iso);
  return isNaN(d) ? null : d;
};
// Data simples (nascimento/admissão) -> 'YYYY-MM-DD' ou null
const toDateOnly = (v) => {
  if (!v) return null;
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) return `${m[3]}-${pad2(m[2])}-${pad2(m[1])}`;
  const d = toDate(v);
  return d ? d.toISOString().slice(0, 10) : null;
};
// lastVisit era Date.toDateString() ("Thu Dec 10 2026")
const visitDate = (v) => {
  if (!v) return null;
  const d = new Date(v);
  if (isNaN(d)) return null;
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};
const toInt = (v, def = 0) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : def; };
const norm = (s) => String(s || '').trim().toLowerCase();
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const isDataImage = (s) => typeof s === 'string' && s.startsWith('data:image');

// ---------------------------------------------------------------------------
// Transformação principal
// ---------------------------------------------------------------------------
export function transform(raw, opts = {}) {
  const now = opts.now ? new Date(opts.now) : new Date();
  const ranks = opts.ranks || DEFAULT_RANKS;
  const adminEmails = new Set((opts.adminEmails || []).map(norm));
  // E-mails de fora do domínio autorizados nominalmente (ex.: colaborador sem
  // e-mail corporativo). Vêm da variável EXTERNAL_EMAILS, nunca do código.
  const externalEmails = new Set((opts.externalEmails || []).map(norm));
  const allowedEmail = (e) => EMAIL_RE.test(e) || externalEmails.has(e);
  const report = {
    generated_at: now.toISOString(),
    counts: {},
    skippedUsers: [],          // e-mail fora do domínio / inválido
    unparsedItems: [],         // itens do histórico sem valor reconhecível
    unknownStatus: [],
    unmatchedMissions: [],     // "Missão: X" sem missão correspondente
    unmatchedPrizes: [],
    missingEvidence: [],       // evidenceId sem documento em mission_evidence
    duplicatePhotos: 0,
    duplicatesRemoved: 0,
    repeatedInPeriod: 0,       // conclusões repetidas no mesmo período (marcadas cooldown_reset)
    cooldownMarkers: [],       // períodos atuais preservados sem lançamento no histórico
    balanceAdjustments: [],    // saldo gravado != soma do extrato
    counterDiffs: [],
    skippedPrizes: [],
    unmatchedFeed: [],
    noDate: [],
    admins: [],
  };
  const rankFor = (spent) => ranks.find((r) => r.max_spent == null || spent <= r.max_spent);

  // ----- Missões (sistema + Firestore; o Firestore prevalece) --------------
  const missionMap = new Map(SYSTEM_MISSIONS.map((m) => [m.id, { ...m, description: null, active: true, surprise: false, duration_hours: null, expires_at: null }]));
  for (const d of raw.custom_missions || []) {
    const id = String(d.id || d.__id);
    const freq = ['once', 'daily', 'weekly', 'monthly'].includes(d.frequency) ? d.frequency : 'once';
    const vt = ['button', 'photo', 'link', 'praise'].includes(d.validationType) ? d.validationType : 'button';
    const created = toDate(d.createdAt);
    missionMap.set(id, {
      id, name: String(d.name || id), description: d.description || null, frequency: freq,
      points: Math.max(0, toInt(d.points)), icon: d.icon || null, color: d.color || null,
      validation_type: vt, active: d.active !== false, surprise: !!d.surprise,
      duration_hours: d.durationHours ? toInt(d.durationHours, null) : null,
      expires_at: toDate(d.expiresAt)?.toISOString() || null,
      ...(created ? { created_at: created.toISOString() } : {}),
    });
  }
  const missions = [...missionMap.values()];
  const missionByName = new Map(missions.map((m) => [norm(m.name), m]));
  const findMission = (name) => {
    const n = norm(name);
    if (!n) return null;
    if (missionByName.has(n)) return missionByName.get(n);
    if (MISSION_ALIASES[n]) return missionMap.get(MISSION_ALIASES[n]);
    for (const [alias, id] of Object.entries(MISSION_ALIASES)) if (n.includes(alias)) return missionMap.get(id);
    // nome do histórico contém o nome da missão (o mais longo vence)
    return missions.filter((m) => n.includes(norm(m.name))).sort((a, b) => b.name.length - a.name.length)[0] || null;
  };

  // ----- Prêmios -----------------------------------------------------------
  const prizes = [];
  for (const d of raw.custom_prizes || []) {
    const id = String(d.id || d.__id);
    const points = toInt(d.points);
    if (points <= 0) { report.skippedPrizes.push({ id, name: d.name, motivo: 'pontos <= 0' }); continue; }
    const qty = d.quantity === undefined || d.quantity === null || d.quantity === '' ? -1 : Math.max(-1, toInt(d.quantity, -1));
    const created = toDate(d.createdAt);
    prizes.push({
      id, name: String(d.name || id), points, description: d.desc || d.description || null,
      icon: isDataImage(d.image) ? null : (d.icon || null), color: d.color || null,
      active: d.active !== false, sort_order: toInt(d.order), quantity: qty,
      cooldown_days: Math.max(0, toInt(d.cooldownDays)),
      discount_type: DISCOUNT_TYPES.includes(d.discountType) ? d.discountType : '',
      _image: isDataImage(d.image) ? d.image : null,
      ...(created ? { created_at: created.toISOString() } : {}),
    });
  }
  const findPrize = (desc) => {
    const n = norm(desc);
    const exact = prizes.find((p) => norm(p.name) === n);
    if (exact) return exact;
    return prizes.filter((p) => n.includes(norm(p.name)) || norm(p.name).includes(n))
      .sort((a, b) => b.name.length - a.name.length)[0] || null;
  };

  // ----- Evidências (coleção mission_evidence) -------------------------------
  // Chave: id antigo. Fotos repetidas do mesmo usuário apontam para a primeira.
  const evidenceById = new Map();
  const evidenceAlias = new Map();     // id antigo duplicado -> id antigo mantido
  const hashOwner = new Map();         // email|sha -> id antigo
  const evidences = [];
  const addEvidence = (legacyId, email, photo, missionName, created) => {
    const hash = sha256(photo);
    const key = `${email}|${hash}`;
    if (hashOwner.has(key)) { evidenceAlias.set(legacyId, hashOwner.get(key)); report.duplicatePhotos++; return hashOwner.get(key); }
    hashOwner.set(key, legacyId);
    const row = {
      legacy_id: legacyId, user_email: email, mission_id: findMission(missionName)?.id || null,
      sha256: hash, _photo: photo, created_at: (created || now).toISOString(),
    };
    evidences.push(row);
    evidenceById.set(legacyId, row);
    return legacyId;
  };
  for (const d of raw.mission_evidence || []) {
    const email = norm(d.userEmail);
    if (!isDataImage(d.photo) || !email) continue;   // só link ou sem foto: nada a guardar
    addEvidence(String(d.id || d.__id), email, d.photo, d.missionName, toDate(d.serverTime) || toDate(d.createdAt));
  }

  // ----- Usuários + histórico ------------------------------------------------
  const profiles = [];
  const transactions = [];
  const usernameToEmail = new Map();
  const keys = legacyKeys(now);
  const seenEmails = new Set();

  for (const u of raw.users || []) {
    const email = norm(u.email || u.__id);
    if (!allowedEmail(email)) { report.skippedUsers.push({ email, motivo: 'e-mail fora de @mouraleite.com.br' }); continue; }
    if (seenEmails.has(email)) { report.skippedUsers.push({ email, motivo: 'documento duplicado (mesmo e-mail)' }); continue; }
    seenEmails.add(email);
    const username = String(u.username || '').trim() || email.split('@')[0];
    if (!usernameToEmail.has(norm(username))) usernameToEmail.set(norm(username), email);
    else usernameToEmail.set(norm(username), null); // nome ambíguo

    // --- histórico: remove duplicatas (mesma chave do app antigo)
    const seen = new Set();
    const history = (Array.isArray(u.history) ? u.history : []).filter((tx) => {
      if (!tx || typeof tx !== 'object') return false;
      const k = `${tx.serverTime || ''}_${tx.item || ''}_${tx.user || ''}_${tx.date || ''}_${tx.time || ''}`;
      if (seen.has(k)) { report.duplicatesRemoved++; return false; }
      seen.add(k);
      return true;
    });

    const userTx = [];
    history.forEach((tx, idx) => {
      const item = String(tx.item || '').trim();
      let created = toDate(tx.serverTime) || fromPtBr(tx.date, tx.time);
      if (!created) { report.noDate.push({ email, item }); created = new Date(0); }

      // valor
      let amount = null;
      const m = /\(\s*([+-])\s*(\d+)\s*(?:pts?|ML Coins|Moura Coins)\s*\)/i.exec(item);
      if (m) amount = (m[1] === '-' ? -1 : 1) * parseInt(m[2], 10);
      const description = item.replace(/\s*\(\s*[+-]\s*\d+\s*(?:pts?|ML Coins|Moura Coins)\s*\)\s*$/i, '').trim() || item || '(sem descrição)';
      if (amount === null) {
        if (/^Missão:/i.test(item)) {
          const part = item.replace(/^Missão:\s*/i, '');
          const known = Object.entries(KNOWN_MISSION_POINTS).find(([n]) => part.includes(n));
          if (known) amount = known[1];
          else { const ms = findMission(part); if (ms) amount = ms.points; }
        } else {
          const known = Object.entries(KNOWN_ITEMS).find(([n]) => item.includes(n));
          if (known) amount = known[1];
        }
      }
      let kind;
      if (amount === null) { report.unparsedItems.push({ email, item, data: tx.date || '' }); amount = 0; kind = 'legacy'; }

      // tipo
      let missionId = null; let prizeId = null; let counterpart = null;
      if (!kind) {
        if (/^Elogio enviado/i.test(description)) {
          kind = 'praise_sent';
          missionId = findMission((/\(Missão:\s*([^)]+)\)/i.exec(description) || [])[1])?.id || null;
          counterpart = norm(tx.praisedUser) || null;
        } else if (/^Elogio recebido/i.test(description)) {
          kind = 'praise_received';
          missionId = findMission((/\(Missão:\s*([^)]+)\)/i.exec(description) || [])[1])?.id || null;
          counterpart = norm(tx.fromUser) || null;
        } else if (/^Ajuste Administrativo/i.test(description)) {
          kind = 'admin_adjust';
        } else if (/^Boost/i.test(description)) {
          kind = 'boost';
        } else if (/^Missão:/i.test(description)) {
          kind = 'mission';
          const ms = findMission(description.replace(/^Missão:\s*/i, ''));
          missionId = ms?.id || null;
          if (!ms) report.unmatchedMissions.push({ email, item });
        } else if (amount < 0) {
          kind = 'prize';
          prizeId = findPrize(description)?.id || null;
          if (!prizeId) report.unmatchedPrizes.push({ email, item });
        } else {
          kind = 'legacy';
        }
      }

      // status
      let status = String(tx.status || 'Concluído');
      if (!VALID_STATUS.includes(status)) { report.unknownStatus.push({ email, item, status }); status = 'Concluído'; }

      // evidência
      let evidenceLegacy = null;
      if (tx.evidenceId) {
        const id = String(tx.evidenceId);
        const kept = evidenceAlias.get(id) || id;
        if (evidenceById.has(kept)) evidenceLegacy = kept;
        else report.missingEvidence.push({ email, item, evidenceId: id });
      } else {
        const inline = [tx.photo, tx.photoData].find(isDataImage);
        if (inline) evidenceLegacy = addEvidence(`hist:${email}:${idx}`, email, inline, description.replace(/^Missão:\s*/i, ''), created);
      }

      const legacy = { ...tx };
      delete legacy.photo; delete legacy.photoData;
      userTx.push({
        user_email: email, kind, mission_id: missionId, prize_id: prizeId,
        description, amount, status, period_key: null, cooldown_reset: false,
        evidence_legacy_id: evidenceLegacy, link: tx.link || null,
        counterpart_email: counterpart && allowedEmail(counterpart) ? counterpart : null,
        reject_reason: tx.rejectReason || null, legacy, created_at: created.toISOString(),
      });
    });

    // --- períodos (cooldown): em ordem cronológica, a 1ª conclusão do período
    //     vale; repetições (liberadas pelo admin no app antigo) ficam marcadas.
    userTx.sort((a, b) => a.created_at.localeCompare(b.created_at));
    const taken = new Set();
    for (const t of userTx) {
      if ((t.kind === 'mission' || t.kind === 'praise_sent') && t.mission_id) {
        const ms = missionMap.get(t.mission_id);
        t.period_key = periodKey(ms.frequency, new Date(t.created_at));
        const k = `${t.mission_id}|${t.period_key}`;
        if (taken.has(k)) { t.cooldown_reset = true; report.repeatedInPeriod++; } else taken.add(k);
      } else if (t.kind === 'boost') {
        const pk = periodKey('monthly', new Date(t.created_at));
        const k = `boost|${pk}`;
        if (t.status !== 'Recusado' && !taken.has(k)) { t.period_key = pk; taken.add(k); }
      }
    }

    // --- marcadores do período atual: o app antigo dizia "já fez" (campos last*)
    //     mas não há lançamento no histórico deste período.
    const flags = [];
    for (const [key, value] of Object.entries(u)) {
      const mm = /^lastCustom(Daily|Weekly|Monthly|Once)_(.+)$/.exec(key);
      if (mm) flags.push({ missionId: mm[2], freq: mm[1].toLowerCase(), value });
    }
    const sysFlags = { lastCheckIn: ['sys_checkin', 'daily'], lastLunchWeek: ['sys_lunch', 'weekly'], lastReuniaoWeek: ['sys_reuniao', 'weekly'],
      lastGamesWeek: ['sys_jogos', 'weekly'], lastLinkedInMonth: ['sys_embaixador', 'monthly'], lastVivaEngageMonth: ['sys_vivaengage', 'monthly'] };
    for (const [key, [mid, freq]] of Object.entries(sysFlags)) if (u[key]) flags.push({ missionId: mid, freq, value: u[key] });
    const marked = new Set();
    for (const f of flags) {
      const ms = missionMap.get(f.missionId);
      if (!ms || f.value !== keys[f.freq] || marked.has(ms.id)) continue;
      const pk = periodKey(ms.frequency, now);
      if (taken.has(`${ms.id}|${pk}`)) continue;
      marked.add(ms.id);
      taken.add(`${ms.id}|${pk}`);
      userTx.push({
        user_email: email, kind: 'mission', mission_id: ms.id, prize_id: null,
        description: `Missão: ${ms.name} (período migrado)`, amount: 0, status: 'Concluído',
        period_key: pk, cooldown_reset: false, evidence_legacy_id: null, link: null, counterpart_email: null,
        reject_reason: null, legacy: { cooldown_marker: true, field: f.missionId }, created_at: now.toISOString(),
      });
      report.cooldownMarkers.push({ email, missao: ms.name, periodo: pk });
    }
    if (u.lastBoostMonth && u.lastBoostMonth === keys.monthly && !taken.has(`boost|${periodKey('monthly', now)}`)) {
      userTx.push({
        user_email: email, kind: 'boost', mission_id: null, prize_id: null, description: 'Boost de Pontos 2x (período migrado)',
        amount: 0, status: 'Concluído', period_key: periodKey('monthly', now), cooldown_reset: false, evidence_legacy_id: null,
        link: null, counterpart_email: null, reject_reason: null, legacy: { cooldown_marker: true, field: 'lastBoostMonth' },
        created_at: now.toISOString(),
      });
      report.cooldownMarkers.push({ email, missao: 'Boost', periodo: periodKey('monthly', now) });
    }

    // --- saldo: mantém o saldo gravado no Firestore; se o extrato não fecha,
    //     lança um ajuste para que saldo = soma do extrato.
    const counted = userTx.filter((t) => !NOT_COUNTED.includes(t.status));
    const ledger = counted.reduce((s, t) => s + t.amount, 0);
    const stored = toInt(u.points);
    if (stored !== ledger) {
      userTx.push({
        user_email: email, kind: 'legacy', mission_id: null, prize_id: null,
        description: 'Ajuste de saldo da migração', amount: stored - ledger, status: 'Concluído',
        period_key: null, cooldown_reset: false, evidence_legacy_id: null, link: null, counterpart_email: null,
        reject_reason: null, legacy: { migration_adjustment: true, stored_points: stored, ledger_points: ledger },
        created_at: now.toISOString(),
      });
      report.balanceAdjustments.push({ email, username, saldo_firestore: stored, soma_extrato: ledger, ajuste: stored - ledger });
    }

    // --- gasto e nível: como no site antigo, todo lançamento negativo não
    //     recusado conta como gasto (prêmio, boost, ajuste administrativo...).
    //     Só o ajuste de saldo criado pela própria migração fica de fora.
    const spendTx = counted.filter((t) => t.amount < 0 && !t.legacy?.migration_adjustment)
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
    const coinsSpent = spendTx.reduce((s, t) => s - t.amount, 0);
    const rank = rankFor(coinsSpent);

    // --- contadores: o maior entre o gravado e o contado no extrato
    const counters = { lunch_count: toInt(u.lunchCount), reuniao_count: toInt(u.reuniaoCount), linkedin_count: toInt(u.linkedInCount),
      vivaengage_count: toInt(u.vivaEngageCount), games_count: toInt(u.gamesCount) };
    const fromLedger = {};
    counted.filter((t) => t.kind === 'mission' && COUNTER_BY_MISSION[t.mission_id] && !t.legacy?.cooldown_marker)
      .forEach((t) => { const c = COUNTER_BY_MISSION[t.mission_id]; fromLedger[c] = (fromLedger[c] || 0) + 1; });
    for (const [c, n] of Object.entries(fromLedger)) {
      if (n !== counters[c]) report.counterDiffs.push({ email, contador: c, gravado: counters[c], extrato: n });
      counters[c] = Math.max(counters[c], n);
    }

    const isAdmin = adminEmails.has(email);
    if (isAdmin) report.admins.push(email);
    const firstTx = userTx.map((t) => t.created_at).filter((c) => !c.startsWith('1970')).sort()[0];
    const dept = String(u.dept || '').trim() || null;
    const diretoria = String(u.diretoria || '').trim() || null;
    const boostUntil = toDate(u.boostActiveUntil);
    profiles.push({
      email, username, dept, diretoria,
      birth: toDateOnly(u.birth), admission: toDateOnly(u.admission),
      points: stored, coins_spent: coinsSpent, rank_name: rank.name,
      streak: toInt(u.streak), visit_count: toInt(u.visitCount), last_visit: visitDate(u.lastVisit),
      ...counters,
      boost_active_until: boostUntil && boostUntil > now ? boostUntil.toISOString() : null,
      is_admin: isAdmin, disabled: !!u.disabled,
      profile_completed: !!(dept && diretoria),
      created_at: firstTx || now.toISOString(),
      _levelUps: (() => {   // momento em que cada nível foi atingido
        const out = []; let acc = 0; let current = rankFor(0).name;
        for (const t of spendTx) {
          acc -= t.amount;
          const r = rankFor(acc);
          if (r.name !== current) {
            for (const rr of ranks.slice(ranks.findIndex((x) => x.name === current) + 1, ranks.findIndex((x) => x.name === r.name) + 1)) {
              out.push({ rank: rr.name, icon: rr.icon, at: t.created_at });
            }
            current = r.name;
          }
        }
        return out;
      })(),
    });
    transactions.push(...userTx);
  }

  // Praise: o colega citado precisa existir entre os importados.
  const imported = new Set(profiles.map((p) => p.email));
  for (const t of transactions) if (t.counterpart_email && !imported.has(t.counterpart_email)) t.counterpart_email = null;

  // ----- Mural: entradas existentes + subidas de nível que faltarem ----------
  const feed = [];
  const feedKey = new Set();
  const nameOf = new Map(profiles.map((p) => [p.email, p.username]));
  const feedDocs = (raw.social_feed || []).slice().sort((a, b) => (toDate(a.timestamp)?.getTime() || 0) - (toDate(b.timestamp)?.getTime() || 0));
  for (const d of feedDocs) {
    const action = String(d.action || '');
    if (!action.includes('atingiu o nível')) continue;
    const email = usernameToEmail.get(norm(d.user)) || null;
    if (!email) report.unmatchedFeed.push({ usuario: d.user, acao: action });
    const k = `${email || 'null:' + norm(d.user)}|${action}`;
    if (feedKey.has(k)) continue;
    feedKey.add(k);
    feed.push({ user_email: email, user_name: email ? nameOf.get(email) : String(d.user || 'Colaborador'), action, icon: d.icon || 'fa-star',
      created_at: (toDate(d.timestamp) || now).toISOString() });
  }
  for (const p of profiles) {
    for (const lu of p._levelUps) {
      const action = `atingiu o nível ${lu.rank}! 🚀`;
      const k = `${p.email}|${action}`;
      if (feedKey.has(k)) continue;
      feedKey.add(k);
      feed.push({ user_email: p.email, user_name: p.username, action, icon: lu.icon, created_at: lu.at });
    }
    delete p._levelUps;
  }

  // ----- Logs de tentativa ---------------------------------------------------
  const logs = [];
  for (const d of raw.mission_logs || []) {
    const email = norm(d.userId || d.userEmail);
    logs.push({
      user_email: imported.has(email) ? email : null,
      mission_id: d.missionId ? String(d.missionId) : null,
      success: d.success !== false,
      reason: d.missionName ? `legado: ${d.missionName}` : 'legado',
      created_at: (toDate(d.serverTime) || toDate(d.clientTime) || now).toISOString(),
    });
  }

  // Evidência só de usuário importado.
  const evidencesOut = evidences.filter((e) => imported.has(e.user_email));
  const keptEv = new Set(evidencesOut.map((e) => e.legacy_id));
  for (const t of transactions) if (t.evidence_legacy_id && !keptEv.has(t.evidence_legacy_id)) t.evidence_legacy_id = null;

  report.counts = {
    usuarios_firestore: (raw.users || []).length, perfis: profiles.length, admins: report.admins.length,
    missoes: missions.length, premios: prizes.length, lancamentos: transactions.length,
    evidencias: evidencesOut.length, mural: feed.length, logs: logs.length,
    soma_saldos: profiles.reduce((s, p) => s + p.points, 0),
  };
  return { profiles, missions, prizes, evidences: evidencesOut, transactions, feed, logs, report };
}

// Relatório legível (Markdown) + CSVs das listas.
export function renderReport(report) {
  const lines = [`# Relatório da migração Firestore → Supabase`, '', `Gerado em ${report.generated_at}`, '', '## Totais', ''];
  for (const [k, v] of Object.entries(report.counts)) lines.push(`- ${k}: ${v}`);
  const sec = (title, list, hint) => {
    lines.push('', `## ${title} (${Array.isArray(list) ? list.length : list})`);
    if (hint) lines.push('', hint);
  };
  sec('Usuários não importados', report.skippedUsers, 'Ver `usuarios-ignorados.csv`.');
  sec('Ajustes de saldo', report.balanceAdjustments,
    'O saldo do Firestore foi mantido. Quando a soma do histórico não fechava com ele, foi lançado um "Ajuste de saldo da migração" com a diferença. Ver `ajustes-de-saldo.csv`.');
  sec('Itens do histórico sem valor reconhecido', report.unparsedItems, 'Importados com valor 0 (tipo legado). Ver `itens-nao-reconhecidos.csv`.');
  sec('Missões do histórico sem missão correspondente', report.unmatchedMissions);
  sec('Resgates sem prêmio correspondente', report.unmatchedPrizes);
  sec('Fotos referenciadas que não existem mais', report.missingEvidence);
  sec('Status desconhecidos (gravados como Concluído)', report.unknownStatus);
  sec('Lançamentos sem data (gravados como 01/01/1970)', report.noDate);
  sec('Entradas duplicadas removidas', report.duplicatesRemoved);
  sec('Fotos repetidas do mesmo usuário (unificadas)', report.duplicatePhotos);
  sec('Conclusões repetidas no mesmo período', report.repeatedInPeriod, 'Mantidas e marcadas como liberadas pelo admin (cooldown_reset).');
  sec('Períodos atuais preservados sem lançamento', report.cooldownMarkers, 'Lançamento de 0 ML Coins para manter o bloqueio do período atual.');
  sec('Contadores de conquistas divergentes', report.counterDiffs, 'Foi usado o maior valor.');
  sec('Prêmios não importados', report.skippedPrizes);
  sec('Entradas do mural sem usuário identificado', report.unmatchedFeed);
  lines.push('', '## Administradores', '', ...(report.admins.length ? report.admins.map((e) => `- ${e}`) : ['- (nenhum: defina ADMIN_EMAILS)']));
  return lines.join('\n') + '\n';
}

export function toCsv(rows) {
  if (!rows.length) return '';
  const cols = Object.keys(rows[0]);
  const esc = (v) => { const s = v == null ? '' : String(v); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return '\uFEFF' + [cols.join(';'), ...rows.map((r) => cols.map((c) => esc(r[c])).join(';'))].join('\n') + '\n';
}
