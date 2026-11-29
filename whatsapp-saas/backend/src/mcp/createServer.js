const { z } = require("zod")
const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js")
const {
  buscarContatos,
  verConversa,
  resumoFunil,
  listarEtapasETags,
} = require("./tools")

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

function createCrmMcpServer(userId) {
  const server = new McpServer({
    name: "vesto-crm",
    version: "1.0.0",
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
    "ver_conversa",
    {
      title: "Ver conversa",
      description:
        "Retorna dados do contato e histórico de mensagens em ordem cronológica. Informe conversation_id OU telefone. Parâmetros opcionais: desde (ISO) e limite. Mídia aparece como [audio]/[imagem]/etc.",
      inputSchema: {
        conversation_id: z.string().optional().describe("ID da conversa no CRM"),
        telefone: z.string().optional().describe("Telefone do contato (com ou sem máscara)"),
        desde: z.string().optional().describe("Data ISO — só mensagens a partir desta data"),
        limite: z.number().int().positive().max(100).optional().describe("Máximo de mensagens (padrão 50)"),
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

  return server
}

module.exports = { createCrmMcpServer }
