const { z } = require("zod")
const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js")
const {
  buscarContatos,
  verConversa,
  resumoFunil,
  listarEtapasETags,
  listarQuadros,
  listarFluxos,
  exportarContatos,
} = require("./tools")
const {
  enviarMensagem,
  agendarMensagens,
  listarAgendamentos,
  cancelarAgendamento,
  adicionarTag,
  removerTag,
  moverEtapa,
  criarLembrete,
  anotarNoContato,
  importarContatos,
  listarImportacoes,
  desfazerImportacao,
  arquivarContatos,
  desarquivarContatos,
  MAX_SCHEDULE_BATCH,
  MAX_ARCHIVE_BATCH,
} = require("./actions")
const { transcreverAudios } = require("../lib/mcpAudioTranscript")
const { avaliarInstagram, MAX_USERNAMES: MAX_IG_USERNAMES } = require("../lib/mcpInstagramEval")
const { gerarLinkExportacao } = require("../lib/mcpExportLink")
const { relatorioPeriodo, listarLembretes, listarVendas } = require("../lib/mcpVestoReports")
const { getAdminToolHandlers, criarLembreteLigacao, MAX_BATCH: MAX_ADMIN_BATCH } = require("../lib/mcpAdmin")
const { listarAlertas } = require("../lib/leadAlert")
const { saudeEventosMeta } = require("../lib/mcpMetaHealth")
const { getMcpCrmDeps } = require("./deps")

const ADMIN_SUFFIX =
  " Exclusivo VESTO OFICIAL. confirmar=false (padrão) devolve só a PRÉVIA (estado_atual, estado_proposto, diff, impacto) sem alterar nada; confirmar=true aplica e registra em historico_alteracoes (reversível via desfazer_alteracao quando suportado). Nunca envia WhatsApp."

const confirmarSchema = z
  .boolean()
  .optional()
  .describe("false (padrão) = só prévia; true = aplica de fato")

const contatoSchema = {
  conversation_id: z.string().optional().describe("ID da conversa no CRM"),
  telefone: z.string().optional().describe("Telefone do contato"),
}

const loteFiltroSchema = z
  .object({
    tag: z.string().optional().describe("Contatos COM esta tag (nome ou id)"),
    sem_tag: z.string().optional().describe("Contatos SEM esta tag (nome ou id)"),
    etapa: z.string().optional().describe('Etapa atual (nome/id; "sem etapa" = sem etapa)'),
    quadro: z.string().optional().describe("Quadro da etapa do filtro (nome ou id). Sem quadro = quadro padrão."),
    criado_depois_de: z.string().optional().describe("Conversa criada a partir de (YYYY-MM-DD/ISO)"),
    criado_antes_de: z.string().optional().describe("Conversa criada até (YYYY-MM-DD/ISO)"),
    incluir_arquivados: z.boolean().optional(),
  })
  .optional()

const flowShapeDoc =
  "Objeto do fluxo: { nome, gatilho: { type: new_conversation|keyword|no_reply|stage_change|tag_added|contact_reply, keywords?, matchMode?, minutes?, delayUnit?, delayValue?, onlyAfterFlowCreated? (no_reply, padrão true), stageId?, tagId?, tagIds?, firstReplyOnly? }, condicoes?: [{ type: has_tag|not_has_tag|stage_is|status_is|keyword_in_last|has_any_tag|no_reply_minutes, value }], acoes: [{ type: send_message|add_tag|remove_tag|move_stage|assign_ai|set_status|stop_flows, body?, bodyVariants? (máx 2), tagId?, stageId?, value?, delayUnit?, delayValue? }] (máx 10), cooldown_horas?, horario_silencioso?, cancelar_se_humano_responder? }. Tags/etapas aceitam id ou nome. Textos só aceitam {nome} e {primeiro_nome}."

function logToolCall(toolName, args, userId) {
  console.log(
    JSON.stringify({
      scope: "mcp",
      tool: toolName,
      userId,
      args,
      at: new Date().toISOString(),
    }),
  )
}

function textResult(payload) {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
  }
}

const scheduleItemSchema = z.object({
  conversation_id: z.string().optional().describe("ID da conversa no CRM"),
  telefone: z.string().optional().describe("Telefone do contato"),
  texto: z.string().min(1).describe("Texto da mensagem"),
  enviar_em: z.string().describe("Data/hora ISO para envio"),
})

function createCrmMcpServer(userId) {
  const server = new McpServer({
    name: "vesto-crm",
    version: "2.1.0",
  })

  server.registerTool(
    "buscar_contatos",
    {
      title: "Buscar contatos do CRM",
      description:
        "Lista conversas/contatos 1:1 do CRM com filtros opcionais: tag, etapa (nome), respondeu (se o lead mandou a última mensagem), ultima_mensagem_de (eu|lead), parado_ha_horas, busca (nome/telefone) e limite. Ignora grupos.",
      inputSchema: {
        tag: z.string().optional().describe("Nome da tag (ex.: Qualificado)"),
        etapa: z.string().optional().describe("Nome da etapa do Kanban"),
        quadro: z.string().optional().describe("Quadro da etapa (nome ou id). Sem quadro = quadro padrão."),
        respondeu: z
          .boolean()
          .optional()
          .describe("true = lead mandou mensagem depois da nossa última"),
        ultima_mensagem_de: z.enum(["eu", "lead"]).optional().describe("Quem enviou a última mensagem"),
        parado_ha_horas: z
          .number()
          .positive()
          .optional()
          .describe("Leads sem resposta do lead há pelo menos X horas (após nossa mensagem)"),
        busca: z.string().optional().describe("Busca por nome ou telefone"),
        limite: z.number().int().positive().max(100).optional().describe("Máximo de resultados (padrão 30)"),
      },
    },
    async (args) => {
      logToolCall("buscar_contatos", args, userId)
      const data = await buscarContatos(userId, args || {})
      return textResult(data)
    },
  )

  server.registerTool(
    "exportar_contatos",
    {
      title: "Exportar contatos",
      description:
        "Exportação compacta de conversas 1:1 (somente leitura). modo=lista (padrão): nome, telefone, etapa, tags, createdAt, primeira_msg_em, totais, ultima_msg_do_lead_em (sem import), primeira_resposta_do_lead, teve_audio + paginação. modo=contagem: só agregados (nunca_responderam, faixas de resposta, com_audio, por_etapa, por_tag). lead_respondeu ignora icebreakers de anúncio (ex.: Quero aumentar as vendas...).",
      inputSchema: {
        modo: z.enum(["lista", "contagem"]).optional().describe("lista (padrão) ou contagem agregada"),
        antes_de: z.string().optional().describe("ISO — createdAt da conversa <="),
        depois_de: z.string().optional().describe("ISO — createdAt da conversa >="),
        primeira_msg_antes_de: z
          .string()
          .optional()
          .describe("ISO — timestamp da primeira mensagem da conversa <="),
        primeira_msg_depois_de: z
          .string()
          .optional()
          .describe("ISO — timestamp da primeira mensagem da conversa >="),
        lead_respondeu: z
          .boolean()
          .optional()
          .describe("true = pelo menos 1 msg real do lead (texto/áudio; ignora icebreaker de anúncio)"),
        min_msgs_do_lead: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("Mínimo de mensagens reais do lead"),
        tag: z.string().optional().describe("Filtrar por nome da tag"),
        etapa: z.string().optional().describe("Filtrar por nome da etapa"),
        incluir_arquivados: z.boolean().optional().describe("true = inclui contatos soft-arquivados"),
        offset: z.number().int().min(0).optional().describe("Offset (modo lista, padrão 0)"),
        limite: z
          .number()
          .int()
          .positive()
          .max(500)
          .optional()
          .describe("Máximo por página no modo lista (padrão 100, máx 500)"),
      },
    },
    async (args) => {
      logToolCall("exportar_contatos", args, userId)
      const data = await exportarContatos(userId, args || {})
      return textResult(data)
    },
  )

  server.registerTool(
    "ver_conversa",
    {
      title: "Ver conversa",
      description:
        "Retorna dados do contato e histórico de mensagens. Informe conversation_id OU telefone. Com limite, padrão é as ÚLTIMAS N (ordem=recentes). Use ordem=inicio para as primeiras N. Áudios vêm com messageId/duracaoSeg e transcricao se já estiver em cache — use transcrever_audio sob demanda (nunca automática).",
      inputSchema: {
        conversation_id: z.string().optional().describe("ID da conversa no CRM"),
        telefone: z.string().optional().describe("Telefone do contato (com ou sem máscara)"),
        desde: z.string().optional().describe("Data ISO — só mensagens a partir desta data"),
        limite: z.number().int().positive().max(100).optional().describe("Máximo de mensagens (padrão 50)"),
        ordem: z
          .enum(["recentes", "inicio"])
          .optional()
          .describe("recentes = últimas N (padrão); inicio = primeiras N"),
      },
    },
    async (args) => {
      logToolCall("ver_conversa", args, userId)
      if (!args?.conversation_id && !args?.telefone) {
        return textResult({ erro: "Informe conversation_id ou telefone." })
      }
      const data = await verConversa(userId, args || {})
      return textResult(data)
    },
  )

  server.registerTool(
    "resumo_funil",
    {
      title: "Resumo do funil",
      description:
        "Quantidade de contatos por etapa e por tag, total de conversas abertas e leads sem resposta há mais de X horas (padrão 24).",
      inputSchema: {
        parado_ha_horas: z
          .number()
          .positive()
          .optional()
          .describe("Janela em horas para contar leads parados sem resposta (padrão 24)"),
        quadro: z.string().optional().describe("Quadro (nome ou id). Sem quadro = quadro padrão."),
      },
    },
    async (args) => {
      logToolCall("resumo_funil", args, userId)
      const data = await resumoFunil(userId, args || {})
      return textResult(data)
    },
  )

  server.registerTool(
    "listar_quadros",
    {
      title: "Listar quadros",
      description: "Só leitura. Quadros (Kanbans) da conta com as etapas de cada um, qual é o padrão e qual recebe leads novos.",
      inputSchema: {},
    },
    async (args) => {
      logToolCall("listar_quadros", args || {}, userId)
      return textResult(await listarQuadros(userId))
    },
  )

  server.registerTool(
    "listar_etapas_e_tags",
    {
      title: "Listar etapas e tags",
      description: "Lista nomes e ids das etapas do Kanban e das tags do CRM da conta. Com quadros: etapas do quadro informado (padrão se omitido).",
      inputSchema: { quadro: z.string().optional().describe("Quadro (nome ou id). Sem quadro = quadro padrão.") },
    },
    async (args) => {
      logToolCall("listar_etapas_e_tags", args || {}, userId)
      const data = await listarEtapasETags(userId, args || {})
      return textResult(data)
    },
  )

  server.registerTool(
    "enviar_mensagem",
    {
      title: "Enviar mensagem",
      description:
        "Envia texto WhatsApp para uma conversa. Se confirmar=false (padrão), retorna só a PRÉVIA (nome, telefone, texto) sem enviar. Respeita janela 08–21 SP, cooldown 2h e rate limit.",
      inputSchema: {
        conversation_id: z.string().optional().describe("ID da conversa no CRM"),
        telefone: z.string().optional().describe("Telefone do contato"),
        texto: z.string().min(1).describe("Texto a enviar"),
        confirmar: z
          .boolean()
          .optional()
          .describe("false = só prévia; true = envia de fato"),
      },
    },
    async (args) => {
      logToolCall("enviar_mensagem", args, userId)
      const data = await enviarMensagem(userId, {
        ...(args || {}),
        confirmar: Boolean(args?.confirmar),
      })
      return textResult(data)
    },
  )

  server.registerTool(
    "agendar_mensagens",
    {
      title: "Agendar mensagens",
      description: `Agenda até ${MAX_SCHEDULE_BATCH} envios. Se confirmar=false, só prévia. Fora de 08–21 (America/Sao_Paulo) o horário é empurrado para 08:00. Retorna batchId.`,
      inputSchema: {
        itens: z
          .array(scheduleItemSchema)
          .min(1)
          .max(MAX_SCHEDULE_BATCH)
          .describe("Lista de {conversation_id|telefone, texto, enviar_em}"),
        confirmar: z.boolean().optional().describe("false = só prévia; true = agenda"),
      },
    },
    async (args) => {
      logToolCall("agendar_mensagens", args, userId)
      const data = await agendarMensagens(userId, {
        ...(args || {}),
        confirmar: Boolean(args?.confirmar),
      })
      return textResult(data)
    },
  )

  server.registerTool(
    "listar_agendamentos",
    {
      title: "Listar agendamentos",
      description: "Lista mensagens agendadas pelo Claude (filtro opcional por status ou batchId).",
      inputSchema: {
        status: z
          .enum(["pending", "sent", "failed", "canceled"])
          .optional()
          .describe("Filtrar por status"),
        batchId: z.string().optional().describe("Filtrar por lote"),
      },
    },
    async (args) => {
      logToolCall("listar_agendamentos", args, userId)
      const data = await listarAgendamentos(userId, args || {})
      return textResult(data)
    },
  )

  server.registerTool(
    "cancelar_agendamento",
    {
      title: "Cancelar agendamento",
      description: "Cancela um agendamento pendente por id OU todos de um batchId.",
      inputSchema: {
        id: z.string().optional().describe("ID do agendamento"),
        batchId: z.string().optional().describe("ID do lote"),
      },
    },
    async (args) => {
      logToolCall("cancelar_agendamento", args, userId)
      const data = await cancelarAgendamento(userId, args || {})
      return textResult(data)
    },
  )

  server.registerTool(
    "adicionar_tag",
    {
      title: "Adicionar tag",
      description: "Adiciona uma tag (pelo nome) ao contato da conversa.",
      inputSchema: {
        conversation_id: z.string().optional(),
        telefone: z.string().optional(),
        tag: z.string().min(1).describe("Nome da tag"),
      },
    },
    async (args) => {
      logToolCall("adicionar_tag", args, userId)
      if (!args?.conversation_id && !args?.telefone) {
        return textResult({ erro: "Informe conversation_id ou telefone." })
      }
      const data = await adicionarTag(userId, args || {})
      return textResult(data)
    },
  )

  server.registerTool(
    "remover_tag",
    {
      title: "Remover tag",
      description: "Remove uma tag (pelo nome) do contato da conversa.",
      inputSchema: {
        conversation_id: z.string().optional(),
        telefone: z.string().optional(),
        tag: z.string().min(1).describe("Nome da tag"),
      },
    },
    async (args) => {
      logToolCall("remover_tag", args, userId)
      if (!args?.conversation_id && !args?.telefone) {
        return textResult({ erro: "Informe conversation_id ou telefone." })
      }
      const data = await removerTag(userId, args || {})
      return textResult(data)
    },
  )

  server.registerTool(
    "mover_etapa",
    {
      title: "Mover etapa",
      description: "Move a conversa para uma etapa do Kanban (pelo nome).",
      inputSchema: {
        conversation_id: z.string().optional(),
        telefone: z.string().optional(),
        etapa: z.string().min(1).describe("Nome da etapa"),
        quadro: z.string().optional().describe("Quadro (nome ou id). Sem quadro = quadro padrão."),
      },
    },
    async (args) => {
      logToolCall("mover_etapa", args, userId)
      if (!args?.conversation_id && !args?.telefone) {
        return textResult({ erro: "Informe conversation_id ou telefone." })
      }
      const data = await moverEtapa(userId, args || {})
      return textResult(data)
    },
  )

  server.registerTool(
    "criar_lembrete",
    {
      title: "Criar lembrete",
      description:
        "Cria lembrete no contato (mesmo serviço do CRM). tipo=call agenda uma LIGAÇÃO com duracao_minutos (padrão 30) e recusa se houver conflito com outra ligação pendente (devolve conflito).",
      inputSchema: {
        conversation_id: z.string().optional(),
        telefone: z.string().optional(),
        quando: z.string().describe("Data/hora ISO"),
        nota: z.string().optional().describe("Nota do lembrete"),
        tipo: z.enum(["reminder", "call"]).optional().describe("reminder (padrão) ou call (ligação)"),
        duracao_minutos: z.number().int().min(5).max(480).optional().describe("Duração da ligação (tipo=call)"),
      },
    },
    async (args) => {
      logToolCall("criar_lembrete", args, userId)
      if (!args?.conversation_id && !args?.telefone) {
        return textResult({ erro: "Informe conversation_id ou telefone." })
      }
      if (args?.tipo === "call") {
        return textResult(await criarLembreteLigacao(userId, args || {}))
      }
      const data = await criarLembrete(userId, args || {})
      return textResult(data)
    },
  )

  server.registerTool(
    "anotar_no_contato",
    {
      title: "Anotar no contato",
      description: "Acrescenta uma nota ao campo notes do contato (não substitui o que já existe).",
      inputSchema: {
        conversation_id: z.string().optional(),
        telefone: z.string().optional(),
        nota: z.string().min(1).describe("Texto a acrescentar"),
      },
    },
    async (args) => {
      logToolCall("anotar_no_contato", args, userId)
      if (!args?.conversation_id && !args?.telefone) {
        return textResult({ erro: "Informe conversation_id ou telefone." })
      }
      const data = await anotarNoContato(userId, args || {})
      return textResult(data)
    },
  )

  server.registerTool(
    "transcrever_audio",
    {
      title: "Transcrever áudio",
      description:
        "Transcreve até 10 áudios sob demanda (nunca automático). Somente conta VESTO OFICIAL. Use os messageId de ver_conversa. Cacheia o texto; limites MAX_AUDIO_SEC e MAX_TRANSCRIPTS_PER_DAY. Retorna restantesHoje.",
      inputSchema: {
        message_ids: z
          .array(z.string().min(1))
          .min(1)
          .max(10)
          .describe("IDs das mensagens de áudio (CrmMessage.id)"),
      },
    },
    async (args) => {
      logToolCall("transcrever_audio", args, userId)
      const ids = args?.message_ids || args?.messageIds || []
      const data = await transcreverAudios(getMcpCrmDeps(), userId, ids)
      return textResult(data)
    },
  )

  server.registerTool(
    "listar_fluxos",
    {
      title: "Listar fluxos",
      description:
        "Lista fluxos da conta (somente leitura): nome, ativo/pausado, gatilho, condições e ações. Mídia base64 das ações é omitida.",
      inputSchema: {},
    },
    async (args) => {
      logToolCall("listar_fluxos", args || {}, userId)
      const data = await listarFluxos(userId)
      return textResult(data)
    },
  )

  server.registerTool(
    "importar_contatos",
    {
      title: "Importar contatos",
      description:
        "Importa até 1000 contatos por telefone. confirmar=false devolve prévia (casados/novos/inválidos/duplicados). confirmar=true grava sem enviar mensagem e sem disparar fluxos. tag_lote aplica a mesma tag a todos.",
      inputSchema: {
        linhas: z
          .array(
            z.object({
              telefone: z.string().min(1),
              nome: z.string().optional(),
              tags: z.union([z.string(), z.array(z.string())]).optional(),
              etapa: z.string().optional(),
              origem: z.string().optional(),
              observacao: z.string().optional(),
              extras: z.record(z.string(), z.any()).optional(),
            }),
          )
          .min(1)
          .max(1000),
        tag_lote: z.string().optional().describe("Tag aplicada a todos (ex.: LISTA EVENTO DEZ)"),
        etapa_padrao: z.string().optional(),
        confirmar: z.boolean().optional().describe("false = prévia; true = grava"),
      },
    },
    async (args) => {
      logToolCall("importar_contatos", args, userId)
      const data = await importarContatos(userId, {
        ...(args || {}),
        confirmar: Boolean(args?.confirmar),
      })
      return textResult(data)
    },
  )

  server.registerTool(
    "listar_importacoes",
    {
      title: "Listar importações",
      description: "Lista lotes de importação de contatos da conta (somente leitura).",
      inputSchema: {
        limite: z.number().int().positive().max(100).optional(),
      },
    },
    async (args) => {
      logToolCall("listar_importacoes", args || {}, userId)
      const data = await listarImportacoes(userId, args || {})
      return textResult(data)
    },
  )

  server.registerTool(
    "desfazer_importacao",
    {
      title: "Desfazer importação",
      description:
        "Desfaz um lote: remove tags adicionadas e apaga contatos criados pelo lote (sem conversa). Informe batchId.",
      inputSchema: {
        batchId: z.string().min(1).describe("ID do ImportBatch"),
      },
    },
    async (args) => {
      logToolCall("desfazer_importacao", args, userId)
      const data = await desfazerImportacao(userId, args || {})
      return textResult(data)
    },
  )

  server.registerTool(
    "arquivar_contatos",
    {
      title: "Arquivar contatos",
      description:
        `Soft-archive (não apaga WhatsApp). Filtro: sem_mensagens, primeira_msg_antes_de, tag, etapa. confirmar=false → contagem + amostra 10; confirmar=true → arquiva e aplica tag BASE ANTIGA. Máx. ${MAX_ARCHIVE_BATCH}/chamada. Loga quem/quando.`,
      inputSchema: {
        filtro: z
          .object({
            sem_mensagens: z.boolean().optional(),
            primeira_msg_antes_de: z.string().optional(),
            tag: z.string().optional(),
            etapa: z.string().optional(),
          })
          .optional(),
        sem_mensagens: z.boolean().optional(),
        primeira_msg_antes_de: z.string().optional(),
        tag: z.string().optional(),
        etapa: z.string().optional(),
        confirmar: z.boolean().optional(),
      },
    },
    async (args) => {
      logToolCall("arquivar_contatos", args, userId)
      const data = await arquivarContatos(userId, {
        ...(args || {}),
        confirmar: Boolean(args?.confirmar),
      })
      return textResult(data)
    },
  )

  server.registerTool(
    "desarquivar_contatos",
    {
      title: "Desarquivar contatos",
      description:
        `Reabre contatos soft-arquivados. Aceita filtro (mesmos campos) ou telefones[]. confirmar=false → prévia; confirmar=true → desarquiva. Máx. ${MAX_ARCHIVE_BATCH}/chamada.`,
      inputSchema: {
        filtro: z
          .object({
            sem_mensagens: z.boolean().optional(),
            primeira_msg_antes_de: z.string().optional(),
            tag: z.string().optional(),
            etapa: z.string().optional(),
          })
          .optional(),
        telefones: z.array(z.string()).max(MAX_ARCHIVE_BATCH).optional(),
        confirmar: z.boolean().optional(),
      },
    },
    async (args) => {
      logToolCall("desarquivar_contatos", args, userId)
      const data = await desarquivarContatos(userId, {
        ...(args || {}),
        confirmar: Boolean(args?.confirmar),
      })
      return textResult(data)
    },
  )

  server.registerTool(
    "avaliar_instagram",
    {
      title: "Avaliar Instagram",
      description:
        `Somente leitura, exclusivo VESTO OFICIAL. Avalia até ${MAX_IG_USERNAMES} perfis IG (Business Discovery): seguidores, posts 7d/30d, engajamento, tipos de mídia e sinais de atacado/varejo. Aceita @user/URL. tentar_variacoes=true (padrão) tenta até 6 correções de @. salvar_no_contato grava o username no contato. Cache 24h.`,
      inputSchema: {
        usernames: z
          .array(z.string().min(1))
          .min(1)
          .max(MAX_IG_USERNAMES)
          .describe("Lista de @user, user ou URL do Instagram (máx. 10)"),
        tentar_variacoes: z
          .boolean()
          .optional()
          .describe("true (padrão) = tenta variações se o @ falhar"),
        salvar_no_contato: z
          .object({
            telefone: z.string().optional(),
            conversation_id: z.string().optional(),
          })
          .optional()
          .describe("Grava o username encontrado em customFields.instagram do contato"),
      },
    },
    async (args) => {
      logToolCall("avaliar_instagram", { count: args?.usernames?.length || 0 }, userId)
      const data = await avaliarInstagram(userId, args || {})
      return textResult(data)
    },
  )

  server.registerTool(
    "gerar_link_exportacao",
    {
      title: "Gerar link de exportação",
      description:
        "Somente leitura, exclusivo VESTO OFICIAL. Gera CSV/XLSX no servidor e devolve URL temporária (15 min, uso único). Filtros: primeira_msg_*, lead_respondeu, min_msgs_do_lead, tag, etapa, incluir_arquivados. Não retorna os dados no corpo.",
      inputSchema: {
        formato: z.enum(["csv", "xlsx"]).optional().describe("xlsx (padrão) ou csv"),
        antes_de: z.string().optional(),
        depois_de: z.string().optional(),
        primeira_msg_antes_de: z.string().optional(),
        primeira_msg_depois_de: z.string().optional(),
        lead_respondeu: z.boolean().optional(),
        min_msgs_do_lead: z.number().int().min(0).optional(),
        tag: z.string().optional(),
        etapa: z.string().optional(),
        incluir_arquivados: z.boolean().optional(),
      },
    },
    async (args) => {
      logToolCall("gerar_link_exportacao", { formato: args?.formato || "xlsx" }, userId)
      const data = await gerarLinkExportacao(userId, args || {})
      return textResult(data)
    },
  )

  server.registerTool(
    "relatorio_periodo",
    {
      title: "Relatório do período",
      description:
        "Somente leitura, exclusivo VESTO OFICIAL. Conta no fuso America/Sao_Paulo: novos leads, tag QUALIFICADO, movidos para Agendando/Reunião realizada, vendas, orçamentos, msgs recebidas/enviadas.",
      inputSchema: {
        desde: z.string().describe("Início (YYYY-MM-DD ou ISO)"),
        ate: z.string().describe("Fim (YYYY-MM-DD ou ISO)"),
      },
    },
    async (args) => {
      logToolCall("relatorio_periodo", { desde: args?.desde, ate: args?.ate }, userId)
      return textResult(await relatorioPeriodo(userId, args || {}))
    },
  )

  server.registerTool(
    "listar_lembretes",
    {
      title: "Listar lembretes",
      description:
        "Somente leitura, exclusivo VESTO OFICIAL. Lembretes da conta no período (contato, telefone, data/hora, nota, status).",
      inputSchema: {
        desde: z.string().describe("Início (YYYY-MM-DD ou ISO)"),
        ate: z.string().describe("Fim (YYYY-MM-DD ou ISO)"),
      },
    },
    async (args) => {
      logToolCall("listar_lembretes", { desde: args?.desde, ate: args?.ate }, userId)
      return textResult(await listarLembretes(userId, args || {}))
    },
  )

  server.registerTool(
    "listar_vendas",
    {
      title: "Listar vendas",
      description:
        "Somente leitura, exclusivo VESTO OFICIAL. Vendas confirmadas no período (data, contato, valor, vendedor).",
      inputSchema: {
        desde: z.string().describe("Início (YYYY-MM-DD ou ISO)"),
        ate: z.string().describe("Fim (YYYY-MM-DD ou ISO)"),
      },
    },
    async (args) => {
      logToolCall("listar_vendas", { desde: args?.desde, ate: args?.ate }, userId)
      return textResult(await listarVendas(userId, args || {}))
    },
  )

  server.registerTool(
    "listar_alertas",
    {
      title: "Listar alertas de lead",
      description:
        "Somente leitura, exclusivo VESTO OFICIAL. Lista alertas Qualificando enviados/retidos/pulados desde a data (LeadAlert).",
      inputSchema: {
        desde: z.string().optional().describe("Início (YYYY-MM-DD ou ISO). Padrão: 7 dias."),
      },
    },
    async (args) => {
      logToolCall("listar_alertas", { desde: args?.desde }, userId)
      return textResult(await listarAlertas(userId, args || {}))
    },
  )

  server.registerTool(
    "saude_eventos_meta",
    {
      title: "Saúde dos eventos Meta",
      description:
        "Somente leitura (conta VESTO). Auditoria cross-tenant de MetaEventDelivery: enviados/aceitos/recusados por destino, action_source e nome; contagem fallback_2804117 e expirados. Opcional filtrar por empresa (nome ou e-mail).",
      inputSchema: {
        desde: z.string().optional().describe("Início (YYYY-MM-DD ou ISO). Padrão: 7 dias."),
        empresa: z.string().optional().describe("Nome da empresa ou e-mail do dono (opcional)"),
      },
    },
    async (args) => {
      logToolCall("saude_eventos_meta", { desde: args?.desde, empresa: args?.empresa }, userId)
      return textResult(await saudeEventosMeta(userId, args || {}))
    },
  )

  registerAdminTools(server, userId)


  // ── SDR Vesto v2: leitura e rascunho, só conta VESTO OFICIAL. Publicar/restaurar/pausar: só no painel. ──
  if (require("../lib/crmAiSdrConfig").isVestoOfficialUser(userId)) {
    const sdrMcp = require("../lib/crmAiSdrMcp")
    server.registerTool(
      "ver_config_sdr",
      {
        title: "Ver configuração do SDR",
        description:
          "Só leitura. Configuração em vigor do SDR Vesto v2 em JSON, por seção (mensagens, formato, audio, follow_up, qualificacao_preco, ofertas, campanhas, regras, raul, agenda, onde_atua, cerebro), com valor, padrão e origem. Sem segredos; telefones mascarados.",
        inputSchema: {
          secao: z
            .enum(Object.keys(sdrMcp.SECTION_TITLES))
            .optional()
            .describe("Só uma seção. Vazio = todas."),
        },
      },
      async (args) => {
        logToolCall("ver_config_sdr", args || {}, userId)
        try {
          return textResult(await sdrMcp.verConfigSdr(userId, args || {}))
        } catch (err) {
          return textResult({ erro: String(err?.message || err).slice(0, 200) })
        }
      },
    )
    server.registerTool(
      "testar_sdr",
      {
        title: "Testar o SDR (simulação)",
        description:
          "Só leitura. Simula a resposta do SDR para uma conversa inventada, com a configuração em vigor, com o rascunho (usar_rascunho) ou com alterações de teste. Não grava nada e não envia nenhuma mensagem.",
        inputSchema: {
          mensagens: z
            .array(z.object({ de: z.enum(["lead", "sdr"]), texto: z.string().min(1).max(2000) }))
            .min(1)
            .max(40)
            .describe("Conversa em ordem; a última costuma ser do lead."),
          usar_rascunho: z.boolean().optional().describe("true = testa com o rascunho salvo. Padrão: configuração em vigor."),
          alteracoes: z.record(z.string(), z.any()).optional().describe("Campos a testar sem salvar (mesmas chaves de ver_config_sdr)."),
          nome: z.string().max(60).optional(),
          etapa: z.string().max(60).optional(),
          tags: z.array(z.string().max(60)).max(10).optional(),
        },
      },
      async (args) => {
        logToolCall("testar_sdr", { n: args?.mensagens?.length || 0, alteracoes: Object.keys(args?.alteracoes || {}), rascunho: Boolean(args?.usar_rascunho) }, userId)
        try {
          return textResult(await sdrMcp.testarSdr(userId, args || {}))
        } catch (err) {
          return textResult({ erro: String(err?.message || err).slice(0, 200) })
        }
      },
    )
    const sdrTool = (name, title, description, inputSchema, run, logArgs = () => ({})) =>
      server.registerTool(name, { title, description, inputSchema }, async (args) => {
        logToolCall(name, logArgs(args || {}), userId)
        try {
          return textResult(await run(args || {}))
        } catch (err) {
          return textResult({ erro: String(err?.message || err).slice(0, 200) })
        }
      })
    const { OFERTA_FORMATO } = require("./agentsTools")
    const DRAFT_ONLY = " Só rascunho: o atendimento não muda até uma pessoa publicar no painel."
    sdrTool(
      "atualizar_rascunho_sdr",
      "Atualizar rascunho do SDR",
      "Grava alterações no rascunho da configuração do SDR Vesto v2 (cria o rascunho se não existir). Mesmas chaves e validações do painel; veja as chaves e os valores em ver_config_sdr. Telefones não podem ser alterados aqui. Devolve a comparação com a versão em vigor. Regras de passagem (regras.passagem): a lista é trocada inteira. Cada regra: {key, ativo, nome, descricao, palavras[], naoDispara[], condicao:{tipo: nenhuma|texto_enviado|tag, valores[]}, dados:[{chave,nome}], substitui:[] ou [\"interesse_consultoria\"], acao:{tags[], etapaNome, mensagem, mensagemForaHorario, aviso, parar, coletar:{ativo,chave,nome,opcoes[],aviso,mensagemJaInformado (sai no lugar da mensagem se o lead já disse o dado)}, lembretes:{ativo,minutos[],inicio,fim}}}. No aviso: {{nome}} {{telefone}} {{loja}} {{regra}} {{motivo}} {{resumo}} {{etapa}} {{frase_lead}} {{link}} e as chaves dos dados. Ofertas com roteiro (ofertas.lista): a lista também é trocada inteira. Cada oferta: " + OFERTA_FORMATO + ", substitui:[] ou [\"downsell\"] (entra no lugar do texto fixo da consultoria, sem mudar downsell.modo)}. `regra` é a key de uma regra de regras.passagem. Ponto de partida pronto em ver_config_sdr: gerados.oferta_da_consultoria. Campanhas por frase do anúncio (campanhas.lista): a lista também é trocada inteira. Cada campanha: {key, nome, ativo, frases[] (frase pronta do anúncio; casa sem acento, emoji, pontuação e maiúscula, se a 1ª mensagem do lead for igual ou começar com ela), tags[], etapaNome, abertura[] (até 4 balões fixos no lugar das mensagens 01, 02 e 03), roteiro (instruções só dessas conversas), video:null ou {id,nome,tamanho} (mantenha como veio em ver_config_sdr: o arquivo só sobe pelo painel), legenda (texto logo depois do vídeo)}." + DRAFT_ONLY,
      {
        alteracoes: z.record(z.string(), z.any()).optional().describe('Campos a mudar, ex.: {"mensagens.msg01": "texto"}. Os demais campos do rascunho são mantidos.'),
        remover: z.array(z.string().max(80)).max(150).optional().describe("Campos a tirar do rascunho (voltam a ser iguais aos da versão em vigor)."),
      },
      (args) => sdrMcp.atualizarRascunhoSdr(userId, args),
      (args) => ({ alteracoes: Object.keys(args.alteracoes || {}), remover: args.remover || [] }),
    )
    sdrTool(
      "diff_rascunho_sdr",
      "Comparar rascunho do SDR",
      "Só leitura. Antes e depois de cada campo do rascunho em relação à versão em vigor, com avisos de base antiga, conflitos e campos sem efeito.",
      {},
      () => sdrMcp.diffRascunhoSdr(userId),
    )
    sdrTool(
      "descartar_rascunho_sdr",
      "Descartar rascunho do SDR",
      "Apaga o rascunho inteiro do SDR, inclusive o que foi escrito no painel. Confirme com a pessoa antes. Devolve o que foi descartado. A versão em vigor não muda.",
      { confirmar: z.literal(true).describe("true só depois de a pessoa confirmar que quer apagar o rascunho.") },
      () => sdrMcp.descartarRascunhoSdr(userId),
    )
    sdrTool(
      "listar_versoes_sdr",
      "Listar versões do SDR",
      "Só leitura. Versões publicadas da configuração do SDR: quem, quando, motivo e o que mudou. Restaurar é feito no painel.",
      { limite: z.number().int().min(1).max(30).optional().describe("Padrão: 10.") },
      (args) => sdrMcp.listarVersoesSdr(userId, args),
      (args) => args,
    )
  }
  // Agentes IA v2 (seção 17): só rascunho, auditado, nunca publica/liga/envia.
  require("./agentsTools").registerAgentTools(server, userId, { logToolCall, textResult })
  return server
}

function registerAdminTools(server, userId) {
  const handlers = getAdminToolHandlers()
  const reg = (name, title, description, inputSchema) => {
    server.registerTool(name, { title, description, inputSchema }, async (args) => {
      logToolCall(name, args || {}, userId)
      return textResult(await handlers[name](userId, args || {}))
    })
  }
  const write = (name, title, description, inputSchema) =>
    reg(name, title, `${description}${ADMIN_SUFFIX}`, { ...inputSchema, confirmar: confirmarSchema })
  const read = (name, title, description, inputSchema = {}) =>
    reg(name, title, `${description} Somente leitura, exclusivo VESTO OFICIAL.`, inputSchema)

  const fluxoRef = {
    fluxo_id: z.string().optional().describe("ID do fluxo (veja listar_fluxos)"),
    fluxo: z.string().optional().describe("Nome exato do fluxo (alternativa ao id)"),
  }
  const flowObject = z.record(z.string(), z.any())

  // ---- Meta
  read("historico_alteracoes", "Histórico de alterações", "Lista o AdminChangeLog (o que o Claude alterou): entidade, ação, campos alterados, se pode desfazer.", {
    entidade: z
      .string()
      .optional()
      .describe("flow | tag | stage | stageOrder | quickReply | customField | contact | reminder | tagBatch | stageBatch | labelLink | sale | quote | tagMerge | labelSync"),
    entidade_id: z.string().optional(),
    desde: z.string().optional().describe("YYYY-MM-DD ou ISO"),
    limite: z.number().int().positive().max(200).optional(),
    detalhado: z.boolean().optional().describe("true = inclui antes/depois completos"),
  })
  write("desfazer_alteracao", "Desfazer alteração", "Restaura o estado anterior de uma alteração do historico_alteracoes. Criações viram soft-delete/remoção; exclusões são restauradas; fluxos restaurados nunca são religados automaticamente.", {
    change_id: z.string().min(1).describe("ID da alteração (historico_alteracoes)"),
  })

  // ---- A. Fluxos
  read("obter_fluxo", "Obter fluxo", "Detalhe completo de um fluxo: gatilho e condições em português, ações com atrasos acumulados, variações de texto, execuções 7d e fila pendente. Mídia base64 omitida.", {
    ...fluxoRef,
    incluir_excluidos: z.boolean().optional(),
  })
  write("criar_fluxo", "Criar fluxo", `Cria fluxo SEMPRE PAUSADO (use ativar_fluxo depois). ${flowShapeDoc}`, {
    fluxo: flowObject.describe("Objeto do fluxo (ver descrição)"),
  })
  write("editar_fluxo", "Editar fluxo", `Altera campos de um fluxo (merge raso; acoes substitui a lista inteira — ações de mídia mantêm o arquivo se ficarem na mesma posição). Se o fluxo estiver ATIVO ele é PAUSADO ao salvar, a menos que manter_ativo=true. ${flowShapeDoc}`, {
    ...fluxoRef,
    alteracoes: flowObject.describe("Campos a alterar (mesmo formato de criar_fluxo)"),
    manter_ativo: z.boolean().optional().describe("true = não pausar fluxo ativo ao editar"),
  })
  write("duplicar_fluxo", "Duplicar fluxo", "Cria uma cópia PAUSADA do fluxo (inclui mídias).", {
    ...fluxoRef,
    novo_nome: z.string().max(80).optional(),
  })
  write("ativar_fluxo", "Ativar fluxo", "Liga o fluxo. A prévia mostra gatilho, quem será atingido daqui pra frente (só eventos após a ativação; no_reply respeita onlyAfterFlowCreated, padrão true) e a primeira mensagem. Fluxo retroativo exige permitir_retroativo=true.", {
    ...fluxoRef,
    permitir_retroativo: z.boolean().optional().describe("Necessário se no_reply com onlyAfterFlowCreated=false atingir conversas antigas"),
  })
  write("pausar_fluxo", "Pausar fluxo", "Desliga o fluxo e cancela os envios dele que estão na fila (inclusive os que esperam o delay).", {
    ...fluxoRef,
    cancelar_pendentes: z.boolean().optional(),
  })
  write("excluir_fluxo", "Excluir fluxo", "Soft-delete: pausa, some das listagens e cancela envios pendentes do fluxo. Recuperável com desfazer_alteracao.", fluxoRef)
  read("testar_fluxo", "Testar fluxo (dry-run)", "Simula o fluxo em um contato real SEM ENVIAR NADA: diz se dispararia (condições/cooldown/STOP), timeline com horários previstos (atrasos + quiet hours), textos já com {nome} e mudanças de tag/etapa. Use fluxo_id ou rascunho (objeto não salvo).", {
    ...fluxoRef,
    rascunho: flowObject.optional().describe("Fluxo não salvo para testar (mesmo formato de criar_fluxo)"),
    ...contatoSchema,
  })

  // ---- B. Tags
  write("criar_tag", "Criar tag", "Cria uma tag no CRM.", {
    nome: z.string().min(1).max(60),
    cor: z.string().optional().describe("#RRGGBB (padrão verde)"),
  })
  write("renomear_tag", "Renomear tag", "Renomeia e/ou muda a cor de uma tag (por id ou nome). Tags de sistema (QUALIFICADO, Orçamento, Comprou) são bloqueadas.", {
    tag_id: z.string().optional(),
    tag: z.string().optional().describe("Nome atual"),
    novo_nome: z.string().max(60).optional(),
    cor: z.string().optional(),
  })
  write("mesclar_tags", "Mesclar tags", "Move todos os contatos da tag origem para a destino, reescreve fluxos que usam a origem e apaga a origem. NÃO reversível.", {
    origem: z.string().optional().describe("Nome da tag origem"),
    origem_id: z.string().optional(),
    destino: z.string().optional().describe("Nome da tag destino"),
    destino_id: z.string().optional(),
  })
  write("excluir_tag", "Excluir tag", "Exclui a tag (remove dos contatos). Bloqueado se usada em fluxo ativo; a prévia lista os usos.", {
    tag_id: z.string().optional(),
    tag: z.string().optional(),
  })
  const loteSchema = {
    filtro: loteFiltroSchema,
    telefones: z.array(z.string()).max(MAX_ADMIN_BATCH).optional().describe(`Até ${MAX_ADMIN_BATCH} telefones`),
  }
  write("aplicar_tag_em_lote", "Aplicar tag em lote", `Adiciona uma tag a até ${MAX_ADMIN_BATCH} contatos (filtro ou telefones[]). Não dispara fluxos tag_added.`, {
    tag: z.string().optional(),
    tag_id: z.string().optional(),
    ...loteSchema,
  })
  write("remover_tag_em_lote", "Remover tag em lote", `Remove uma tag de até ${MAX_ADMIN_BATCH} contatos (filtro ou telefones[]).`, {
    tag: z.string().optional(),
    tag_id: z.string().optional(),
    ...loteSchema,
  })

  // ---- C. Etapas
  write("criar_etapa", "Criar etapa", "Cria uma etapa (coluna) no fim do Kanban.", {
    nome: z.string().min(1).max(60),
    cor: z.string().optional(),
    quadro: z.string().optional().describe("Quadro (nome ou id). Sem quadro = quadro padrão."),
  })
  write("renomear_etapa", "Renomear etapa", "Renomeia e/ou muda a cor de uma etapa. Avisa sobre etiquetas WhatsApp vinculadas por nome.", {
    etapa_id: z.string().optional(),
    etapa: z.string().optional().describe("Nome atual"),
    novo_nome: z.string().max(60).optional(),
    cor: z.string().optional(),
    quadro: z.string().optional().describe("Quadro (nome ou id). Sem quadro = quadro padrão."),
  })
  write("reordenar_etapas", "Reordenar etapas", "Define a ordem das colunas do Kanban (lista com TODAS as etapas).", {
    ordem: z.array(z.string()).min(1).describe("IDs ou nomes na nova ordem"),
    quadro: z.string().optional().describe("Quadro (nome ou id). Sem quadro = quadro padrão."),
  })
  write("excluir_etapa", "Excluir etapa", "Exclui a etapa movendo os contatos para mover_contatos_para (obrigatório). Bloqueado se usada em fluxo ativo.", {
    etapa_id: z.string().optional(),
    etapa: z.string().optional(),
    mover_contatos_para: z.string().min(1).describe("Etapa destino (nome ou id)"),
    quadro: z.string().optional().describe("Quadro (nome ou id). Sem quadro = quadro padrão."),
  })
  write("mover_etapa_em_lote", "Mover etapa em lote", `Move até ${MAX_ADMIN_BATCH} contatos (filtro ou telefones[]) para uma etapa. Não dispara fluxos stage_change nem espelha etiqueta WA.`, {
    etapa: z.string().optional().describe("Etapa destino"),
    etapa_id: z.string().optional(),
    quadro: z.string().optional().describe("Quadro (nome ou id). Sem quadro = quadro padrão."),
    ...loteSchema,
  })

  // ---- D. Atalhos
  read("listar_atalhos", "Listar atalhos", "Lista respostas rápidas (/atalho) da conta.")
  write("criar_atalho", "Criar atalho", "Cria resposta rápida de texto (/atalho). Mídia não suportada via MCP.", {
    atalho: z.string().min(1).max(30).describe("Sem espaço, ex.: boasvindas"),
    titulo: z.string().max(80).optional(),
    texto: z.string().min(1).max(4096),
  })
  write("editar_atalho", "Editar atalho", "Edita atalho por id ou /atalho.", {
    id: z.string().optional(),
    atalho: z.string().optional().describe("Atalho atual"),
    novo_atalho: z.string().max(30).optional(),
    titulo: z.string().max(80).optional(),
    texto: z.string().max(4096).optional(),
  })
  write("excluir_atalho", "Excluir atalho", "Exclui atalho por id ou /atalho.", {
    id: z.string().optional(),
    atalho: z.string().optional(),
  })

  // ---- E. Etiquetas WhatsApp
  read("listar_etiquetas_whatsapp", "Listar etiquetas WhatsApp", "Vínculos etiqueta WA ↔ etapas/QUALIFICADO e as etiquetas existentes no WhatsApp Business.")
  write("vincular_etiqueta", "Vincular etiqueta", "Vincula uma etiqueta do WhatsApp Business a uma etapa OU à tag QUALIFICADO.", {
    etapa: z.string().optional().describe("Etapa (nome ou id)"),
    tag: z.string().optional().describe("Somente QUALIFICADO"),
    etiqueta: z.string().min(1).describe("Nome ou id da etiqueta no WhatsApp"),
  })
  write("sincronizar_etiquetas", "Sincronizar etiquetas", "Re-casa etiquetas do WhatsApp com etapas + QUALIFICADO por nome (vínculos sem correspondência são removidos).", {})

  // ---- F. Contatos e campos
  write("editar_contato", "Editar contato", "Edita nome, notas (substitui) e/ou instagram do contato. Nunca apaga contato.", {
    ...contatoSchema,
    nome: z.string().max(120).optional(),
    notas: z.string().max(5000).optional(),
    instagram: z.string().optional().describe('@user ou URL; "" remove'),
  })
  read("listar_campos_personalizados", "Listar campos personalizados", "Campos personalizados de contato definidos na conta.")
  write("criar_campo_personalizado", "Criar campo personalizado", "Define um campo de contato (text, number, date, select, boolean).", {
    nome: z.string().min(1).max(60),
    chave: z.string().max(40).optional().describe("Gerada a partir do nome se omitida"),
    tipo: z.enum(["text", "number", "date", "select", "boolean"]).optional(),
    opcoes: z.array(z.string()).max(50).optional().describe("Obrigatório para select"),
  })
  write("definir_campo", "Definir campo do contato", "Grava o valor de um campo personalizado no contato (valor vazio/null remove).", {
    ...contatoSchema,
    campo: z.string().min(1).describe("Nome ou chave do campo"),
    valor: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
  })

  // ---- G. Lembretes
  write("editar_lembrete", "Editar lembrete", "Altera data, nota, tipo (reminder|call) e duração. Ligações checam conflito com outras ligações pendentes (devolve conflito).", {
    lembrete_id: z.string().min(1),
    quando: z.string().optional().describe("Nova data/hora ISO"),
    nota: z.string().max(500).optional(),
    tipo: z.enum(["reminder", "call"]).optional(),
    duracao_minutos: z.number().int().min(5).max(480).optional(),
  })
  write("concluir_lembrete", "Concluir lembrete", "Marca lembrete como concluído.", { lembrete_id: z.string().min(1) })
  write("excluir_lembrete", "Excluir lembrete", "Cancela o lembrete (status cancelled; reversível).", { lembrete_id: z.string().min(1) })

  // ---- H. Vendas
  write("registrar_orcamento", "Registrar orçamento", "Salva orçamento no contato (tag Orçamento). A prévia diz se o evento Quote da Meta (CAPI) será disparado.", {
    ...contatoSchema,
    valor: z.number().positive().describe("Valor em R$"),
    descricao: z.string().max(500).optional().describe("Descrição opcional do orçamento"),
  })
  write("registrar_venda", "Registrar venda", 'Confirma venda (tag Comprou, move para etapa de compra). tipo_cliente: new|returning — se omitido usa "new". A prévia diz se o Purchase da Meta (CAPI) será disparado.', {
    ...contatoSchema,
    valor: z.number().positive().describe("Valor em R$"),
    ticket: z.string().optional().describe("Nº do pedido"),
    tipo_cliente: z.enum(["new", "returning"]).optional(),
    mover_para_fechado: z.boolean().optional().describe("Padrão true"),
  })
  write("editar_venda", "Editar venda", "Edita valor/ticket/tipo_cliente/data de uma venda ou orçamento (id da atividade). Não reenvia evento à Meta.", {
    venda_id: z.string().min(1),
    valor: z.number().positive().optional(),
    ticket: z.string().optional(),
    tipo_cliente: z.enum(["new", "returning"]).optional(),
    data: z.string().optional().describe("Nova data ISO"),
  })
  write("excluir_venda", "Excluir venda", "Exclui uma venda/orçamento (id da atividade). Evento já enviado à Meta não é revertido. NÃO reversível.", {
    venda_id: z.string().min(1),
  })

  // ---- I. Métricas
  read("metricas_fluxos", "Métricas de fluxos (A/B)", "Por fluxo, ação e variante de texto: enviados, % que responderam em 24h, % que avançaram de etapa em 7d e descartados no período.", {
    desde: z.string().optional().describe("YYYY-MM-DD/ISO (padrão: 30 dias atrás)"),
    ate: z.string().optional().describe("YYYY-MM-DD/ISO (padrão: agora)"),
    fluxo_id: z.string().optional(),
  })
}

module.exports = { createCrmMcpServer }
