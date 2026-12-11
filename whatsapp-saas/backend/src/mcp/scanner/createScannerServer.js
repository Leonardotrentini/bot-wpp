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
const {
  candidatosMarcacao,
  verMidia,
  marcarQualificado,
  registrarOrcamento,
  registrarVenda,
  desfazerMarcacao,
  listarMarcacoes,
} = require("./marcador")
const { clampOutput } = require("./mask")
const { MAX_OUTPUT_CHARS, isScannerWriteEnabled } = require("./config")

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

  if (isScannerWriteEnabled()) registerMarcadorTools(server, actor, contaSchema)

  return server
}

/**
 * Marcador (escrita retroativa nativa). Só registrado com SCANNER_WRITE_ENABLED=true;
 * escrita só nas contas de SCANNER_WRITE_CONTAS. Nunca dispara fluxo nem envia mensagem.
 */
function registerMarcadorTools(server, actor, contaSchema) {
  const dryRun = optBool().describe("Padrão TRUE: só mostra o que faria. Use false para gravar.")
  const enviarMeta = optBool().describe(
    "Padrão false: grava só no CRM. true: envia o evento à Meta com a hora real (só se tiver até 7 dias).",
  )
  const eventTime = z
    .string()
    .optional()
    .describe("Data/hora real do acontecimento: ISO ou 'YYYY-MM-DD HH:mm' (Brasília). Padrão: horário da evidência.")
  const alvo = {
    conta: contaSchema,
    conversation_id: z.string().optional(),
    telefone: z.string().optional(),
  }

  server.registerTool(
    "candidatos_marcacao",
    {
      title: "Candidatos a marcação",
      description:
        "Leitura (marcador). Lista conversas do período com sinais de que falta marcar no CRM: venda (lead mandou imagem/documento ou falou de pix/comprovante depois da última venda registrada), orçamento (atendente mandou R$ e não há orçamento), qualificado (lead respondeu >= N vezes depois da 1ª resposta nossa e não tem a tag). Traz o que já está marcado, evidências (message_id + horário), origem e 1ª mensagem do lead. São sinais: confirme com ver_conversa/ver_midia antes de marcar.",
      inputSchema: {
        conta: contaSchema,
        desde: z.string().describe("YYYY-MM-DD — mensagens a partir de"),
        ate: z.string().describe("YYYY-MM-DD"),
        tipo: z.enum(["qualificado", "orcamento", "venda"]).optional(),
        min_respostas_lead: optNum(z.number().int().positive()).describe("Critério de qualificado. Padrão da conta (2)."),
        limite: optNum(z.number().int().positive().max(100)).describe("Padrão 30"),
      },
    },
    async (args) => textResult(await candidatosMarcacao(actor, args || {})),
  )

  server.registerTool(
    "ver_midia",
    {
      title: "Ver mídia",
      description:
        "Leitura (marcador). Devolve a IMAGEM de uma mensagem (ex.: comprovante) para análise visual, ou o texto de um PDF. Inclui quem enviou (lead/nós), horário e legenda.",
      inputSchema: {
        conta: contaSchema,
        message_id: z.string().describe("CrmMessage.id (ver_conversa / candidatos_marcacao)"),
      },
    },
    async (args) => {
      const r = await verMidia(actor, args || {})
      if (r?.ok && r.image?.base64) {
        const { text } = clampOutput({ ok: true, info: r.info }, MAX_OUTPUT_CHARS)
        return {
          content: [
            { type: "image", data: r.image.base64, mimeType: r.image.mime },
            { type: "text", text },
          ],
        }
      }
      return textResult(r)
    },
  )

  server.registerTool(
    "marcar_qualificado",
    {
      title: "ESCRITA — marcar qualificado",
      description:
        "ESCRITA — aplica a tag nativa QUALIFICADO no contato, com a data real. Não dispara fluxo. dry_run padrão true. Idempotente (já marcado = nada).",
      inputSchema: {
        ...alvo,
        evidencia_message_id: z.string().optional().describe("Mensagem que mostra o engajamento (dá a data real)"),
        event_time: eventTime,
        enviar_meta: enviarMeta,
        dry_run: dryRun,
      },
    },
    async (args) => textResult(await marcarQualificado(actor, args || {})),
  )

  server.registerTool(
    "registrar_orcamento",
    {
      title: "ESCRITA — registrar orçamento",
      description:
        "ESCRITA — registra orçamento nativo (tag Orçamento) com valor e data real. O CRM guarda 1 orçamento por contato: se já existir, não faz nada. Não dispara fluxo. dry_run padrão true.",
      inputSchema: {
        ...alvo,
        valor: z.union([z.number(), z.string()]).describe("Valor em R$ (ex.: 1250.90)"),
        evidencia_message_id: z.string().optional().describe("Mensagem com o valor/pedido (dá a data real)"),
        event_time: eventTime,
        enviar_meta: enviarMeta,
        dry_run: dryRun,
      },
    },
    async (args) => textResult(await registrarOrcamento(actor, args || {})),
  )

  server.registerTool(
    "registrar_venda",
    {
      title: "ESCRITA — registrar venda",
      description:
        "ESCRITA — registra venda nativa (tag Comprou, move para etapa de compra) com valor e data real do comprovante. Se o contato não tem orçamento, cria antes um orçamento com o mesmo valor (1 min antes). Idempotente por evidência; avisa venda de mesmo valor em ±3 dias. Não dispara fluxo. dry_run padrão true.",
      inputSchema: {
        ...alvo,
        valor: z.union([z.number(), z.string()]).describe("Valor pago em R$ (do comprovante; some sinal + restante)"),
        evidencia_message_id: z.string().describe("Mensagem do comprovante/confirmação de pagamento (obrigatória)"),
        event_time: eventTime,
        tipo_cliente: z.enum(["new", "returning"]).optional().describe("Padrão new"),
        criar_orcamento_se_faltar: optBool().describe("Padrão true"),
        mover_etapa: optBool().describe("Padrão true (mesmo comportamento do botão Compra)"),
        enviar_meta: enviarMeta,
        dry_run: dryRun,
      },
    },
    async (args) => textResult(await registrarVenda(actor, args || {})),
  )

  server.registerTool(
    "desfazer_marcacao",
    {
      title: "ESCRITA — desfazer marcação",
      description:
        "ESCRITA — desfaz uma marcação do scanner (remove tag/orçamento/venda criados por ela, restaura a etapa se o contato não mudou depois). Desfaz junto o orçamento automático de uma venda. Evento já enviado à Meta não é desfeito lá. dry_run padrão true.",
      inputSchema: {
        conta: contaSchema,
        marcacao_id: z.string(),
        dry_run: dryRun,
      },
    },
    async (args) => textResult(await desfazerMarcacao(actor, args || {})),
  )

  server.registerTool(
    "listar_marcacoes",
    {
      title: "Listar marcações",
      description: "Leitura (marcador). Histórico das marcações feitas pelo scanner na conta, com totais ativos.",
      inputSchema: {
        conta: contaSchema,
        desde: z.string().optional(),
        ate: z.string().optional(),
        tipo: z.enum(["qualificado", "orcamento", "venda"]).optional(),
        incluir_desfeitas: optBool(),
      },
    },
    async (args) => textResult(await listarMarcacoes(actor, args || {})),
  )
}

const SCANNER_WRITE_TOOL_NAMES = [
  "candidatos_marcacao",
  "ver_midia",
  "marcar_qualificado",
  "registrar_orcamento",
  "registrar_venda",
  "desfazer_marcacao",
  "listar_marcacoes",
]

module.exports = {
  createScannerMcpServer,
  SERVER_DESCRIPTION,
  SCANNER_WRITE_TOOL_NAMES,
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
