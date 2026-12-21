// =============================================================================
// Camada de dados Moura Leite Games (Supabase)
//
// Carrega perfil, extrato, missões, prêmios e ranking do Supabase e os entrega
// no MESMO formato que o script.js usava com o Firestore (objetos "legados"
// gravados no localStorage). Assim as telas continuam iguais; só as gravações
// mudaram: agora passam pelas funções do banco (RPC), que validam tudo no
// servidor.
//
// Expõe window.ML e window.mlReady (Promise resolvida quando os dados iniciais
// estão no localStorage; o script.js só começa depois dela).
// =============================================================================
(function () {
  const sb = window.sb;
  const TZ = 'America/Sao_Paulo';
  const LS = {
    user: 'moura_leite_user',
    all: 'moura_leite_all_users',
    missions: 'moura_leite_missions',
    prizes: 'moura_leite_prizes',
  };

  // Chaves antigas que guardavam dados sensíveis ou migrações locais.
  ['moura_leite_global_history', 'moura_leite_master_reset_v2', 'moura_leite_seeded_v2',
   'moura_leite_prizes_seeded_v1'].forEach((k) => { try { localStorage.removeItem(k); } catch (e) {} });

  // ---------------------------------------------------------------------------
  // Datas e períodos
  // ---------------------------------------------------------------------------
  const pad2 = (n) => String(n).padStart(2, '0');
  const spParts = (d) => {
    const p = {};
    new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(d).forEach((x) => { p[x.type] = x.value; });
    return { y: +p.year, m: +p.month, d: +p.day };
  };
  const isoWeek = (y, m, d) => {
    const dt = new Date(Date.UTC(y, m - 1, d));
    const day = dt.getUTCDay() || 7;
    dt.setUTCDate(dt.getUTCDate() + 4 - day);
    const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
    return { year: dt.getUTCFullYear(), week: Math.ceil(((dt - yearStart) / 86400000 + 1) / 7) };
  };
  // Mesmo formato de private.period_key no banco.
  const serverKey = (freq, date = new Date()) => {
    const { y, m, d } = spParts(date);
    if (freq === 'daily') return `${y}-${pad2(m)}-${pad2(d)}`;
    if (freq === 'weekly') { const w = isoWeek(y, m, d); return `${w.year}-W${pad2(w.week)}`; }
    if (freq === 'monthly') return `${y}-${pad2(m)}`;
    return 'once';
  };
  // Formatos que o script.js usa para marcar "concluído no período".
  const legacyKeys = () => {
    const now = new Date();
    const { y, m, d } = spParts(now);
    const w = isoWeek(y, m, d);
    return {
      today: new Date(y, m - 1, d).toDateString(),
      week: `${w.week}-${w.year}`,
      month: `${m}-${y}`,
    };
  };
  const legacyFlagName = (freq, id) =>
    (freq === 'daily' ? 'lastCustomDaily_' : freq === 'weekly' ? 'lastCustomWeekly_'
      : freq === 'monthly' ? 'lastCustomMonthly_' : 'lastCustomOnce_') + id;
  const fmtDate = (d) => d.toLocaleDateString('pt-BR', { timeZone: TZ });
  const fmtTime = (d) => d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: TZ });

  // ---------------------------------------------------------------------------
  // Conversões Supabase -> formato legado
  // ---------------------------------------------------------------------------
  const missionToLegacy = (m) => ({
    id: m.id, name: m.name, description: m.description || '', frequency: m.frequency,
    points: m.points, icon: m.icon, color: m.color, validationType: m.validation_type,
    active: m.active, surprise: m.surprise, durationHours: m.duration_hours,
    expiresAt: m.expires_at, createdAt: m.created_at, updatedAt: m.updated_at,
  });

  const prizeImageUrl = (path) =>
    path ? sb.storage.from('prizes').getPublicUrl(path).data.publicUrl : undefined;

  const prizeToLegacy = (p) => ({
    id: p.id, name: p.name, points: p.points, desc: p.description || '', icon: p.icon || '',
    color: p.color, image: prizeImageUrl(p.image_path), imagePath: p.image_path,
    active: p.active, order: p.sort_order, quantity: p.quantity, cooldownDays: p.cooldown_days,
    discountType: p.discount_type || '', createdAt: p.created_at, updatedAt: p.updated_at,
  });

  const txToLegacy = (t, owner, emailById) => {
    const when = new Date(t.created_at);
    const sign = t.amount < 0 ? '-' : '+';
    const tx = {
      txId: t.id,
      kind: t.kind,
      missionId: t.mission_id,
      prizeId: t.prize_id,
      user: owner.username,
      email: owner.email,
      item: `${t.description} (${sign}${Math.abs(t.amount)} ML Coins)`,
      amount: t.amount,
      date: fmtDate(when),
      time: fmtTime(when),
      status: t.status,
      serverTime: when.getTime(),
    };
    if (t.link) tx.link = t.link;
    if (t.evidence_id) { tx.evidenceId = t.evidence_id; tx.hasPhoto = true; tx.photo = '[EVIDENCIA_SALVA]'; }
    if (t.reject_reason) tx.rejectReason = t.reject_reason;
    if (t.counterpart_id && emailById) {
      if (t.kind === 'praise_sent') tx.praisedUser = emailById[t.counterpart_id];
      if (t.kind === 'praise_received') tx.fromUser = emailById[t.counterpart_id];
    }
    return tx;
  };

  // Perfil + extrato -> objeto "storedUser" do script.js
  const profileToLegacy = (p, txs, missionsById, emailById) => {
    const u = {
      id: p.id, email: p.email, username: p.username, dept: p.dept || '', diretoria: p.diretoria || '',
      birth: p.birth, admission: p.admission, points: p.points, rank: p.rank_name,
      coinsSpent: p.coins_spent, streak: p.streak, visitCount: p.visit_count,
      lunchCount: p.lunch_count, reuniaoCount: p.reuniao_count, linkedInCount: p.linkedin_count,
      vivaEngageCount: p.vivaengage_count, gamesCount: p.games_count,
      boostActiveUntil: p.boost_active_until ? new Date(p.boost_active_until).getTime() : null,
      disabled: p.disabled, isAdmin: p.is_admin, profileCompleted: p.profile_completed,
      history: (txs || []).map((t) => txToLegacy(t, p, emailById)),
    };

    const lk = legacyKeys();
    if (p.last_visit) {
      const [yy, mm, dd] = p.last_visit.split('-').map(Number);
      u.lastVisit = new Date(yy, mm - 1, dd).toDateString();
    }

    // Marcações de "já concluído neste período" (só para a interface;
    // o banco é quem realmente bloqueia).
    const legacyValue = { daily: lk.today, weekly: lk.week, monthly: lk.month, once: 'completed' };
    const sysFlag = {
      sys_checkin: ['lastCheckIn', lk.today], sys_lunch: ['lastLunchWeek', lk.week],
      sys_reuniao: ['lastReuniaoWeek', lk.week], sys_jogos: ['lastGamesWeek', lk.week],
      sys_embaixador: ['lastLinkedInMonth', lk.month], sys_vivaengage: ['lastVivaEngageMonth', lk.month],
    };
    (txs || []).forEach((t) => {
      if ((t.kind === 'mission' || t.kind === 'praise_sent') && !t.cooldown_reset && t.mission_id) {
        const m = missionsById[t.mission_id];
        if (!m) return;
        if (t.period_key === serverKey(m.frequency)) {
          u[legacyFlagName(m.frequency, m.id)] = legacyValue[m.frequency];
          if (sysFlag[m.id]) u[sysFlag[m.id][0]] = sysFlag[m.id][1];
        }
      }
      if (t.kind === 'boost' && t.status !== 'Recusado' && t.period_key === serverKey('monthly')) {
        u.lastBoostMonth = lk.month;
      }
      if (t.kind === 'prize' && t.prize_id && !['Recusado', 'Cancelado'].includes(t.status)) {
        const key = 'lastBoughtPrize_' + t.prize_id;
        const ms = new Date(t.created_at).getTime();
        if (!u[key] || ms > u[key]) u[key] = ms;
      }
    });
    return u;
  };

  // ---------------------------------------------------------------------------
  // Leitura
  // ---------------------------------------------------------------------------
  const must = ({ data, error }) => { if (error) throw error; return data; };

  // Lê todas as linhas de uma tabela. O servidor devolve no máximo 1000 por
  // consulta: a primeira página traz o total e as demais saem em paralelo.
  // `modify` aplica filtros e ordenação (sempre terminar com uma coluna única,
  // para as páginas não repetirem nem pularem linhas).
  const PAGE_SIZE = 1000;
  const fetchAll = async (table, cols, modify = (q) => q) => {
    const first = await modify(sb.from(table).select(cols, { count: 'exact' })).range(0, PAGE_SIZE - 1);
    const rows = must(first) || [];
    const total = first.count ?? rows.length;
    if (rows.length < PAGE_SIZE || total <= PAGE_SIZE) return rows;
    const pages = [];
    for (let from = PAGE_SIZE; from < total; from += PAGE_SIZE) {
      pages.push(modify(sb.from(table).select(cols)).range(from, from + PAGE_SIZE - 1).then(must));
    }
    (await Promise.all(pages)).forEach((p) => rows.push(...p));
    return rows;
  };

  // Só as colunas que a tela usa (a coluna `legacy`, com o histórico bruto da
  // migração, é mais da metade do volume e não é lida no navegador).
  const TX_COLS = 'id,user_id,kind,mission_id,prize_id,description,amount,status,'
    + 'period_key,cooldown_reset,evidence_id,link,counterpart_id,reject_reason,created_at';

  let me = null; // linha de profiles do usuário logado

  // Uma chamada só. Devolve null se a função não existir no banco.
  let snapshotUnavailable = false;
  const loadSnapshot = async () => {
    if (snapshotUnavailable) return null;
    const { data, error } = await sb.rpc('load_portal');
    if (error) {
      if (error.code === 'PGRST202' || error.code === '42883') { snapshotUnavailable = true; return null; }
      throw error;
    }
    return data || { profile: null };
  };

  // Caminho antigo, com várias consultas (reserva).
  const loadByQueries = async (authUserId) => {
    const profile = must(await sb.from('profiles').select('*')
      .eq('auth_user_id', authUserId).maybeSingle());
    if (!profile) return { profile: null };
    const byNewest = (q) => q.order('created_at', { ascending: false }).order('id');
    const [missions, prizes, others, transactions] = await Promise.all([
      fetchAll('missions', '*', (q) => q.order('created_at').order('id')),
      fetchAll('prizes', '*', (q) => q.order('sort_order').order('id')),
      profile.is_admin
        ? fetchAll('profiles', '*', (q) => q.order('username').order('id'))
        : sb.rpc('get_ranking').then(must),
      fetchAll('transactions', TX_COLS,
        profile.is_admin ? byNewest : (q) => byNewest(q.eq('user_id', profile.id))),
    ]);
    return profile.is_admin
      ? { profile, missions, prizes, profiles: others, transactions }
      : { profile, missions, prizes, ranking: others, transactions };
  };

  const load = async () => {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) throw Object.assign(new Error('Sem sessão'), { code: 'no_session' });

    // Caminho principal: tudo numa chamada só (função load_portal, migração 009).
    // Se a função ainda não existir no banco, cai no caminho antigo, com várias
    // consultas.
    const snap = (await loadSnapshot()) || (await loadByQueries(session.user.id));
    const { profile, missions, prizes } = snap;
    if (!profile) throw Object.assign(new Error('Perfil não encontrado'), { code: 'no_profile' });
    if (profile.disabled) throw Object.assign(new Error('Conta desativada'), { code: 'disabled' });
    if (!profile.profile_completed) throw Object.assign(new Error('Cadastro incompleto'), { code: 'incomplete' });
    me = profile;

    let profiles;
    const txByUser = {};
    if (snap.profiles) {
      // Admin: todos os perfis e todo o extrato (RLS libera só para admin).
      profiles = snap.profiles;
    } else {
      profiles = (snap.ranking || []).map((r) => ({
        id: r.id, email: r.email, username: r.username, dept: r.dept, diretoria: r.diretoria,
        points: r.points, rank_name: r.rank_name, is_admin: false, disabled: false,
      }));
      if (!profiles.some((x) => x.id === profile.id)) profiles.push(profile);
    }
    (snap.transactions || []).forEach((t) => { (txByUser[t.user_id] = txByUser[t.user_id] || []).push(t); });
    txByUser[profile.id] = txByUser[profile.id] || [];
    const missionsById = Object.fromEntries(missions.map((m) => [m.id, m]));
    const emailById = Object.fromEntries(profiles.map((x) => [x.id, x.email]));

    const meLegacy = profileToLegacy(profile, txByUser[profile.id], missionsById, emailById);
    const allLegacy = profiles.map((x) => (x.id === profile.id
      ? meLegacy
      : profileToLegacy({ streak: 0, visit_count: 0, ...x }, txByUser[x.id] || [], missionsById, emailById)));

    // Preserva as notificações locais (continuam só neste navegador, como antes).
    let prev = null;
    try { prev = JSON.parse(localStorage.getItem(LS.user)); } catch (e) {}
    if (prev && prev.email === meLegacy.email && Array.isArray(prev.notifications)) {
      meLegacy.notifications = prev.notifications;
    }

    const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { console.warn('localStorage cheio:', k, e); } };
    save(LS.user, meLegacy);
    save(LS.all, allLegacy);
    save(LS.missions, missions.map(missionToLegacy));
    save(LS.prizes, prizes.map(prizeToLegacy));

    return { me: meLegacy, allUsers: allLegacy };
  };

  // ---------------------------------------------------------------------------
  // Atualização e tempo real
  // ---------------------------------------------------------------------------
  const listeners = [];
  let refreshing = null;
  let refreshTimer = null;
  let refreshWhenVisible = false;
  const REFRESH_DELAY_MS = 1500;
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && refreshWhenVisible) {
      refreshWhenVisible = false;
      refresh().catch(handleLoadError);
    }
  });

  const refresh = async () => {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      try {
        const data = await load();
        listeners.forEach((cb) => { try { cb(data); } catch (e) { console.error(e); } });
        return data;
      } finally { refreshing = null; }
    })();
    return refreshing;
  };
  const scheduleRefresh = () => {
    clearTimeout(refreshTimer);
    // Junta várias mudanças seguidas (vários check-ins ao mesmo tempo) numa
    // recarga só. Com a aba em segundo plano, espera ela voltar a ficar visível.
    refreshTimer = setTimeout(() => {
      if (document.hidden) { refreshWhenVisible = true; return; }
      refresh().catch(handleLoadError);
    }, REFRESH_DELAY_MS);
  };

  const feedListeners = [];
  const fetchFeed = async () => {
    const rows = must(await sb.from('social_feed').select('*')
      .order('created_at', { ascending: false }).limit(200));
    return rows.map((r) => ({ user: r.user_name, action: r.action, icon: r.icon, timestamp: r.created_at }));
  };
  const emitFeed = async () => {
    try { const docs = await fetchFeed(); feedListeners.forEach((cb) => cb(docs)); }
    catch (e) { console.warn('Erro ao carregar Mural de Conquistas:', e); }
  };

  const subscribeRealtime = () => {
    sb.channel('ml-app')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'missions' }, scheduleRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'prizes' }, scheduleRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles' }, scheduleRefresh)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'social_feed' }, () => {
        emitFeed();
        scheduleRefresh(); // ranking pode ter mudado
      })
      .subscribe();
  };

  // ---------------------------------------------------------------------------
  // Gravações (todas validadas no servidor)
  // ---------------------------------------------------------------------------
  // Retorna o jsonb da função ({ok:true,...} ou {ok:false,code,message}).
  const rpc = async (fn, args) => {
    const { data, error } = await sb.rpc(fn, args || {});
    if (error) {
      console.error(`Erro em ${fn}:`, error);
      return { ok: false, code: 'server_error', message: error.message || 'Erro ao falar com o servidor.' };
    }
    return data;
  };

  const sha256Hex = async (text) => {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
  };
  const dataUrlToBlob = async (dataUrl) => (await fetch(dataUrl)).blob();
  const extFromType = (type) => ({ 'image/png': 'png', 'image/webp': 'webp', 'image/svg+xml': 'svg' }[type] || 'jpg');

  // Envia a foto comprimida para o Storage e registra a evidência.
  const uploadEvidence = async (dataUrl, missionId) => {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) return { ok: false, code: 'no_session', message: 'Sessão expirada. Entre novamente.' };
    const hash = await sha256Hex(dataUrl);
    const blob = await dataUrlToBlob(dataUrl);
    const path = `${session.user.id}/${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${extFromType(blob.type)}`;
    const up = await sb.storage.from('evidences').upload(path, blob, { contentType: blob.type || 'image/jpeg', upsert: false });
    if (up.error) {
      console.error('Upload da evidência falhou:', up.error);
      return { ok: false, code: 'upload_failed', message: 'Não foi possível enviar a foto. Verifique sua conexão e tente novamente.' };
    }
    const res = await rpc('register_evidence', { p_storage_path: path, p_sha256: hash, p_mission_id: missionId });
    if (!res.ok) await sb.storage.from('evidences').remove([path]); // não deixa arquivo órfão
    return res;
  };

  const signedUrlCache = {};
  const evidenceUrl = async (evidenceId) => {
    if (signedUrlCache[evidenceId] && signedUrlCache[evidenceId].exp > Date.now()) return signedUrlCache[evidenceId].url;
    const ev = must(await sb.from('evidences').select('storage_path').eq('id', evidenceId).maybeSingle());
    if (!ev) return null;
    const { data, error } = await sb.storage.from('evidences').createSignedUrl(ev.storage_path, 3600);
    if (error) throw error;
    signedUrlCache[evidenceId] = { url: data.signedUrl, exp: Date.now() + 50 * 60 * 1000 };
    return data.signedUrl;
  };

  // Admin: missões
  const saveMission = async (m) => {
    const row = {
      name: m.name, description: m.description, frequency: m.frequency, points: m.points,
      icon: m.icon, color: m.color, validation_type: m.validationType || 'button',
      active: m.active !== false, surprise: !!m.surprise,
      duration_hours: m.durationHours || null, expires_at: m.expiresAt || null,
    };
    if (m.id) row.id = m.id;
    must(await sb.from('missions').upsert(row));
  };
  const deleteMission = async (id) => { must(await sb.from('missions').delete().eq('id', id)); };

  // Admin: prêmios. "image" pode ser data URL (nova imagem), URL pública
  // (imagem já existente) ou vazio (usa ícone).
  const savePrize = async (p) => {
    let imagePath = null;
    if (p.image && p.image.startsWith('data:')) {
      const blob = await dataUrlToBlob(p.image);
      if (blob.size > 2 * 1024 * 1024) throw new Error('Imagem muito grande (máx. 2 MB).');
      imagePath = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${extFromType(blob.type)}`;
      must(await sb.storage.from('prizes').upload(imagePath, blob, { contentType: blob.type, upsert: false }));
    } else if (p.image && p.imagePath) {
      imagePath = p.imagePath;
    }
    const row = {
      name: p.name, points: p.points, description: p.desc || null, icon: imagePath ? null : (p.icon || null),
      color: p.color, image_path: imagePath, active: p.active !== false, sort_order: p.order || 0,
      quantity: Number.isInteger(p.quantity) ? p.quantity : -1, cooldown_days: p.cooldownDays || 0,
      discount_type: p.discountType || '',
    };
    if (p.id) row.id = p.id;
    must(await sb.from('prizes').upsert(row));
  };
  const deletePrize = async (id) => { must(await sb.from('prizes').delete().eq('id', id)); };

  // Extrato de um usuário (modal do admin), já no formato legado.
  const fetchUserHistory = async (email) => {
    const all = JSON.parse(localStorage.getItem(LS.all) || '[]');
    const u = all.find((x) => x.email === email);
    return u ? (u.history || []) : [];
  };

  const signOut = async () => {
    try { await sb.auth.signOut(); } catch (e) {}
    Object.values(LS).forEach((k) => localStorage.removeItem(k));
    window.location.replace('login.html');
  };

  // ---------------------------------------------------------------------------
  // Inicialização
  // ---------------------------------------------------------------------------
  const handleLoadError = (err) => {
    console.error('Falha ao carregar dados:', err);
    if (err && err.code === 'incomplete') { window.location.replace('login.html#completar'); return; }
    if (err && (err.code === 'no_session' || err.code === 'no_profile')) {
      Object.values(LS).forEach((k) => localStorage.removeItem(k));
      window.location.replace('login.html');
      return;
    }
    if (err && err.code === 'disabled') {
      alert('Sua conta está desativada. Procure o RH.');
      signOut();
      return;
    }
    throw err;
  };

  window.ML = {
    refresh, onChange: (cb) => listeners.push(cb), onFeed: (cb) => { feedListeners.push(cb); emitFeed(); },
    rpc, uploadEvidence, evidenceUrl, saveMission, deleteMission, savePrize, deletePrize,
    fetchUserHistory, signOut, serverKey, get me() { return me; },
  };

  window.mlReady = (async () => {
    if (!sb) {
      alert('Não foi possível carregar o sistema. Verifique sua conexão e recarregue a página.');
      throw new Error('Supabase indisponível');
    }
    try {
      // Os scripts ficam no meio do <body>: espera o HTML inteiro (modais etc.).
      const domReady = document.readyState === 'loading'
        ? new Promise((r) => document.addEventListener('DOMContentLoaded', r, { once: true }))
        : Promise.resolve();
      await Promise.all([load(), domReady]);
    } catch (err) {
      handleLoadError(err);
      return new Promise(() => {}); // página está sendo redirecionada
    }
    subscribeRealtime();
    // Sessão encerrada em outra aba -> volta para o login.
    sb.auth.onAuthStateChange((event) => { if (event === 'SIGNED_OUT') window.location.replace('login.html'); });
  })();
})();
