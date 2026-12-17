/**
 * "Testar" do painel do SDR: simula a resposta do SDR para uma conversa inventada.
 *
 * Garantias:
 *  - Banco em memória (FakePrisma): nenhuma leitura ou escrita chega ao banco real.
 *  - Ferramentas simuladas: nada é enviado (WhatsApp, Raul, Leo, Google, Meta). O resultado lista
 *    o que o SDR TERIA feito.
 *  - Configuração de rascunho isolada (AsyncLocalStorage): não afeta respostas reais em paralelo.
 *  - Usa o modelo de verdade (mesma chamada do SDR), então custa tokens.
 */

const settings = require("./crmAiSdrSettings")
function maskPhone(p) {
  const d = String(p || "").replace(/\D/g, "")
  return d.length <= 4 ? d : `${"•".repeat(d.length - 4)}${d.slice(-4)}`
}

const SIM_USER = "sim-user"
const SIM_CONV = "sim-conversation"
const SIM_CONTACT = "sim-contact"

/** Prisma falso: responde a partir dos dados da simulação; escrita vira registro em memória. */
function createFakePrisma(state) {
  const writes = []
  const match = (row, where = {}) =>
    Object.entries(where).every(([k, v]) => {
      if (v === undefined) return true
      if (v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date)) return true // filtros compostos: ignora
      return row[k] === v
    })
  const orderTake = (rows, args = {}) => {
    let out = rows.slice()
    const ob = Array.isArray(args.orderBy) ? args.orderBy[0] : args.orderBy
    if (ob && typeof ob === "object") {
      const [field, dir] = Object.entries(ob)[0] || []
      if (field) out.sort((a, b) => (a[field] > b[field] ? 1 : -1) * (dir === "desc" ? -1 : 1))
    }
    if (args.take) out = out.slice(0, args.take)
    return out
  }
  const tables = {
    crmMessage: () => state.messages,
    crmContact: () => [state.contact],
    crmContactTag: () => state.tags,
    crmConversation: () => [state.conversation],
    crmKanbanStage: () => (state.stage ? [state.stage] : []),
  }
  const writeOp = (model, op) => async (args) => {
    writes.push({ model, op, data: args?.data ? Object.keys(args.data) : null })
    if (model === "crmContact" && op === "update" && args?.data?.customFields) {
      state.contact.customFields = args.data.customFields
    }
    return { id: `sim-${model}-${writes.length}`, ...(args?.data || args?.create || {}) }
  }
  const model = (name) =>
    new Proxy(
      {},
      {
        get(_t, op) {
          if (["create", "update", "upsert", "delete", "deleteMany", "updateMany", "createMany"].includes(op)) {
            return writeOp(name, op)
          }
          const rows = tables[name] ? tables[name]() : []
          if (op === "findMany") return async (args = {}) => orderTake(rows.filter((r) => match(r, args.where)), args)
          if (op === "findFirst") return async (args = {}) => orderTake(rows.filter((r) => match(r, args.where)), args)[0] || null
          if (op === "findUnique") return async (args = {}) => rows.find((r) => match(r, args.where)) || null
          if (op === "count") return async (args = {}) => rows.filter((r) => match(r, args.where)).length
          if (op === "aggregate" || op === "groupBy") return async () => ({})
          return undefined
        },
      },
    )
  const prisma = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === "__writes") return writes
        if (prop === "$transaction") return async (x) => (Array.isArray(x) ? Promise.all(x) : x(prisma))
        if (prop === "$queryRaw" || prop === "$executeRaw" || prop === "$queryRawUnsafe") return async () => []
        if (prop === "then") return undefined
        if (prop === "crmAiSdrConfigVersion") return undefined
        if (typeof prop === "string" && /^[a-z]/.test(prop)) return model(prop)
        return undefined
      },
    },
  )
  return prisma
}

/** Horários de exemplo para horarios_livres (sem consultar o Google). */
function exampleSlots() {
  try {
    const cal = require("./crmAiGoogleCalendar")
    const cands = (cal.buildCandidates ? cal.buildCandidates({}) : []).filter((c) => c.preferred)
    const fmt = (d) => cal.formatSlotLabel(new Date(d))
    const picked = []
    for (const c of cands) {
      const day = new Date(c.start).toDateString()
      if (picked.some((p) => new Date(p.start).toDateString() === day)) continue
      picked.push(c)
      if (picked.length === 2) break
    }
    if (picked.length === 2) {
      return picked.map((c, i) => ({
        labelSp: fmt(c.start),
        startAt: new Date(c.start).toISOString(),
        endAt: new Date(c.end).toISOString(),
        holdId: `sim-hold-${i + 1}`,
      }))
    }
  } catch {
    /* usa o fixo */
  }
  return [
    { labelSp: "segunda às 10:00", startAt: null, endAt: null, holdId: "sim-hold-1" },
    { labelSp: "terça às 10:00", startAt: null, endAt: null, holdId: "sim-hold-2" },
  ]
}

/** Pedido do lead (dia/hora/período) sem consultar o Google: considera tudo livre. */
function exampleRequestedSlots(cal, request) {
  if (cal.requestOutsideAgenda(request)) return { ok: false, foraDaAgenda: true, slots: [] }
  const cands = cal.requestCandidates(request)
  const same = request.mins != null ? cands.filter((c) => cal.formatSlotLabel(c.start).includes(`${String(Math.floor(request.mins / 60)).padStart(2, "0")}:${String(request.mins % 60).padStart(2, "0")}`)) : []
  const picked = same.length ? same.slice(0, request.day ? 1 : 2) : cal.pickSlots(cands, 2)
  if (!picked.length) return { ok: false, semHorario: true, slots: [] }
  return {
    ok: true,
    exact: same.length > 0,
    slots: picked.map((c, i) => ({ labelSp: cal.formatSlotLabel(c.start), startAt: c.start.toISOString(), endAt: c.end.toISOString(), holdId: `sim-hold-${i + 1}` })),
  }
}

/** Ferramentas simuladas: devolvem o mesmo formato das reais, sem efeito nenhum. */
function createToolSimulator(state) {
  const actions = []
  const s = () => settings.get()
  // Textos e regras vêm das MESMAS funções do atendimento real: o "Testar" não tem versão própria.
  const { toolLeadMessage, leadAcceptedCall, readPauseArgs, slotRequestError, RAUL_NOT_CONFIRMED } = require("./crmAiSdrTools")
  async function executeTool(name, args = {}) {
    /** fx = o efeito em dados (avisa, tags, etapa), para os cenários salvos conferirem. */
    const rec = (what, extra = {}, fx = {}) => {
      actions.push({ tool: name, what, args: Object.keys(args || {}), fx })
      return { ok: true, simulated: true, ...extra }
    }
    switch (name) {
      case "interesse_consultoria":
        rec("Avisaria o Leo (💼 interesse consultoria), aplicaria ATENDIMENTO HUMANO, moveria para Consultoria (downsell) e pararia o SDR", {}, {
          avisa: true,
          tags: ["ATENDIMENTO HUMANO"],
          etapa: "Consultoria (downsell)",
        })
        return {
          ok: true,
          simulated: true,
          handoff: true,
          leadMessage: toolLeadMessage(name),
        }
      case "acionar_regra": {
        const rules = require("./crmAiSdrRules")
        const plan = rules.planRule({
          args,
          enviados: state.messages.filter((m) => m.fromMe).map((m) => m.body),
          fraseLead: state.messages.filter((m) => !m.fromMe).pop()?.body || "",
          link: "(link da conversa)",
          lead: { nome: state.contact?.name || "", telefone: "", etapa: state.stage?.name || "", tags: (state.tags || []).map((t) => t.tag?.name) },
        })
        if (!plan.ok) {
          rec(`Regra "${plan.regra?.nome || args.regra}" recusada: ${plan.error}`)
          return { ok: false, simulated: true, error: plan.error }
        }
        const { acao } = plan.regra
        const faria = [
          `Regra "${plan.regra.nome}" acionada`,
          [...acao.tags, ...(acao.parar ? ["ATENDIMENTO HUMANO"] : [])].length ? `aplicaria ${[...new Set([...acao.tags, ...(acao.parar ? ["ATENDIMENTO HUMANO"] : [])])].join(", ")}` : null,
          acao.etapaNome ? `moveria para ${acao.etapaNome}` : null,
          acao.coletar.ativo ? (plan.collected ? `${acao.coletar.nome || acao.coletar.chave}: ${plan.collected}` : `pararia e esperaria só: ${acao.coletar.nome || acao.coletar.chave}`) : acao.parar ? "pararia o SDR" : "continuaria atendendo",
          plan.lembretes.length ? `lembretes em ${plan.lembretes.join(" e ")}` : null,
        ].filter(Boolean)
        rec(`${faria.join(" · ")}\nAviso ao responsável:\n${plan.aviso}`, {}, {
          avisa: true,
          tags: [...acao.tags, ...(acao.parar ? ["ATENDIMENTO HUMANO"] : [])],
          etapa: acao.etapaNome || null,
        })
        return { ...rules.toolResult(plan), simulated: true }
      }
      case "ver_conversa": {
        rec("Releria a conversa")
        const limit = Math.min(40, Number(args.limit) || 40)
        return {
          ok: true,
          simulated: true,
          messages: state.messages.slice(-limit).map((m) => ({ id: m.id, fromMe: m.fromMe, type: m.type, body: m.body, timestamp: m.timestamp })),
        }
      }
      case "escalar_humano":
        rec(`Avisaria o Leo (⚠️ SDR escalou: ${String(args.reason || "").slice(0, 80)}), aplicaria ATENDIMENTO HUMANO e pararia o SDR`, {}, { avisa: true, tags: ["ATENDIMENTO HUMANO"] })
        return { ok: true, simulated: true, handoff: true, reason: args.reason || "" }
      case "avisar_leo":
        return rec(`Avisaria o Leo: ${String(args.message || args.text || args.reason || "").slice(0, 120)}`, {}, { avisa: true })
      case "add_tag":
        return rec(`Aplicaria a tag ${args.tagName || args.tag || "?"}`, {}, { tags: [String(args.tagName || args.tag || "")] })
      case "remove_tag":
        return rec(`Removeria a tag ${args.tagName || args.tag || "?"}`)
      case "move_stage":
        return rec(`Moveria para a etapa ${args.stageName || args.stage || "?"}`, {}, { etapa: String(args.stageName || args.stage || "") })
      case "anotar_contato":
        return rec(`Anotaria no contato: ${String(args.note || "").slice(0, 120)}`)
      case "pausar_followup": {
        const pause = readPauseArgs(args)
        if (!pause.ok) return { ...pause, simulated: true }
        return rec(pause.ate ? `Pausaria os follow-ups até ${pause.ate}` : "Tiraria a pausa dos follow-ups", { pausadoAte: pause.ate })
      }
      case "horarios_livres": {
        const cal = require("./crmAiGoogleCalendar")
        const request = cal.readSlotRequest(args)
        if (request.day || request.mins != null || request.period) {
          const out = exampleRequestedSlots(cal, request)
          if (!out.ok) {
            rec("Não acharia horário para o pedido do lead")
            return { ...out, simulated: true, error: slotRequestError(out) }
          }
          rec(`Ofereceria ${out.slots.map((x) => x.labelSp).join(" ou ")} (pedido do lead; Google não consultado)`)
          return { ...out, simulated: true }
        }
        const slots = exampleSlots()
        rec(`Ofereceria ${slots.map((x) => x.labelSp).join(" ou ")} (horários de exemplo, Google não consultado)`)
        return { ok: true, simulated: true, slots }
      }
      case "criar_evento_call":
      case "remarcar_evento_call":
        rec("Criaria o evento no Google Agenda com link do Meet (não criado)", {}, { etapa: "Agendado" })
        return { ok: true, simulated: true, meetLink: "https://meet.google.com/sim-ula-cao", startAt: args.startAt || null }
      case "pedir_agendamento_manual":
        rec("Pediria agendamento manual ao Leo", {}, { avisa: true })
        return { ok: true, simulated: true, manualMode: true, handoff: false, leadMessage: toolLeadMessage(name) }
      case "enviar_pacote_raul": {
        const lastLead = [...state.messages].filter((m) => !m.fromMe).sort((a, b) => (a.timestamp > b.timestamp ? 1 : -1)).pop()
        if (!leadAcceptedCall(lastLead?.body, args)) return { ...RAUL_NOT_CONFIRMED }
        return rec(`Enviaria o pacote ao Raul (${maskPhone(s()["raul.telefone"])}), aplicaria PASSADO PRO RAUL e moveria para Agendando`, {}, { avisa: true, tags: ["PASSADO PRO RAUL"], etapa: "Agendando" })
      }
      default:
        return { ok: false, simulated: true, error: `Ferramenta ${name} indisponível na simulação.` }
    }
  }
  return { executeTool, actions }
}

/**
 * @param {object} opts
 * @param {Array<{from:'lead'|'sdr', text:string}>} opts.messages — conversa inventada (última costuma ser do lead)
 * @param {object} [opts.overrides] — rascunho completo de campos alterados (ainda não salvos)
 * @param {string} [opts.leadName]
 * @param {string} [opts.stage]
 * @param {string[]} [opts.tags]
 */
async function simulateSdrReply({ messages = [], overrides = null, leadName = "Lead Teste", stage = "Qualificando", tags = [] } = {}) {
  const clean = (messages || [])
    .map((m) => ({ from: m?.from === "sdr" ? "sdr" : "lead", text: String(m?.text || "").trim().slice(0, 2000) }))
    .filter((m) => m.text)
    .slice(-40)
  if (!clean.some((m) => m.from === "lead")) {
    const err = new Error("A conversa de teste precisa de pelo menos uma mensagem do lead.")
    err.code = "VALIDATION"
    throw err
  }
  const t0 = Date.now() - clean.length * 60_000
  const state = {
    messages: clean.map((m, i) => ({
      id: `sim-msg-${i + 1}`,
      conversationId: SIM_CONV,
      fromMe: m.from === "sdr",
      source: m.from === "sdr" ? "ai_sdr" : null,
      body: m.text,
      type: "text",
      mediaMime: null,
      timestamp: new Date(t0 + i * 60_000),
    })),
    contact: { id: SIM_CONTACT, name: String(leadName || "").slice(0, 60), pushName: null, phone: "", notes: "", customFields: {} },
    tags: (tags || []).map((name, i) => ({ contactId: SIM_CONTACT, tagId: `t${i}`, tag: { id: `t${i}`, name: String(name) } })),
    stage: stage ? { id: "sim-stage", name: String(stage) } : null,
  }
  state.conversation = {
    id: SIM_CONV,
    userId: SIM_USER,
    contactId: SIM_CONTACT,
    remoteJid: "simulacao@s.whatsapp.net",
    kanbanStageId: state.stage ? state.stage.id : null,
    contact: { ...state.contact, tags: state.tags },
    createdAt: new Date(t0),
  }

  const prisma = createFakePrisma(state)
  const sim = createToolSimulator(state)
  const deps = {
    prisma,
    io: null,
    sendText: async () => {
      throw new Error("envio bloqueado na simulação")
    },
  }
  const { composeSdrReply } = require("./crmAiSdrVesto")
  const draft = overrides ? settings.validateOverrides(overrides) : { ok: true, overrides: settings.currentOverrides() }
  if (!draft.ok) {
    const err = new Error(draft.errors.join(" · "))
    err.code = "VALIDATION"
    throw err
  }
  const started = Date.now()
  const out = await settings.runWith(draft.overrides, () =>
    state.stage && settings.tagMatches("onde.etapasNaoResponde", state.stage.name)
      ? { empty: true, reason: `etapa "${state.stage.name}": o SDR não responde` }
      : composeSdrReply(deps, state.conversation, { simulate: { executeTool: sim.executeTool } }),
  )
  const cf = state.contact.customFields || {}
  return {
    ok: true,
    simulated: true,
    sent: false,
    balloons: out?.balloons || [],
    handoff: Boolean(out?.handoff),
    empty: Boolean(out?.empty),
    reason: out?.reason || null,
    openingPhase: out?.openingPhase || null,
    model: out?.model || null,
    costUsd: out?.costUsd ?? null,
    revenue: cf.faturamento_mensal ? { valor: Number(cf.faturamento_mensal), faixa: cf.faturamento_faixa || null } : null,
    actions: sim.actions,
    toolsCalled: (out?.toolResults || []).map((t) => t.name),
    ms: Date.now() - started,
    usedDraft: Boolean(overrides),
    inactiveFields: settings.inactiveFields(settings.effectiveFrom(draft.overrides)),
  }
}

module.exports = { simulateSdrReply, createFakePrisma, createToolSimulator }
