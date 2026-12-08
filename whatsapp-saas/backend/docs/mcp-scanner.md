# MCP `crm_vesto_scanner` (somente leitura, multi-conta)

Auditoria de atendimento das contas de clientes que autorizaram o scanner (`scannerEnabled`).

## URL do conector (Claude)

- **MCP server URL:** `https://<BACKEND_PUBLIC_URL>/mcp-scanner`
- Exemplo produção: `https://api.vestogroup.com.br/mcp-scanner` (ajuste ao domínio real do backend)

### Passo a passo de login

1. Claude → Configurações → Conectores → conector personalizado
2. Cole a URL `/mcp-scanner`
3. Ao autorizar, o Claude abre o login Vesto em `/mcp-scanner/oauth/login`
4. Entre com um e-mail de `SCANNER_ALLOWED_EMAILS` (padrão: `vestocooficial@gmail.com`)
5. Confirme o consentimento (somente leitura)

## Variáveis Railway (backend)

| Variável | Obrigatória | Descrição |
|----------|-------------|-----------|
| `SCANNER_ENABLED` | não (default true) | `false` desliga o endpoint inteiro |
| `SCANNER_ALLOWED_EMAILS` | não | CSV; default `vestocooficial@gmail.com` |
| `DATABASE_URL_READONLY` | **sim** | Connection string do role Postgres só SELECT. Sem ela o scanner responde 503 |
| `SCANNER_AUDIO_DAILY_LIMIT` | não | Default `100` |
| `MCP_SCANNER_TOKEN` / `MCP_SCANNER_USER_ID` | não | Token estático opcional para testes (`MCP_SCANNER_ALLOW_STATIC_TOKEN=true`) |

## SQL — usuário readonly

No Postgres (como superuser / owner):

```sql
-- Ajuste senha e database name
CREATE ROLE vesto_scanner_ro WITH LOGIN PASSWORD 'SUBSTITUA_SENHA_FORTE';
GRANT CONNECT ON DATABASE railway TO vesto_scanner_ro;
GRANT USAGE ON SCHEMA public TO vesto_scanner_ro;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO vesto_scanner_ro;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO vesto_scanner_ro;

-- Connection string (exemplo):
-- postgresql://vesto_scanner_ro:SENHA@HOST:5432/railway?sslmode=require
```

Defina `DATABASE_URL_READONLY` no serviço **backend** com essa URL.

## Opt-in por conta

- Campos: `User.scannerEnabled` (default false), `User.scannerEnabledAt`
- Toggle no painel **Admin → Usuários → coluna Scanner (ON/OFF)**
- Só e-mails da allowlist conseguem alterar o toggle

## Autoria de mensagens

A partir do deploy: `CrmMessage.sentBySource` / `sentByUserId` / `flowId` gravados em:

- CRM UI → `humano`
- Fluxo/delivery → `fluxo` / `agente_ia`
- MCP/API → `api`
- Webhook fromMe sem autoria prévia → `celular`

Histórico antigo: inferência via `source` + match de texto de fluxo (`inferido=true`).

## Testes

```bash
cd whatsapp-saas/backend
node scripts/_test-mcp-scanner.js
SCANNER_LIVE=1 node scripts/_test-mcp-scanner.js
```
