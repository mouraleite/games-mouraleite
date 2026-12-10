// =============================================================================
// Passo 1: exporta as coleções do Firestore (projeto game-mouraleite) para JSON.
//
// Uso:
//   $env:GOOGLE_APPLICATION_CREDENTIALS = "C:\caminho\chave-servico.json"
//   node export.mjs [pasta-de-saida]          (padrão: ./data)
//
// A chave de serviço NUNCA vai para o Git (ver .gitignore). Só leitura: este
// script não altera nada no Firestore.
// =============================================================================
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const COLLECTIONS = ['users', 'custom_missions', 'custom_prizes', 'social_feed', 'mission_evidence', 'mission_logs'];
const outDir = path.resolve(process.argv[2] || 'data');

if (!process.env.GOOGLE_APPLICATION_CREDENTIALS) {
  console.error('Defina GOOGLE_APPLICATION_CREDENTIALS com o caminho da chave de serviço do Firebase.');
  process.exit(1);
}

initializeApp({ credential: applicationDefault() });
const db = getFirestore();

// Timestamps do Firestore viram {"__ts": "ISO"} para sobreviver ao JSON.
const plain = (v) => {
  if (v instanceof Timestamp) return { __ts: v.toDate().toISOString() };
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === 'object') {
    if (typeof v.toDate === 'function') return { __ts: v.toDate().toISOString() };
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  }
  return v;
};

await mkdir(outDir, { recursive: true });
const summary = {};
for (const name of COLLECTIONS) {
  const docs = [];
  // Paginação por id do documento (coleções podem ser grandes, ex.: fotos).
  let last = null;
  for (;;) {
    let q = db.collection(name).orderBy('__name__').limit(300);
    if (last) q = q.startAfter(last);
    const snap = await q.get();
    if (snap.empty) break;
    snap.forEach((d) => docs.push({ __id: d.id, ...plain(d.data()) }));
    last = snap.docs[snap.docs.length - 1];
    process.stdout.write(`\r${name}: ${docs.length}`);
  }
  process.stdout.write('\n');
  await writeFile(path.join(outDir, `${name}.json`), JSON.stringify(docs));
  summary[name] = docs.length;
}
await writeFile(path.join(outDir, '_export.json'),
  JSON.stringify({ exported_at: new Date().toISOString(), project: process.env.GCLOUD_PROJECT || null, counts: summary }, null, 2));
console.log('Exportação concluída em', outDir, summary);
