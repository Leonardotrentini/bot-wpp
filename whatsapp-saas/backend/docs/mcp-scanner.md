# MCP `crm_vesto_scanner` (auditoria multi-conta + marcações retroativas)

Auditoria de atendimento de qualquer conta do CRM. Leitura por padrão; as ferramentas "ESCRITA —" fazem marcações retroativas nativas (ver [Escrita](#escrita--marcações-retroativas)). Acesso de admin: só e-mails de `SCANNER_ALLOWED_EMAILS` entram, e eles leem todas as contas exceto as da blocklist.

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
| `SCANNER_WRITE_ENABLED` | não (default **false**) | `true` libera as ferramentas de ESCRITA. Desligado = toda escrita (inclusive dry_run) recusa |
| `SCANNER_WRITE_CONTAS` | não | CSV de ids de conta (User.id) liberadas para escrita, ou `*` / `todas` = todas as contas legíveis. Blocklist fica sempre fora. Fora da lista = recusa |
| `SCANNER_CONTA_CONFIG` | não | JSON por conta: `{"<contaId>": {"qualificado_min_respostas_lead": 3, "textos_anuncio": ["Oi! Vi o anúncio..."]}}` |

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
- Parâmetro `conta`: id (preferível), apelido, nome exato, slug, telefone conectado ou 4 últimos dígitos, e-mail cadastrado completo ou nome da empresa (igual, depois "contém", sem acento). Empresa com várias contas → `Conta ambígua`. Mais de um candidato → `Conta ambígua` com as opções (telefone mascarado, sem e-mail).
- Cada conta é um login (dono ou vendedor). Leads ficam na conta de quem atende; `listar_contas` agrupa as empresas com várias contas.

## LGPD

- Telefones sempre mascarados, inclusive quando o contato não tem nome (vira `Sem nome`).
- `ver_conversa` mascara telefones dentro do texto das mensagens e transcrições (`mascarar_texto=false` desliga).
- Todas as chamadas gravam `ScannerAccessLog` (quem, conta, ferramenta, parâmetros sem conteúdo, quando).

## `ver_midia` (leitura)

`ver_midia(conta, message_id)` devolve a imagem como conteúdo de imagem MCP (o Claude vê).
PDF → 1ª página renderizada (pdfjs-dist + @napi-rs/canvas, licenças livres) + texto extraído de todas as páginas. Retorna também
quem enviou (lead/atendente), horário e legenda.

A mídia recebida **não fica salva** no CRM: é baixada sob demanda via Evolution (mesmo caminho da
inbox). Precisa do WhatsApp da conta conectado; mídia muito antiga pode ter expirado no WhatsApp.

## `candidatos_marcacao` (leitura)

`candidatos_marcacao(conta, desde, ate, tipo?, limite?)` — contatos com sinais, por prioridade:

- **venda**: lead mandou imagem/PDF; "pix", "paguei", "comprovante", "transferi", "pago", "segue"; R$ na fala do lead.
- **orcamento**: atendente mandou valor em R$ (mais peso com total/pedido/orçamento/valor/fica).
- **qualificado**: lead respondeu ≥ N vezes depois da 1ª resposta do atendente (N = `qualificado_min_respostas_lead`, default 2) e ainda não tem a tag.

Cada contato traz: o que já está marcado (tag, orçamento, vendas, marcações do scanner),
evidências (message_id + horário + trecho), origem do lead e o motivo. Os sinais usam só as
mensagens dentro de desde/ate.

## Origem do lead

Campo `origem` em `candidatos_marcacao`, `ver_conversa` (em `contato`) e `buscar_contatos`:

- `trafego` — contato tem ctwa_clid/anúncio capturado (ou referral no raw da 1ª msg); traz `anuncio_id`.
- `provavel_trafego` — sem referral, mas a 1ª mensagem do lead bate com texto padrão de anúncio
  (lista padrão + `textos_anuncio` da conta).
- `organico` — tem mensagem do lead e nenhum sinal de anúncio.
- `desconhecido` — sem mensagem do lead.

Também vem `primeira_mensagem_texto` (texto da 1ª mensagem do lead, telefones mascarados). Filtro `buscar_contatos(origem=...)` aceita esses
valores (e o antigo `anuncio_ctwa` = `trafego`). Nenhuma tag de origem é criada.

`ver_conversa` agora devolve `message_id` em todas as mensagens (para usar como evidência / ver_midia).

## Escrita — marcações retroativas

Ferramentas: `marcar_qualificado`, `registrar_orcamento`, `registrar_venda`, `desfazer_marcacao`
(escrita) e `listar_marcacoes` (leitura).

Regras:

- **Trava**: `SCANNER_WRITE_ENABLED=true` **e** conta em `SCANNER_WRITE_CONTAS` (ou `SCANNER_WRITE_CONTAS=*` para todas); conta da blocklist nunca escreve. Senão erro claro e nada é feito.
- **dry_run = true por padrão**: devolve o plano (objetos, valores, datas, se enviaria à Meta) sem tocar no CRM.
- **Marcações nativas**: usam os serviços do CRM (tag QUALIFICADO, `saveContactQuote`,
  `confirmContactPurchase`). O cliente vê como se tivesse sido feito no CRM (vendedor = a própria conta).
- **Nunca** dispara fluxo nem envia mensagem: sem fluxos `tag_added`, sem ENVIAR PRO RAUL, sem SDR auto-off,
  sem espelhar a etiqueta QUALIFICADO no WhatsApp. A venda move a etapa como o nativo (fechado/ganho/vendido),
  sem disparar fluxo de etapa.
- **Datas**: tudo é gravado com `event_time` (padrão: horário da mensagem de evidência), inclusive a
  atividade de mudança de etapa da venda.
- **Funil da Visão geral**: os campos `qualifiedEventSentAt`/`quoteEventSentAt` recebem o `event_time`
  mesmo sem envio à Meta (é o que o funil conta). Consequência: o painel do contato mostra o selo de
  "enviado" e o caminho nativo não envia aquele evento depois para esse contato.
- **Orçamento**: o CRM guarda 1 orçamento por contato — registrar um novo substitui o atual; desfazer restaura o anterior.
- **Meta** (`enviar_meta`, default false): envia 1 evento por requisição com `event_time` real e o
  `event_id` nativo (determinístico): `vesto-lead-qualified-{contato}`, `vesto-quote-{contato}`,
  `vesto-purchase-{contato}-{vendaId}`. ctwa_clid entra automaticamente quando existe.
  `event_time` > 7 dias → **não envia** (grava só no CRM) e avisa. LeadQualified/Quote são 1 por contato
  (se já foram enviados, não reenvia).
- **Idempotência**: 1 marcação ativa por (conta, tipo, evidencia_message_id). `marcar_qualificado`
  também retorna `ja_marcado` se o contato já tem a tag. `registrar_venda` avisa (sem bloquear) se há
  venda do mesmo valor para o contato em ±3 dias.
- **Venda sem orçamento** (`criar_orcamento_se_faltar=true`): cria antes um orçamento do mesmo valor 1 minuto antes.
- **Desfazer**: remove o que a marcação criou (tag, orçamento/venda, tags Orçamento/Comprou criadas por ela,
  etapa se o lead não foi movido depois, campos do funil) e marca `desfeito_em`. Evento já enviado à Meta
  não pode ser desfeito lá — o retorno avisa.
- **Auditoria**: toda chamada (inclusive dry_run) vai para `ScannerAccessLog`; cada marcação (inclusive dry_run)
  fica em `scanner_marcacoes` (não aparece para o cliente).

### Roteiro de teste manual (conta liberada)

1. Railway: `SCANNER_WRITE_ENABLED=true`, `SCANNER_WRITE_CONTAS=<id da conta de teste>`.
2. `candidatos_marcacao(conta, desde, ate)` → escolha 1 contato de cada tipo; `ver_midia` no comprovante.
3. Dry-run de cada uma (sem `dry_run` = já é dry-run): `marcar_qualificado`, `registrar_orcamento`, `registrar_venda`.
   Confira datas, valores e "enviaria à Meta".
4. Aplique 1 de cada com `dry_run=false` e `enviar_meta=false`.
5. No CRM: tag QUALIFICADO, orçamento e venda no histórico do lead **na data do event_time**; venda na
   tela de Vendas; lead na etapa de venda; Visão geral do período conta qualificado/orçamento/venda;
   nenhuma mensagem nova na conversa e nenhum fluxo rodou.
6. `listar_marcacoes(conta)` → pegue os ids; `desfazer_marcacao(id)` (dry-run) e depois `dry_run=false`.
7. Confira no CRM que tudo voltou ao estado anterior; `listar_marcacoes` mostra `desfeita`.
8. Fora da lista: tente qualquer escrita em outra conta → deve recusar.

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
node scripts/_test-mcp-scanner-offline.js   # sem banco
node scripts/_test-mcp-scanner.js
node scripts/_test-scanner-marcacoes.js   # escrita, 100% em memória (sem banco/Meta/WhatsApp)
SCANNER_LIVE=1 node scripts/_test-mcp-scanner.js
```
