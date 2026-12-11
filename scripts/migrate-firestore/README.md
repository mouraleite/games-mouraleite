# Migração de dados: Firestore → Supabase

Leva os dados do Firebase antigo (projeto `game-mouraleite`) para o Supabase
(`games-mouraleite`, ref `ogahgstcjtpselzginmr`).

São dois passos separados:

| Passo | Script | Lê | Grava |
|---|---|---|---|
| 1. Exportar | `export.mjs` | Firestore (somente leitura) | `data/*.json` |
| 2. Importar | `import.mjs` | `data/*.json` | relatório em `report/`, e com `--apply` o Supabase |

`data/` e `report/` contêm dados pessoais (o Firestore antigo tem até senhas e
CPF). Eles estão no `.gitignore`: **não envie para o Git nem compartilhe**.
Apague as duas pastas depois da virada.

## Pré-requisitos

- Node.js 18 ou mais novo.
- **Chave de serviço do Firebase** (JSON) do projeto `game-mouraleite`, pedida ao
  administrador do Firebase. Guarde fora da pasta do projeto.
- **Chave `service_role` do Supabase**: Dashboard → Project Settings → API Keys.
  Ela ignora todas as regras de acesso, então use só no terminal e nunca no site.
- A lista de e-mails de quem será **administrador** (contas Microsoft reais).
- As migrações de `supabase/migrations` aplicadas, **incluindo a `006`**.

```powershell
cd scripts\migrate-firestore
npm install
```

## 1. Exportar do Firestore

```powershell
$env:GOOGLE_APPLICATION_CREDENTIALS = "C:\chaves\game-mouraleite-servico.json"
node export.mjs
```

Gera `data/users.json`, `custom_missions.json`, `custom_prizes.json`,
`social_feed.json`, `mission_evidence.json`, `mission_logs.json` e `_export.json`
com as contagens.

## 2. Simular a importação (não grava nada)

```powershell
$env:ADMIN_EMAILS = "pessoa1@mouraleite.com.br,pessoa2@mouraleite.com.br"
node import.mjs
```

Leia `report/relatorio.md` e os CSVs (abrem no Excel). O que olhar:

- **ajustes-de-saldo.csv**: usuários cujo histórico não soma o saldo do
  Firestore. O saldo do Firestore é mantido, e entra no extrato um lançamento
  "Ajuste de saldo da migração" com a diferença. Diferenças grandes merecem uma
  olhada do RH antes da virada.
- **usuarios-ignorados.csv**: e-mails fora de `@mouraleite.com.br` não entram,
  porque o login novo só aceita contas da empresa.
- **itens-nao-reconhecidos.csv**, **missoes-nao-encontradas.csv** e
  **premios-nao-encontrados.csv**: textos antigos sem valor ou sem
  correspondência. São importados assim mesmo, como lançamento "legado".
- **fotos-ausentes.csv**: lançamentos que apontam para uma foto que não existe
  mais no Firestore.

## 3. Carregar no Supabase

```powershell
$env:SUPABASE_URL = "https://ogahgstcjtpselzginmr.supabase.co"
$env:SUPABASE_SERVICE_ROLE_KEY = "<chave service_role>"
$env:ADMIN_EMAILS = "pessoa1@mouraleite.com.br,pessoa2@mouraleite.com.br"
node import.mjs --apply
```

No fim, o script confere se o saldo e o gasto de cada perfil importado batem com
a soma do extrato. Ele gera `report/divergencias-pos-carga.csv` se houver
divergência e `report/falhas-de-upload.csv` se alguma foto ou imagem não subiu.

### Pode rodar de novo?

Sim, e esse é o plano: rodar no **ensaio** e de novo na **virada**, com o
Firestore já congelado.

- **Perfis:** são atualizados pelo e-mail, mantendo o id e o vínculo com o login
  Microsoft de quem já entrou no app novo.
- **Dados dos usuários importados:** extrato, fotos, mural e logs são apagados e
  recarregados.
- **Perfis criados direto no app novo** (que não existem no Firestore): não são
  tocados.
- **Atenção:** o que um usuário importado fizer no app novo entre o ensaio e a
  virada **é apagado** na recarga. Durante o ensaio, use só contas de teste.

## Regras da conversão

| Firestore | Supabase |
|---|---|
| `users/{email}` | `profiles`: sem senha, sem CPF. `profile_completed` só se tiver departamento e diretoria; quem não tiver completa no primeiro acesso. |
| `users.history[]` | `transactions`. O valor sai do texto "(+N ML Coins)" (também aceita "pts" e "Moura Coins"). Itens antigos sem valor usam a mesma tabela do `auditoria.html`. |
| Duplicatas do histórico | São removidas com a mesma regra do app antigo (data, hora, item e usuário iguais). |
| Missão repetida no mesmo período | A primeira vale; as outras ficam marcadas como "liberadas pelo admin" (`cooldown_reset`). |
| Campos `last*` do período atual | Se o app antigo dizia "já fez" e não há lançamento, entra um lançamento de 0 ML Coins para manter o bloqueio até o próximo período. |
| `mission_evidence` e fotos embutidas no histórico | Vão para o Storage, no bucket privado `evidences`, em `legacy/<perfil>/`. Fotos iguais do mesmo usuário viram uma só. |
| Imagem base64 dos prêmios | Vai para o bucket público `prizes`, em `legacy/`. |
| Nível | Calculado pelo total gasto em prêmios e boost (recusados não contam). |
| Mural | As entradas existentes de subida de nível são mantidas sem duplicatas. As subidas de nível que faltam são criadas na data em que o nível foi atingido. |
| Contadores de conquistas | Fica o maior valor entre o gravado e o contado no histórico. |
| Administradores | Só os e-mails de `ADMIN_EMAILS`. O `admin@mouraleite.com.br` genérico é importado como usuário comum; desative-o depois se ninguém usar. |

## Teste

`npm test` roda a conversão sobre dados de exemplo (`test/fixture.mjs`) e
carrega o resultado num Postgres embutido (PGlite) com todas as migrações. Assim
ele confere as restrições do banco, o fechamento do saldo, o vínculo no primeiro
login e o bloqueio do período atual.
