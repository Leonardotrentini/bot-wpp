const { z } = require("zod")
const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js")
const {
  resolveClientUserId,
  listarClientes,
  listarLeads,
  buscarLead,
  atualizarEtapaLead,
  adicionarNotaLead,
  criarTarefaFollowup,
  listarEtapasETagsCliente,
} = require("./sdrTools")

const idSchema = z.string().trim().regex(/^[A-Za-z0-9_-]{10,40}$/, "ID inválido")
const telefoneSchema = z
  .string()
  .trim()
  .regex(/^[+\d\s().-]{8,25}$/, "Telefone inválido")
const isoDate = z.iso.datetime({ offset: true }).or(z.iso.date())

const clienteIdField = idSchema
  .optional()
  .describe("ID do cliente (conta do CRM). Opcional se o token só tem acesso a um cliente — veja listar_clientes.")

const leadTargetFields = {
  cliente_id: clienteIdField,
  conversation_id: idSchema.optional().describe("ID do lead (conversa no CRM). Informe este OU telefone."),
  telefone: telefoneSchema.optional().describe("Telefone do lead com DDI/DDD (alternativa ao conversation_id)."),
}

function textResult(payload) {
  return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] }
}

function errorResult(message) {
  return { content: [{ type: "text", text: JSON.stringify({ erro: message }) }], isError: true }
}

function maskPhone(raw) {
  const digits = String(raw || "").replace(/\D/g, "")
  return digits ? `***${digits.slice(-4)}` : undefined
}

function auditLog(entry) {
  console.log(JSON.stringify({ scope: "mcp", ...entry, at: new Date().toISOString() }))
}

function createSdrMcpServer(principal) {
  const server = new McpServer({ name: "vesto-crm-sdr", version: "1.0.0" })

  const register = (name, { title, description, readOnly, idempotent, needsClient = true, needsLead = false, inputSchema }, handler) => {
    server.registerTool(
      name,
      {
        title,
        description: `${readOnly ? "[Somente leitura]" : "[Altera dados]"} ${description}`,
        inputSchema: z.strictObject(inputSchema),
        annotations: {
          title,
          readOnlyHint: readOnly,
          destructiveHint: false,
          idempotentHint: idempotent,
          openWorldHint: false,
        },
      },
      async (args = {}) => {
        const started = Date.now()
        const log = {
          agent: principal.agent,
          token: principal.tokenFingerprint,
          tool: name,
          write: !readOnly,
          cliente_id: args.cliente_id,
          conversation_id: args.conversation_id,
          telefone: maskPhone(args.telefone),
          etapa_id: args.etapa_id,
        }
        let outcome = "error"
        try {
          let userId = null
          if (needsClient) {
            const resolved = resolveClientUserId(principal, args.cliente_id)
            if (resolved.erro) {
              outcome = "denied"
              return errorResult(resolved.erro)
            }
            userId = resolved.userId
            log.cliente_id = userId
          }
          if (needsLead && !args.conversation_id && !args.telefone) {
            outcome = "invalid"
            return errorResult("Informe conversation_id ou telefone.")
          }
          const data = await handler(userId, args)
          if (data?.erro) {
            outcome = "rejected"
            return errorResult(data.erro)
          }
          if (data?.followup_id) log.followup_id = data.followup_id
          if (data?.conversation_id || data?.conversationId) log.conversation_id = data.conversation_id || data.conversationId
          outcome = data?.deduplicado ? "deduplicated" : "ok"
          return textResult(data)
        } catch (err) {
          console.error(`[mcp-sdr] ${name}:`, err?.message || err)
          return errorResult("Erro interno ao executar a ferramenta. O servidor não repete escritas automaticamente.")
        } finally {
          auditLog({ ...log, outcome, ms: Date.now() - started })
        }
      },
    )
  }

  register(
    "listar_clientes",
    {
      title: "Listar clientes",
      description:
        "Lista os clientes (contas do CRM da agência) que este token pode acessar, com o nome da empresa e a equipe (nome, e-mail e papel) — use esses nomes/e-mails como responsavel em criar_tarefa_followup.",
      readOnly: true,
      idempotent: true,
      needsClient: false,
      inputSchema: {},
    },
    () => listarClientes(principal),
  )

  register(
    "listar_etapas_e_tags",
    {
      title: "Listar etapas e tags",
      description: "Lista as etapas do funil (Kanban) e as tags do cliente, com IDs. Use antes de filtrar ou mover leads.",
      readOnly: true,
      idempotent: true,
      inputSchema: { cliente_id: clienteIdField },
    },
    (userId) => listarEtapasETagsCliente(userId),
  )

  register(
    "listar_leads",
    {
      title: "Listar leads",
      description:
        "Lista leads (conversas 1:1 do WhatsApp no CRM) do cliente com filtros por etapa, status, tag, data de entrada, data da última mensagem e busca por nome/telefone. Paginação por offset/limite (retorna proximo_offset). Grupos são ignorados.",
      readOnly: true,
      idempotent: true,
      inputSchema: {
        cliente_id: clienteIdField,
        etapa: z.string().trim().min(1).max(60).optional().describe("Nome da etapa do funil (ex.: Qualificando)"),
        etapa_id: idSchema.optional().describe("ID da etapa (alternativa ao nome)"),
        sem_etapa: z.boolean().optional().describe("true = apenas leads sem etapa"),
        status: z
          .enum(["open", "pending", "resolved", "archived"])
          .optional()
          .describe("Status da conversa. Padrão: todos exceto archived"),
        tag: z.string().trim().min(1).max(60).optional().describe("Nome da tag (ex.: QUALIFICADO)"),
        criado_desde: isoDate.optional().describe("Lead criado a partir de (YYYY-MM-DD ou ISO 8601)"),
        criado_ate: isoDate.optional().describe("Lead criado até (YYYY-MM-DD ou ISO 8601)"),
        ultima_mensagem_desde: isoDate.optional().describe("Última mensagem a partir de (YYYY-MM-DD ou ISO 8601)"),
        ultima_mensagem_ate: isoDate.optional().describe("Última mensagem até (YYYY-MM-DD ou ISO 8601)"),
        busca: z.string().trim().min(2).max(80).optional().describe("Busca por nome ou telefone"),
        incluir_arquivados: z.boolean().optional().describe("true = inclui contatos arquivados"),
        ordenar_por: z
          .enum(["ultima_mensagem", "criado"])
          .optional()
          .describe("ultima_mensagem (padrão) ou criado — sempre do mais recente para o mais antigo"),
        offset: z.number().int().min(0).max(100000).optional().describe("Deslocamento da paginação (padrão 0)"),
        limite: z.number().int().min(1).max(100).optional().describe("Itens por página (padrão 25, máx. 100)"),
      },
    },
    (userId, args) => listarLeads(userId, args),
  )

  register(
    "buscar_lead",
    {
      title: "Buscar lead",
      description:
        "Detalhe de um lead por conversation_id ou telefone: nome, telefone, e-mail (quando existir), Instagram, etapa, status, responsável (humano/IA), origem (campanha, anúncio CTWA, clique na LP com UTMs), tags, notas, follow-ups e histórico (atividades do CRM e últimas mensagens).",
      readOnly: true,
      idempotent: true,
      needsLead: true,
      inputSchema: {
        ...leadTargetFields,
        limite_mensagens: z.number().int().min(0).max(50).optional().describe("Últimas N mensagens (padrão 20)"),
        limite_atividades: z.number().int().min(0).max(100).optional().describe("Últimas N atividades (padrão 30)"),
      },
    },
    (userId, args) => buscarLead(userId, args),
  )

  register(
    "atualizar_etapa_lead",
    {
      title: "Atualizar etapa do lead",
      description:
        "Move o lead para outra etapa do funil (por nome ou etapa_id). Tem o mesmo efeito de arrastar o card no Kanban, inclusive disparar as automações de mudança de etapa configuradas pelo cliente. Repetir a chamada com a mesma etapa não altera nada.",
      readOnly: false,
      idempotent: true,
      needsLead: true,
      inputSchema: {
        ...leadTargetFields,
        etapa: z.string().trim().min(1).max(60).optional().describe("Nome da etapa de destino"),
        etapa_id: idSchema.optional().describe("ID da etapa de destino (alternativa ao nome)"),
      },
    },
    (userId, args) => {
      if (!args.etapa && !args.etapa_id) return { erro: "Informe etapa ou etapa_id." }
      return atualizarEtapaLead(userId, args)
    },
  )

  register(
    "adicionar_nota_lead",
    {
      title: "Adicionar nota ao lead",
      description:
        "Acrescenta uma nota/registro de follow-up às notas do contato, com prefixo [Muse data hora]. Não apaga nem substitui notas existentes. Se a última nota já for o mesmo texto, não grava de novo.",
      readOnly: false,
      idempotent: true,
      needsLead: true,
      inputSchema: {
        ...leadTargetFields,
        nota: z.string().trim().min(1).max(1000).describe("Texto da nota (até 1000 caracteres)"),
      },
    },
    (userId, args) => adicionarNotaLead(userId, args),
  )

  register(
    "criar_tarefa_followup",
    {
      title: "Criar tarefa de follow-up",
      description:
        "Cria um lembrete de follow-up no lead (aparece no CRM e notifica a equipe no horário). O CRM não tem campo de responsável no lembrete: o responsável (membro da equipe do cliente) é validado e gravado no texto. Chamada repetida com os mesmos dados não duplica. Não envia mensagem ao lead.",
      readOnly: false,
      idempotent: true,
      needsLead: true,
      inputSchema: {
        ...leadTargetFields,
        quando: z.iso.datetime({ offset: true }).describe("Data/hora ISO 8601 com fuso, no futuro (ex.: 2026-12-08T10:00:00-03:00)"),
        descricao: z.string().trim().min(1).max(400).describe("O que deve ser feito no follow-up"),
        responsavel: z
          .string()
          .trim()
          .min(2)
          .max(120)
          .optional()
          .describe("Nome ou e-mail de um membro da equipe do cliente (veja listar_clientes)"),
      },
    },
    (userId, args) => criarTarefaFollowup(userId, args),
  )

  return server
}

module.exports = { createSdrMcpServer }
