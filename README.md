# Portal de Gamificação Moura Leite

Site estático (HTML, CSS e JavaScript, sem etapa de build) hospedado na
**Vercel**, com dados e login no **Supabase** (`games-mouraleite`, ref
`ogahgstcjtpselzginmr`). O login é só com a conta Microsoft da Moura Leite.

## Arquivos

| Arquivo | Para que serve |
|---|---|
| `index.html`, `style.css`, `script.js` | Telas do portal |
| `login.html` | Entrada com Microsoft e cadastro no primeiro acesso |
| `supabase-client.js` | Conexão com o Supabase (URL e chave publicável, que pode ser pública) |
| `ml-data.js` | Camada de dados: lê do Supabase e chama as funções do banco |
| `vercel.json` | Cabeçalhos de segurança e cache na Vercel |
| `.vercelignore` | Garante que só os arquivos do site acima sejam publicados |
| `supabase/migrations/` | Banco: tabelas, regras de acesso (RLS) e funções |
| `supabase/tests/` | Teste das funções do banco (PGlite) |
| `scripts/migrate-firestore/` | Migração dos dados do Firebase antigo |

As regras de pontos, cooldown, estoque e nível ficam **no banco**. O navegador
só pede a ação e mostra o resultado.

## Publicar na Vercel (primeira vez)

1. **Código no GitHub:** envie este conteúdo para `mouraleite/games-mouraleite`
   numa branch `migracao-supabase`. O Git precisa estar instalado.
2. **Criar o projeto** na Vercel, na **equipe da Moura Leite**: *Add New →
   Project → Import* do repositório `games-mouraleite`.
   - Framework Preset: **Other**
   - Root Directory: `./`
   - Build Command e Install Command: deixe vazios (o `vercel.json` já desliga)
   - Output Directory: `.`
   - Sem variáveis de ambiente: o site não usa nenhuma.
3. **Deploy.** Cada push numa branch gera um endereço de *preview*, e a `main`
   vai para produção. Anote o endereço de produção, por exemplo
   `https://games-mouraleite.vercel.app`.
4. **Supabase → Authentication → URL Configuration:**
   - **Site URL:** o endereço de produção.
   - **Redirect URLs:**
     - `https://games-mouraleite.vercel.app/login.html` (o endereço real de produção)
     - `https://games-mouraleite-*-<equipe>.vercel.app/login.html`, para os
       previews. Copie o formato exato de um endereço de preview na Vercel.
     - `http://localhost:5173/login.html`, só se for testar localmente.
5. **Supabase → Authentication → Providers:**
   - **Azure (Microsoft):** precisa do App Registration da TI (Fase 2).
     - Client ID e Secret do App Registration.
     - Azure Tenant URL: `https://login.microsoftonline.com/34bf99e3-12de-4814-ab19-0d0f90fab15b`
       (sem `/v2.0` no final: o Supabase acrescenta o caminho sozinho)
     - Secret Value: a coluna **Valor** do segredo no Entra, não a "ID secreto"
     - No Entra, o Redirect URI do App Registration deve ser
       `https://ogahgstcjtpselzginmr.supabase.co/auth/v1/callback`.
   - **Email:** desative, porque o login é só Microsoft.

Até o passo 5 ser feito, a tela de login abre, mas o botão Microsoft não
funciona.

## Ao alterar o site

- **Novas versões:** ao mudar `script.js`, `ml-data.js`, `supabase-client.js` ou
  `style.css`, aumente o `?v=` correspondente em `index.html` e `login.html`.
  Os navegadores guardam esses arquivos por até 1 hora; os HTMLs nunca ficam
  guardados.
- **Novos endereços externos:** para usar um domínio novo (imagem, fonte ou
  script), inclua-o na `Content-Security-Policy` do `vercel.json`. Sem isso, o
  navegador bloqueia o conteúdo. Hoje estão liberados:
  - **Scripts:** jsdelivr
  - **Estilos e fontes:** Google Fonts e cdnjs (Font Awesome)
  - **Imagens:** ui-avatars, unsplash, reservadosramos.com.br e o Storage do Supabase
  - **Dados e tempo real:** o Supabase
- **Novos arquivos do site:** acrescente-os também ao `.vercelignore`, ou eles
  não serão publicados.

## Banco de dados

As migrações em `supabase/migrations/` já estão aplicadas no projeto. Elas foram
aplicadas pela integração do Supabase, então os números de versão no servidor
não batem com os nomes dos arquivos. Antes de usar a CLI do Supabase
(`supabase db push`), alinhe o histórico com `supabase migration repair`.

Para testar as funções do banco localmente:

```powershell
npm i @electric-sql/pglite@0.3
node supabase/tests/rpc-smoke.mjs supabase/migrations
```
