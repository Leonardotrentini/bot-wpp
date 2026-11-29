const { z } = require("zod")
const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js")
const {
  buscarContatos,
  verConversa,
  resumoFunil,
  listarEtapasETags,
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
const { getMcpCrmDeps } = require("./deps")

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
    version: "2.0.0",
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
      },
    },
    async (args) => {
      logToolCall("resumo_funil", args, userId)
      const data = await resumoFunil(userId, args || {})
      return textResult(data)
    },
  )

  server.registerTool(
    "listar_etapas_e_tags",
    {
      title: "Listar etapas e tags",
      description: "Lista nomes e ids das etapas do Kanban e das tags do CRM da conta.",
      inputSchema: {},
    },
    async (args) => {
      logToolCall("listar_etapas_e_tags", args || {}, userId)
      const data = await listarEtapasETags(userId)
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
      description: "Cria lembrete no contato (mesmo serviço do CRM).",
      inputSchema: {
        conversation_id: z.string().optional(),
        telefone: z.string().optional(),
        quando: z.string().describe("Data/hora ISO"),
        nota: z.string().optional().describe("Nota do lembrete"),
      },
    },
    async (args) => {
      logToolCall("criar_lembrete", args, userId)
      if (!args?.conversation_id && !args?.telefone) {
        return textResult({ erro: "Informe conversation_id ou telefone." })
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

  return server
}

module.exports = { createCrmMcpServer }
