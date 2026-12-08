const { z } = require("zod")
const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js")
const {
  listarContas,
  resumoConta,
  buscarContatos,
  verConversa,
  transcreverAudio,
  metricasAtendimento,
  amostraConversas,
  vendasEOrcamentos,
  saudeEventosMetaScanner,
} = require("./tools")
const { clampOutput } = require("./mask")
const { MAX_OUTPUT_CHARS } = require("./config")

const SERVER_DESCRIPTION =
  "Somente leitura. Auditoria de atendimento de qualquer conta do CRM Vesto (acesso admin; contas da blocklist ficam fora). Não executa nenhuma ação nas contas."

const AUTOR_DOC =
  "Autores: lead; humano (+ membro); atalho (pessoa usando atalho /); celular (aparelho fora do CRM); fluxo (+ nome); agente_ia (SDR/IA); api (MCP/integração). Histórico sem sentBySource vem com inferido=true e base_inferencia. Telefones no texto saem mascarados (mascarar_texto=false desliga)."

/**
 * Alguns clientes MCP mandam boolean/número como string ("true", "24") quando o schema
 * em cache está desatualizado. Aceita os dois formatos.
 */
const toBool = (v) => (v === "true" ? true : v === "false" ? false : v)
const toNum = (v) => (typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v)) ? Number(v) : v)
const optBool = () => z.preprocess(toBool, z.boolean()).optional()
const optNum = (inner) => z.preprocess(toNum, inner).optional()

function textResult(payload) {
  const { text } = clampOutput(payload, MAX_OUTPUT_CHARS)
  return {
    content: [{ type: "text", text }],
  }
}

function createScannerMcpServer(actor) {
  const server = new McpServer({
    name: "crm_vesto_scanner",
    version: "1.0.0",
  })
  // descrição do conector (para docs/Claude) — SERVER_DESCRIPTION
  void SERVER_DESCRIPTION

  const contaSchema = z
    .string()
    .describe("Conta: id (preferível), nome, slug, apelido (ex.: \"VESTO OFICIAL\") ou telefone conectado (completo ou 4 últimos dígitos). Se ambíguo, a tool devolve as opções.")

  server.registerTool(
    "listar_contas",
    {
      title: "Listar contas",
      description:
        "Somente leitura. Lista todas as contas do CRM legíveis pelo admin (id, nome, empresa, papel, telefone mascarado, WhatsApp, total 1:1, leads 30d, última msg recebida) e agrupa empresas com várias contas. Contas bloqueadas só aparecem como contagem.",
      inputSchema: {
        busca: z.string().optional().describe("Filtra por nome da conta, nome da empresa ou id"),
        so_ativas: optBool().describe("Só WhatsApp conectado e com mensagem recebida nos últimos 30 dias"),
        ordenar_por: z.enum(["ultima_mensagem", "leads_30d", "nome"]).optional().describe("Padrão ultima_mensagem"),
      },
    },
    async (args) => textResult(await listarContas(actor, args || {})),
  )

  server.registerTool(
    "resumo_conta",
    {
      title: "Resumo da conta",
      description:
        "Somente leitura. Funil (etapas, tags, total e status das conversas, leads parados) + estrutura: etapas, tags, fluxos, atalhos (preview 150), Meta conectada, agentes IA e SDR. Ex.: conta=\"VESTO OFICIAL\", parado_ha_horas=24.",
      inputSchema: {
        conta: contaSchema,
        parado_ha_horas: optNum(z.number().positive()).describe("Padrão 24"),
      },
    },
    async (args) => textResult(await resumoConta(actor, args || {})),
  )

  server.registerTool(
    "buscar_contatos",
    {
      title: "Buscar contatos",
      description:
        "Somente leitura. Lista conversas 1:1 com filtros (etapa, tag, membro, ultima_mensagem_de, respondeu, parado_ha_horas, desde/ate da 1ª msg do lead, com_venda, com_orcamento, origem, busca, limite, cursor). Telefones mascarados; use conversation_id.",
      inputSchema: {
        conta: contaSchema,
        etapa: z.string().optional(),
        tag: z.string().optional(),
        membro: z.string().optional(),
        ultima_mensagem_de: z.enum(["eu", "lead"]).optional(),
        respondeu: optBool(),
        parado_ha_horas: optNum(z.number().positive()).describe("Conversas em que NÓS falamos por último e o lead não respondeu há X horas"),
        desde: z.string().optional().describe("YYYY-MM-DD — 1ª msg do lead"),
        ate: z.string().optional(),
        com_venda: optBool(),
        com_orcamento: optBool(),
        origem: z.string().optional().describe("anuncio_ctwa | organico"),
        busca: z.string().optional(),
        limite: optNum(z.number().int().positive().max(100)),
        cursor: z.string().optional(),
      },
    },
    async (args) => textResult(await buscarContatos(actor, args || {})),
  )

  server.registerTool(
    "ver_conversa",
    {
      title: "Ver conversa",
      description: `Somente leitura. Timeline de mensagens + eventos CRM (etapa/tag/orçamento/venda). conversation_id ou telefone; limite padrão 50 (máx 100); ordem=inicio para as primeiras. ${AUTOR_DOC}`,
      inputSchema: {
        conta: contaSchema,
        conversation_id: z.string().optional(),
        telefone: z.string().optional(),
        limite: optNum(z.number().int().positive().max(100)),
        ordem: z.enum(["recentes", "inicio"]).optional(),
        desde: z.string().optional(),
        mascarar_texto: optBool().describe("Padrão true: mascara telefones dentro do texto das mensagens"),
      },
    },
    async (args) => textResult(await verConversa(actor, args || {})),
  )

  server.registerTool(
    "transcrever_audio",
    {
      title: "Transcrever áudio",
      description:
        "Somente leitura. Transcreve UM áudio (message_id da ver_conversa) via OpenAI com cache. Limite SCANNER_AUDIO_DAILY_LIMIT (padrão 100/dia), separado do MCP Vesto.",
      inputSchema: {
        conta: contaSchema,
        message_id: z.string().describe("CrmMessage.id retornado em ver_conversa para áudio"),
      },
    },
    async (args) => textResult(await transcreverAudio(actor, args || {})),
  )

  server.registerTool(
    "metricas_atendimento",
    {
      title: "Métricas de atendimento",
      description:
        "Somente leitura. Calcula no servidor: leads novos do período, tempo de 1ª resposta (humana vs qualquer autor), horário comercial, situação agora (leads do período e conta inteira), follow-up, conversão, por atendente, mapa horário, volume. detalhar=true devolve a 1ª resposta de cada conversa para auditoria. Definições no retorno. Ex.: desde=\"2026-02-01\", ate=\"2026-02-28\".",
      inputSchema: {
        conta: contaSchema,
        desde: z.string(),
        ate: z.string(),
        horario_comercial: z
          .string()
          .optional()
          .describe('JSON opcional: mapa dia(0=dom)→janelas [[inicio,fim]]. Ex: "{\"1\":[[8,18]]}". Padrão seg–sex 8–18, sáb 8–12'),
        detalhar: optBool().describe("Inclui detalhe_por_conversa (1ª resposta e 1ª resposta humana de cada lead novo)"),
      },
    },
    async (args) => textResult(await metricasAtendimento(actor, args || {})),
  )

  server.registerTool(
    "amostra_conversas",
    {
      title: "Amostra estratificada",
      description:
        "Somente leitura. Devolve conversation_ids estratificados (convertidas, orçamento sem venda, pararam no meio, nunca/lentas, recentes) sem conteúdo. tamanho padrão 20 máx 40.",
      inputSchema: {
        conta: contaSchema,
        desde: z.string(),
        ate: z.string(),
        tamanho: optNum(z.number().int().positive().max(40)),
      },
    },
    async (args) => textResult(await amostraConversas(actor, args || {})),
  )

  server.registerTool(
    "vendas_e_orcamentos",
    {
      title: "Vendas e orçamentos",
      description:
        "Somente leitura. Lista orçamentos/vendas do período com conversation_id, contato mascarado, valor, data, vendedor, etapa. Totais no final.",
      inputSchema: {
        conta: contaSchema,
        desde: z.string(),
        ate: z.string(),
      },
    },
    async (args) => textResult(await vendasEOrcamentos(actor, args || {})),
  )

  server.registerTool(
    "saude_eventos_meta",
    {
      title: "Saúde eventos Meta CAPI",
      description:
        "Somente leitura. Contagem de deliveries CAPI (ConversationStarted, LeadQualified, Quote, Purchase etc.) e erros no período da conta.",
      inputSchema: {
        conta: contaSchema,
        desde: z.string().optional(),
        ate: z.string().optional(),
      },
    },
    async (args) => textResult(await saudeEventosMetaScanner(actor, args || {})),
  )

  return server
}

module.exports = {
  createScannerMcpServer,
  SERVER_DESCRIPTION,
  SCANNER_TOOL_NAMES: [
    "listar_contas",
    "resumo_conta",
    "buscar_contatos",
    "ver_conversa",
    "transcrever_audio",
    "metricas_atendimento",
    "amostra_conversas",
    "vendas_e_orcamentos",
    "saude_eventos_meta",
  ],
}
