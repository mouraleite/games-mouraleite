// Dados de exemplo no formato do Firestore exportado (export.mjs), com os casos
// difíceis encontrados no app antigo. "Agora" do teste: 2026-12-10 12:00 (Brasília).
export const NOW = '2026-12-10T15:00:00Z';
const ts = (iso) => ({ __ts: iso });
const ms = (iso) => new Date(iso).getTime();
const PHOTO_A = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AKp//9k=';
const PHOTO_B = PHOTO_A.replace('k=', 'Q=');
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

export const raw = {
  custom_missions: [
    { __id: 'm_foto', id: 'm_foto', name: 'Foto do Time', frequency: 'weekly', points: 10, validationType: 'photo', active: true, createdAt: '2026-11-01T10:00:00.000Z' },
    { __id: 'm_elogio', id: 'm_elogio', name: 'Elogie um colega', frequency: 'monthly', points: 10, validationType: 'praise', active: true },
    { __id: 'm_relampago', id: 'm_relampago', name: 'Missão Relâmpago', frequency: 'once', points: 30, validationType: 'button', surprise: true, durationHours: 5, expiresAt: '2026-12-01T10:00:00.000Z' },
    { __id: 'sys_jogos', id: 'sys_jogos', name: 'Dinâmica de Jogos', frequency: 'weekly', points: 20, validationType: 'photo', description: 'Editada pelo admin' },
  ],
  custom_prizes: [
    { __id: 'prize_garrafa', id: 'prize_garrafa', name: 'Garrafa Térmica', points: 650, icon: 'fa-bottle-water', quantity: 2, order: 3, image: PNG },
    { __id: 'prize_caneca', id: 'prize_caneca', name: 'Caneca Personalizada', points: 450, icon: 'fa-mug-hot', discountType: 'xpto' },
    { __id: 'p_zero', id: 'p_zero', name: 'Prêmio quebrado', points: 0 },
  ],
  mission_evidence: [
    { __id: 'ev1', id: 'ev1', userEmail: 'Ana@MouraLeite.com.br', photo: PHOTO_A, missionName: 'Foto do Time', serverTime: ts('2026-12-09T13:00:00Z') },
    { __id: 'ev2', id: 'ev2', userEmail: 'ana@mouraleite.com.br', photo: PHOTO_A, missionName: 'Integração entre Times', serverTime: ts('2026-11-20T13:00:00Z') },
    { __id: 'ev3', id: 'ev3', userEmail: 'ana@mouraleite.com.br', link: 'https://x', missionName: 'Embaixador Digital' },
  ],
  users: [
    {
      __id: 'ana@mouraleite.com.br', email: 'ana@mouraleite.com.br', username: 'Ana Souza', dept: 'pessoas', diretoria: 'financeira',
      cpf: '000.000.000-00', password: 'segredo', birth: '1990-02-03', admission: '05/06/2020',
      points: 30, streak: 7, visitCount: 40, lastVisit: 'Wed Dec 09 2026', lunchCount: 1, reuniaoCount: 0,
      lastCheckIn: 'Thu Dec 10 2026', lastCustomDaily_sys_checkin: 'Thu Dec 10 2026',
      lastCustomWeekly_sys_reuniao: '50-2026',            // feito nesta semana, sem lançamento -> marcador
      lastLinkedInMonth: '11-2026',                       // mês passado -> ignorado
      lastBoostMonth: '12-2026', boostActiveUntil: ms('2026-12-11T10:00:00Z'),
      lastBoughtPrize_prize_garrafa: ms('2026-07-01T15:00:00Z'),
      rank: 'Platina',                                    // campo antigo, ignorado
      history: [
        { user: 'Ana Souza', item: 'Missão: Check-in Diário (+1 ML Coins)', date: '10/12/2026', time: '09:00', status: 'Concluído', serverTime: ms('2026-12-10T12:00:00Z') },
        { user: 'Ana Souza', item: 'Missão: Check-in Diário (+1 ML Coins)', date: '10/12/2026', time: '09:00', status: 'Concluído', serverTime: ms('2026-12-10T12:00:00Z') },
        { user: 'Ana Souza', item: 'Missão: Almoço Moura Leite', date: '01/06/2026', time: '12:30', status: 'Concluído' },
        { user: 'Ana Souza', item: 'Missão: Integração entre Times (+5 ML Coins)', date: '02/06/2026', time: '12:30', status: 'Validando', evidenceId: 'ev2', hasPhoto: true, photo: '[EVIDENCIA_SALVA]', serverTime: ms('2026-06-02T15:30:00Z') },
        { user: 'Ana Souza', item: 'Garrafa Térmica (-650 ML Coins)', date: '01/07/2026', time: '12:00', status: 'Concluído', serverTime: ms('2026-07-01T15:00:00Z') },
        { user: 'Ana Souza', item: 'Boost de Pontos 2x (24h) (-50 ML Coins)', date: '05/12/2026', time: '10:00', status: 'Ativo', serverTime: ms('2026-12-05T13:00:00Z') },
        { user: 'Ana Souza', item: 'Elogio enviado para: Bruno Lima (Missão: Elogie um colega) (+0 ML Coins)', date: '03/12/2026', time: '10:00', status: 'Concluído', link: 'https://engage.cloud.microsoft/x', praisedUser: 'bruno@mouraleite.com.br', serverTime: ms('2026-12-03T13:00:00Z') },
        { user: 'Ana Souza', item: 'Missão: Foto do Time (+11 ML Coins)', date: '09/12/2026', time: '10:00', status: 'Validando', evidenceId: 'ev1', hasPhoto: true, serverTime: ms('2026-12-09T13:00:00Z') },
        { user: 'Ana Souza', item: 'Missão: Foto do Time (+11 ML Coins)', date: '08/12/2026', time: '10:00', status: 'Validando', evidenceId: 'ev404', hasPhoto: true, serverTime: ms('2026-12-08T13:00:00Z') },
        { user: 'Ana Souza', item: 'Item estranho sem valor', date: '01/01/2026', time: '10:00', status: 'Concluído' },
        { user: 'Ana Souza', item: 'Missão: Reunião de Integração (+8 Moura Coins)', date: '20/05/2026', time: '10:00', status: 'Pendente' },
        { user: 'Ana Souza', item: 'Ajuste Administrativo (-5 ML Coins)', date: '21/05/2026', time: '10:00', status: 'Concluído' },
      ],
    },
    {
      __id: 'bruno@mouraleite.com.br', username: 'Bruno Lima', points: 30,     // sem campo email; sem dept/diretoria
      lunchCount: 0,
      history: [
        { user: 'Bruno Lima', item: 'Elogio recebido de: Ana Souza (Missão: Elogie um colega) (+10 ML Coins)', status: 'Concluído', fromUser: 'ana@mouraleite.com.br', serverTime: ms('2026-12-03T13:00:00Z'), link: 'https://engage.cloud.microsoft/x' },
        { user: 'Bruno Lima', item: 'Missão: Embaixador Digital (+15 ML Coins)', status: 'Recusado', rejectReason: 'Link inválido', link: 'https://x', serverTime: ms('2026-12-02T13:00:00Z') },
        { user: 'Bruno Lima', item: 'Missão: Dinâmica de Jogos (+20 ML Coins)', status: 'Concluído', photo: PHOTO_B, serverTime: ms('2026-12-07T13:00:00Z') },
        { user: 'Bruno Lima', item: 'Caneca Personalizada (-450 ML Coins)', status: 'Recusado', serverTime: ms('2026-12-08T13:00:00Z') },
      ],
    },
    { __id: 'externo@gmail.com', email: 'externo@gmail.com', username: 'Externo', points: 99, history: [] },
    { __id: 'admin@mouraleite.com.br', email: 'admin@mouraleite.com.br', username: 'ADMIN', points: 1500, password: 'admin', history: [] },
  ],
  social_feed: [
    { __id: 'f1', user: 'Ana Souza', action: 'atingiu o nível Bronze! 🚀', icon: 'fa-medal', timestamp: ts('2026-07-01T15:00:05Z') },
    { __id: 'f2', user: 'Ana Souza', action: 'atingiu o nível Bronze! 🚀', icon: 'fa-medal', timestamp: ts('2026-07-02T15:00:05Z') },
    { __id: 'f3', user: 'Fulano Sumido', action: 'atingiu o nível Prata! 🚀', icon: 'fa-award', timestamp: ts('2026-08-01T15:00:05Z') },
  ],
  mission_logs: [
    { __id: 'l1', userId: 'ana@mouraleite.com.br', missionId: 'sys_checkin', missionName: 'Check-in Diário', success: true, serverTime: ts('2026-12-10T12:00:00Z') },
  ],
};
