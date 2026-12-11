// Cliente Supabase (substitui firebase-config.js).
// A publishable key é pública por definição: o acesso aos dados é controlado
// pelas políticas RLS e pelas funções do banco, não por esta chave.
(function () {
  const SUPABASE_URL = 'https://ogahgstcjtpselzginmr.supabase.co';
  const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_CR3xe3fFjndnoaf3emRy2g_Y-X63aHV';

  if (!window.supabase || !window.supabase.createClient) {
    console.error('SDK do Supabase não carregou (verifique a conexão com o CDN).');
    return;
  }

  window.sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
  });
})();
