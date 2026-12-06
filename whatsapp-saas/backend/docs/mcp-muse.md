# MCP do CRM para o Muse (perfil SDR)

O mesmo endpoint MCP que o Claude usa atende o Muse. O token decide o perfil:

| Quem | AutenticaÃ§Ã£o | Ferramentas |
|------|--------------|-------------|
| Claude (conector) | OAuth 2.1 ou `MCP_TOKEN` estÃ¡tico | todas (68), sem mudanÃ§a |
| Muse | `Authorization: Bearer <token do Muse>` | 7 ferramentas de SDR |

- URL: `https://backend-production-7a466.up.railway.app/mcp`
- Transporte: Streamable HTTP, `POST /mcp`, protocolo `2025-11-25`, modo stateless (sem `Mcp-Session-Id`; o servidor aceita e ignora esse header se o cliente mandar). `GET`/`DELETE` respondem 405.
- Erros de ferramenta voltam como resultado com `isError: true`. O servidor nunca repete escritas sozinho; `adicionar_nota_lead` e `criar_tarefa_followup` nÃ£o duplicam se o cliente reenviar a mesma chamada.

## VariÃ¡veis de ambiente (serviÃ§o `backend` no Railway)

| VariÃ¡vel | Valor |
|----------|-------|
| `MCP_MUSE_TOKEN_SHA256` | SHA-256 (hex) do token. Aceita mais de um, separados por vÃ­rgula, para rotaÃ§Ã£o |
| `MCP_MUSE_CLIENT_IDS` | userIds das contas do CRM que o Muse pode acessar (vÃ­rgula) |
| `MCP_MUSE_DISABLED` | `true` bloqueia o Muse na hora (sem apagar o hash) |
| `MCP_MUSE_RATE_PER_MIN` | opcional, padrÃ£o 120 requisiÃ§Ãµes/min |

O token em si nunca fica no servidor nem no repositÃ³rio.

## Gerar, rotacionar e revogar o token

```bash
cd whatsapp-saas/backend
node scripts/mcp-muse-token.js            # grava o token em ~/.vesto-mcp/muse-token.txt e imprime sÃ³ o hash
railway variables -s backend --set "MCP_MUSE_TOKEN_SHA256=<hash impresso>"
```

- RotaÃ§Ã£o sem downtime: `MCP_MUSE_TOKEN_SHA256=<hash_novo>,<hash_antigo>`, troque no Muse e depois remova o antigo.
- Revogar: apague `MCP_MUSE_TOKEN_SHA256` (ou defina `MCP_MUSE_DISABLED=true`). A troca de variÃ¡vel redeploya o backend em ~1â€“2 min.

## Exemplo de chamada

```bash
TOKEN=$(cat ~/.vesto-mcp/muse-token.txt)
curl -s https://backend-production-7a466.up.railway.app/mcp \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "MCP-Protocol-Version: 2025-11-25" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"listar_leads","arguments":{"etapa":"Qualificando","limite":5}}}'
```

Smoke test completo (initialize, notifications/initialized, tools/list e uma ferramenta de leitura):

```bash
node scripts/mcp-muse-smoke.js                                   # produÃ§Ã£o, listar_leads
node scripts/mcp-muse-smoke.js http://localhost:4000/mcp buscar_lead '{"telefone":"5511999999999"}'
```

## Rodar localmente

```bash
cd whatsapp-saas/backend
npm install && npm run prisma:generate
# .env com DATABASE_URL, JWT_SECRET, BACKEND_PUBLIC_URL=http://localhost:4000,
# MCP_MUSE_TOKEN_SHA256=<hash> e MCP_MUSE_CLIENT_IDS=<userId>
npm start
node scripts/mcp-muse-smoke.js http://localhost:4000/mcp
```

## Auditoria

Cada chamada do Muse gera uma linha JSON no log do backend (`scope: "mcp"`, `agent: "muse"`) com fingerprint do token (8 primeiros caracteres do hash), ferramenta, se Ã© escrita, `cliente_id`, `conversation_id`, telefone mascarado, IDs criados, resultado e duraÃ§Ã£o. O token nunca Ã© logado. Para filtrar: `railway logs -s backend | grep '"agent":"muse"'`.
