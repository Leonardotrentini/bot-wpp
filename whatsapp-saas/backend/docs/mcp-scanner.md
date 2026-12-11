# MCP `crm_vesto_scanner` (leitura multi-conta + marcador opcional)

Auditoria de atendimento de qualquer conta do CRM. As ferramentas de leitura são sempre somente leitura; o **marcador** (seção abaixo) só existe com `SCANNER_WRITE_ENABLED=true`. Acesso de admin: só e-mails de `SCANNER_ALLOWED_EMAILS` entram, e eles leem todas as contas exceto as da blocklist.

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
| `SCANNER_BLOCKED_ACCOUNT_IDS` | não | CSV de User.id que o scanner NÃO lê. Default: teste, 2× Smoke Test, Administrador. `none` libera tudo |
| `SCANNER_ACCOUNT_ALIASES` | não | `apelido=userId;outro=userId`. Default: `vesto oficial` → conta LEONARDO |
| `SCANNER_OPENAI_API_KEY` | não | Chave para transcrição do scanner (cai para `OPENAI_API_KEY`). Nunca usa a chave do cliente |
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

## Acesso às contas

- Admin (allowlist de e-mail) lê **todas** as contas, sem precisar ligar nada por conta.
- Blocklist: `SCANNER_BLOCKED_ACCOUNT_IDS`. Conta bloqueada responde `scanner bloqueado para esta conta`, sem id nem nome.
- O toggle `User.scannerEnabled` (Admin → Usuários) não controla mais o acesso; fica só como registro.
- Parâmetro `conta`: id (preferível), apelido, nome exato, slug, telefone conectado ou 4 últimos dígitos. Mais de um candidato → `Conta ambígua` com as opções (telefone mascarado, sem e-mail).
- Cada conta é um login (dono ou vendedor). Leads ficam na conta de quem atende; `listar_contas` agrupa as empresas com várias contas.

## LGPD

- Telefones sempre mascarados, inclusive quando o contato não tem nome (vira `Sem nome`).
- `ver_conversa` mascara telefones dentro do texto das mensagens e transcrições (`mascarar_texto=false` desliga).
- Todas as chamadas gravam `ScannerAccessLog` (quem, conta, ferramenta, parâmetros sem conteúdo, quando).

## Autoria de mensagens

A partir do deploy: `CrmMessage.sentBySource` / `sentByUserId` / `flowId` gravados em:

- CRM UI → `humano`
- Fluxo/delivery → `fluxo` / `agente_ia`
- MCP/API → `api`
- Webhook fromMe sem autoria prévia → `celular`

Histórico antigo: inferência via `source` + match de texto de fluxo (`inferido=true`).

## Marcador (escrita retroativa nativa)

Preenche o CRM de clientes que vendem e não marcam: tag nativa **QUALIFICADO**, **orçamento** e **venda**, com a **data real** do acontecimento. Uso manual pelo Claude: ele lê a conversa, analisa o comprovante e marca.

**Desligado por padrão.** Sem `SCANNER_WRITE_ENABLED=true` as ferramentas abaixo nem aparecem no conector.

| Variável | Descrição |
|----------|-----------|
| `SCANNER_WRITE_ENABLED` | `true` registra as ferramentas do marcador |
| `SCANNER_WRITE_CONTAS` | CSV de User.id onde pode escrever. Vazio = nenhuma. `*` = todas as visíveis ao scanner |
| `SCANNER_QUALIFICADO_MIN_RESPOSTAS` | Critério de qualificado (respostas do lead depois da 1ª nossa). `2` global ou `padrao=2;<userId>=3` por conta |

Ferramentas:

| Ferramenta | Tipo | O que faz |
|------------|------|-----------|
| `candidatos_marcacao` | leitura | Conversas do período com sinais de venda/orçamento/qualificado ainda não marcados, com evidências (message_id + horário), o que já está marcado, origem e 1ª mensagem do lead |
| `ver_midia` | leitura | Devolve a imagem (comprovante) para análise visual, ou o texto do PDF |
| `marcar_qualificado` | ESCRITA | Tag nativa QUALIFICADO com a data real |
| `registrar_orcamento` | ESCRITA | Orçamento nativo (1 por contato; se já existe, não faz nada) |
| `registrar_venda` | ESCRITA | Venda nativa (tag Comprou + etapa de compra). Sem orçamento → cria orçamento com o mesmo valor 1 min antes. Evidência obrigatória |
| `desfazer_marcacao` | ESCRITA | Remove o que a marcação criou e restaura a etapa (se o contato não mudou depois). Desfaz junto o orçamento automático |
| `listar_marcacoes` | leitura | Histórico e totais das marcações do scanner na conta |

Regras:

- `dry_run=true` por padrão em toda escrita (mostra o plano, não grava).
- **Nunca dispara fluxo nem envia mensagem**: as libs nativas são chamadas com `io=null`.
- Data real: `event_time` ou, por padrão, o horário da mensagem de evidência. Vai para `createdAt` da atividade/tag, então os relatórios por período ficam certos.
- Meta: `enviar_meta=false` por padrão (só CRM). Com `true`, envia com `event_time` real; evento com mais de 7 dias não é enviado (a Meta rejeita) e fica só no CRM.
- Idempotência por `evidencia_message_id`; aviso de venda com mesmo valor em ±3 dias.
- Venda retroativa mais antiga que a última não sobrescreve o "último pedido" do contato.
- Tudo vai para `ScannerAccessLog`; toda escrita aplicada vira um `ScannerMarcacao` (base do desfazer). As marcações aparecem no CRM como nativas.

Fluxo sugerido no chat: `candidatos_marcacao` → `ver_conversa` / `ver_midia` → escrita em dry_run → aprovação → `dry_run=false` → `listar_marcacoes`.

## Testes

```bash
cd whatsapp-saas/backend
node scripts/_test-mcp-scanner-offline.js            # sem banco
node scripts/_test-mcp-scanner-marcador-offline.js   # marcador, sem banco
node scripts/_test-mcp-scanner.js
SCANNER_LIVE=1 node scripts/_test-mcp-scanner.js
```
