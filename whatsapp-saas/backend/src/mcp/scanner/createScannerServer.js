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
  marcarQualificado,
  registrarOrcamentoScanner,
  registrarVendaScanner,
  desfazerMarcacao,
  listarMarcacoes,
  verMidia,
  candidatosMarcacao,
  listarQuadrosScanner,
  criarQuadroScanner,
  criarEtapaScanner,
} = require("./tools")
const { clampOutput } = require("./mask")
const { MAX_OUTPUT_CHARS } = require("./config")

const SERVER_DESCRIPTION =
  "Auditoria de atendimento das contas do CRM Vesto. Leitura por padrão; ferramentas marcadas \"ESCRITA —\" fazem marcações retroativas (qualificado/orçamento/venda) só com SCANNER_WRITE_ENABLED e conta em SCANNER_WRITE_CONTAS, dry_run por padrão, sem fluxos nem mensagens. Agentes IA v2: configurar só em RASCUNHO (criar, editar, diff, testar); publicar e ligar é no painel."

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
    .describe("Conta: id (preferível), nome, slug, apelido (ex.: \"VESTO OFICIAL\"), telefone conectado (completo ou 4 últimos dígitos), e-mail cadastrado completo ou nome da empresa. Empresa com várias contas (dono + vendedores) ou qualquer busca ambígua devolve as opções (id, nome, papel, empresa) para você escolher.")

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

  // ---------------------------------------------------------------- leitura: mídia / candidatos

  server.registerTool(
    "ver_midia",
    {
      title: "Ver mídia (imagem/PDF)",
      description:
        "Somente leitura. Mostra a imagem ou o PDF (1ª página como imagem + texto extraído) de UMA mensagem — use o message_id da ver_conversa/candidatos_marcacao. Retorna também quem enviou (lead/atendente), horário e legenda. Baixa sob demanda do WhatsApp (precisa da conta conectada).",
      inputSchema: {
        conta: contaSchema,
        message_id: z.string().describe("CrmMessage.id da mensagem com imagem/documento"),
      },
    },
    async (args) => {
      const res = await verMidia(actor, args || {})
      if (!res || res.ok === false || !res.meta) return textResult(res)
      const content = []
      if (res.image) content.push({ type: "image", data: res.image.data, mimeType: res.image.mimeType })
      content.push({ type: "text", text: clampOutput(res.meta, MAX_OUTPUT_CHARS).text })
      return { content }
    },
  )

  server.registerTool(
    "candidatos_marcacao",
    {
      title: "Candidatos a marcação",
      description:
        "Somente leitura. Lista contatos do período com sinais de venda (lead mandou imagem/PDF, pix/paguei/comprovante/transferi/pago/segue, R$), orçamento (atendente mandou valor) ou qualificado (lead respondeu ≥ N vezes após a 1ª resposta do atendente; N por conta, default 2; só quem ainda não tem a tag). Para cada um: o que já está marcado, evidências (message_id + horário), origem do lead e motivo. Ordenado por prioridade.",
      inputSchema: {
        conta: contaSchema,
        desde: z.string().describe("YYYY-MM-DD"),
        ate: z.string().describe("YYYY-MM-DD"),
        tipo: z.enum(["venda", "orcamento", "qualificado"]).optional(),
        limite: optNum(z.number().int().positive().max(100)).describe("Padrão 30"),
      },
    },
    async (args) => textResult(await candidatosMarcacao(actor, args || {})),
  )

  server.registerTool(
    "listar_marcacoes",
    {
      title: "Listar marcações do Scanner",
      description:
        "Somente leitura. Histórico das marcações feitas pelo Scanner (qualificado/orçamento/venda) com status (ativa/desfeita/dry_run), event_time, evidência, objetos criados e resposta da Meta. desde/ate filtram pelo event_time.",
      inputSchema: {
        conta: contaSchema,
        desde: z.string().optional(),
        ate: z.string().optional(),
        tipo: z.enum(["qualificado", "orcamento", "venda"]).optional(),
        incluir_dry_run: optBool().describe("Padrão false"),
      },
    },
    async (args) => textResult(await listarMarcacoes(actor, args || {})),
  )

  // ---------------------------------------------------------------- ESCRITA

  const writeCommon = {
    conta: contaSchema,
    contato: z.string().describe("Id do contato (contato_id), conversation_id ou telefone"),
    evidencia_message_id: z
      .string()
      .describe("message_id da mensagem que prova o fato (ex.: comprovante). Chave de idempotência."),
    event_time: z
      .string()
      .optional()
      .describe("Data/hora real do fato (ISO; sem fuso = horário de Brasília). Padrão: horário da mensagem de evidência."),
    enviar_meta: optBool()
      .describe("Padrão false. true = envia à API de Conversões com event_time real (não envia se > 7 dias)."),
    dry_run: optBool().describe("Padrão true: só mostra o que seria feito, não grava nada no CRM."),
  }

  server.registerTool(
    "marcar_qualificado",
    {
      title: "ESCRITA — marcar qualificado",
      description:
        "ESCRITA — Aplica a tag nativa QUALIFICADO no contato com a data real (event_time). Se já tem a tag: ja_marcado. Não dispara fluxos nem mensagens. dry_run=true por padrão; enviar_meta=false por padrão (true = LeadQualified na CAPI). Só em contas de SCANNER_WRITE_CONTAS.",
      inputSchema: writeCommon,
    },
    async (args) => textResult(await marcarQualificado(actor, args || {})),
  )

  server.registerTool(
    "registrar_orcamento",
    {
      title: "ESCRITA — registrar orçamento",
      description:
        "ESCRITA — Registra orçamento nativo (valor + tag Orçamento) com a data real. O CRM guarda 1 orçamento por contato: substitui o atual (desfazer restaura). Idempotente por evidencia_message_id. Sem fluxos/mensagens. dry_run=true e enviar_meta=false por padrão.",
      inputSchema: {
        ...writeCommon,
        valor: z.union([z.number(), z.string()]).describe("Valor em R$ (ex.: 189.90)"),
      },
    },
    async (args) => textResult(await registrarOrcamentoScanner(actor, args || {})),
  )

  server.registerTool(
    "registrar_venda",
    {
      title: "ESCRITA — registrar venda",
      description:
        "ESCRITA — Registra venda nativa (atividade de compra + tag Comprou + move para a etapa de venda, sem disparar fluxo) com a data real. Idempotente por evidencia_message_id; avisa se já há venda do mesmo valor em 3 dias. Sem orçamento e criar_orcamento_se_faltar=true: cria orçamento 1 min antes. dry_run=true e enviar_meta=false por padrão.",
      inputSchema: {
        ...writeCommon,
        valor: z.union([z.number(), z.string()]).describe("Valor em R$ (ex.: 189.90)"),
        criar_orcamento_se_faltar: optBool().describe("Padrão true"),
        tipo_cliente: z.enum(["new", "returning"]).optional().describe("Padrão new (cliente novo)"),
      },
    },
    async (args) => textResult(await registrarVendaScanner(actor, args || {})),
  )

  server.registerTool(
    "desfazer_marcacao",
    {
      title: "ESCRITA — desfazer marcação",
      description:
        "ESCRITA — Reverte o que uma marcação do Scanner criou (tag, orçamento, venda, etapa, campos do funil) e marca desfeito_em. Se o evento já foi à Meta, avisa que lá não dá para desfazer. dry_run=true por padrão.",
      inputSchema: {
        marcacao_id: z.string().describe("Id de listar_marcacoes"),
        dry_run: optBool().describe("Padrão true"),
      },
    },
    async (args) => textResult(await desfazerMarcacao(actor, args || {})),
  )

  // ---------------------------------------------------------------- Quadros (vários Kanbans)

  server.registerTool(
    "listar_quadros",
    {
      title: "Listar quadros",
      description:
        "Só leitura. Quadros (Kanbans) da conta, com as etapas de cada um, quantos contatos tem, qual é o padrão e qual recebe leads novos. Conta sem quadros extras devolve só o \"Principal\".",
      inputSchema: { conta: contaSchema },
    },
    async (args) => textResult(await listarQuadrosScanner(actor, args || {})),
  )

  server.registerTool(
    "criar_quadro",
    {
      title: "ESCRITA — criar quadro",
      description:
        "ESCRITA — Cria um quadro (Kanban) novo e vazio na conta. Não move contatos e não muda o quadro de entrada de leads. Exige a flag de quadros ligada na conta, SCANNER_WRITE_ENABLED e a conta em SCANNER_WRITE_CONTAS. dry_run=true por padrão. Não existe ferramenta de apagar quadro.",
      inputSchema: {
        conta: contaSchema,
        nome: z.string().min(1).max(60).describe("Nome do quadro (ex.: Agente IA)"),
        dry_run: optBool().describe("Padrão true: só mostra o que seria feito."),
      },
    },
    async (args) => textResult(await criarQuadroScanner(actor, args || {})),
  )

  server.registerTool(
    "criar_etapa",
    {
      title: "ESCRITA — criar etapa",
      description:
        "ESCRITA — Cria uma etapa (coluna) num quadro da conta. O nome pode repetir o de outro quadro (ex.: \"Novo\"), não dentro do mesmo. ordem = posição 1-based no quadro (padrão: última). Mesmas travas de criar_quadro. dry_run=true por padrão.",
      inputSchema: {
        conta: contaSchema,
        quadro: z.string().min(1).describe("Quadro (nome ou id, de listar_quadros)"),
        nome: z.string().min(1).max(40).describe("Nome da etapa"),
        ordem: optNum(z.number().int().min(1).max(100)).describe("Posição no quadro, começando em 1 (padrão: última)"),
        cor: z.string().optional().describe("Cor #RRGGBB (padrão cinza)"),
        dry_run: optBool().describe("Padrão true: só mostra o que seria feito."),
      },
    },
    async (args) => textResult(await criarEtapaScanner(actor, args || {})),
  )

  // Agentes IA v2 (só rascunho): a empresa vem de `conta`; escrita só com SCANNER_WRITE_*.
  require("../agentsTools").registerAgentToolsScanner(server, actor, {
    textResult,
    contaSchema,
    logAccess: require("./accessLog").logScannerAccess,
  })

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
    "ver_midia",
    "candidatos_marcacao",
    "listar_marcacoes",
    "marcar_qualificado",
    "registrar_orcamento",
    "registrar_venda",
    "desfazer_marcacao",
    // agentes IA v2 (só rascunho)
    "listar_agentes",
    "ver_agente",
    "criar_agente_rascunho",
    "atualizar_rascunho",
    "diff_rascunho",
    "testar_agente",
    "ver_atividade_agente",
    "listar_templates_agente",
    "listar_modelos_agente",
    "listar_versoes_agente",
    "listar_recursos_crm_agente",
    // quadros
    "listar_quadros",
    "criar_quadro",
    "criar_etapa",
  ],
  SCANNER_WRITE_TOOL_NAMES: ["marcar_qualificado", "registrar_orcamento", "registrar_venda", "desfazer_marcacao", "criar_agente_rascunho", "atualizar_rascunho", "testar_agente", "criar_quadro", "criar_etapa"],
}
