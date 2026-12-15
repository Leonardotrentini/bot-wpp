/**
 * Ferramentas do agente v2: definição (a partir da config) e executor.
 *
 * - Executor real: muda o CRM (tag, etapa, nota, campo, alerta, follow-up, atalho).
 * - Executor simulado (simulador, replay, modo rascunho): só registra a ação, não toca em nada.
 * Toda ação fica em `actions` (vai para o log de atividade / simulador).
 */

const cfgLib = require("./config")
const { searchProducts } = require("./knowledge")
const alerts = require("./alerts")
const { parseLocalDateTime, fmtLocal } = require("./timeutil")
const { fill, baseVars, stageByKey } = require("./prompt")
const rules = require("../handoffRules")

function enumOr(list) {
  return list && list.length ? { type: "string", enum: list } : { type: "string" }
}

/** Definições das ferramentas ligadas na config. */
const atalhos = require("./quickReplies")

function toolDefinitions(config, { quickReplies = [] } = {}) {
  const f = config.ferramentas
  const defs = []
  const stageKeys = config.funil.estagios.map((s) => s.key)
  const gat = cfgLib.gatilhosAtivos(config)
  if (f.add_tag.ativo) {
    defs.push({
      name: "add_tag",
      description: "Adiciona uma tag ao contato.",
      parameters: { type: "object", properties: { tag: enumOr(f.add_tag.permitidas), motivo: { type: "string" } }, required: ["tag"], additionalProperties: false },
    })
  }
  if (f.remove_tag.ativo) {
    defs.push({
      name: "remove_tag",
      description: "Remove uma tag do contato.",
      parameters: { type: "object", properties: { tag: enumOr(f.remove_tag.permitidas) }, required: ["tag"], additionalProperties: false },
    })
  }
  if (f.move_stage.ativo && stageKeys.length) {
    const allowed = f.move_stage.permitidas.length ? stageKeys.filter((k) => f.move_stage.permitidas.includes(k)) : stageKeys
    defs.push({
      name: "move_stage",
      description: "Move o lead para outro estágio do funil quando o critério de saída do estágio atual foi cumprido.",
      parameters: { type: "object", properties: { estagio: { type: "string", enum: allowed }, motivo: { type: "string" } }, required: ["estagio", "motivo"], additionalProperties: false },
    })
  }
  if (f.escalar_humano.ativo && gat.length) {
    defs.push({
      name: "escalar_humano",
      description: gat.every((g) => cfgLib.gatilhoPara(config, g))
        ? "Passa a conversa para um humano conforme um gatilho configurado. Depois disso você para de responder."
        : "Avisa um humano conforme um gatilho configurado. Depois disso você para de responder, exceto nos gatilhos marcados com CONTINUE ATENDENDO.",
      parameters: {
        type: "object",
        properties: {
          gatilho: { type: "string", enum: gat.map((g) => g.key) },
          motivo: { type: "string", description: "Em 1 frase, por que está escalando." },
          resumo: { type: "string", description: "Resumo curto da conversa para o humano (produto, quantidade, cidade, o que falta)." },
          pedido: { type: "string", description: "Pedido em montagem, se houver (produto, cores, grade, quantidade)." },
          cep: { type: "string" },
          ...(gat.some((g) => /\{\{\s*loja\s*\}\}/.test(g.acao.aviso)) ? { loja: { type: "string", description: "Nome da loja ou empresa do lead. Só se ele disse; senão deixe vazio." } } : {}),
          ...rules.parametrosExtras(gat),
        },
        required: ["gatilho", "motivo", "resumo"],
        additionalProperties: false,
      },
    })
  }
  if (f.alertar_responsavel.ativo) {
    defs.push({
      name: "alertar_responsavel",
      description: "Avisa o responsável no WhatsApp sem parar o atendimento (ex.: lead quente, dúvida que só o time responde).",
      parameters: { type: "object", properties: { motivo: { type: "string" }, resumo: { type: "string" }, urgente: { type: "boolean" } }, required: ["motivo", "resumo"], additionalProperties: false },
    })
  }
  if (f.agendar_follow_up.ativo && cfgLib.aceitaMarcos(config)) {
    defs.push({
      name: "agendar_follow_up",
      description: "Agenda um retorno combinado com o lead (ex.: 'me chama sexta', 'volto a falar dia 20'). Data no formato AAAA-MM-DD ou AAAA-MM-DD HH:MM (horário de Brasília).",
      parameters: { type: "object", properties: { data: { type: "string" }, motivo: { type: "string" } }, required: ["data", "motivo"], additionalProperties: false },
    })
  }
  if (f.anotar_contato.ativo) {
    const campos = config.ficha.campos.map((c) => c.key)
    defs.push({
      name: "anotar_contato",
      description: "Registra um dado que o lead informou (ficha) ou uma nota no contato.",
      parameters: {
        type: "object",
        properties: {
          campo: campos.length ? { type: "string", enum: [...campos, "nota"] } : { type: "string" },
          valor: { type: "string" },
          trecho: { type: "string", description: "Para campos da ficha: copie, exatamente, as palavras do lead que comprovam o valor." },
        },
        required: config.ficha.validarTrecho !== false ? ["campo", "valor", "trecho"] : ["campo", "valor"],
        additionalProperties: false,
      },
    })
  }
  if (f.enviar_atalho.ativo && f.enviar_atalho.permitidas.length) {
    const names = [...new Set(quickReplies.filter((q) => atalhos.permitido(f.enviar_atalho.permitidas, q)).map((q) => q.shortcut))]
    if (names.length) {
      defs.push({
        name: "enviar_atalho",
        description: "Envia uma resposta rápida pronta (pode ter foto, vídeo ou documento) cadastrada no CRM.",
        parameters: { type: "object", properties: { atalho: { type: "string", enum: names } }, required: ["atalho"], additionalProperties: false },
      })
    }
  }
  if (f.enviar_link_catalogo.ativo && (config.conhecimento.catalogo.link || config.conhecimento.links.length)) {
    defs.push({
      name: "enviar_link_catalogo",
      description: "Coloca o link do catálogo na resposta (o sistema adiciona o link num balão próprio).",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    })
  }
  if (f.consultar_produto.ativo && (config.conhecimento.produtos || []).length) {
    defs.push({
      name: "consultar_produto",
      description: "Busca produtos na base (nome, cor, tamanho) e devolve preço, faixas por quantidade, cores e tamanhos.",
      parameters: { type: "object", properties: { busca: { type: "string" } }, required: ["busca"], additionalProperties: false },
    })
  }
  return defs
}

/** Mensagem de passagem para humano com variáveis preenchidas. */
function handoffText(config, gatilhoKey, { now = new Date(), lead = {}, dados = {}, collected = null } = {}) {
  const { teamStatus } = require("./timeutil")
  const team = teamStatus(now, config.equipe)
  const g = config.humano.gatilhos.find((x) => x.key === gatilhoKey)
  // O lead já deu o dado que a regra perguntaria: não pergunta de novo.
  const jaInformado = g ? rules.mensagemJaInformado(g, collected) : ""
  if (jaInformado) return fill(jaInformado, { ...baseVars(config), ...dados, nome: lead.nome || "", quando: team.open ? "" : team.quando }).trim()
  // Versão da própria regra para fora do horário: sai no lugar da mensagem inteira.
  const fora = !team.open && String(g?.acao?.mensagemForaHorario || "").trim()
  if (fora) return fill(fora, { ...baseVars(config), nome: lead.nome || "", quando: team.quando }).trim()
  let raw = cfgLib.textoPassagem(config, g || { key: gatilhoKey })
  // Regras novas: o texto "Fora do horário do time" sai mesmo sem {{quando}} na mensagem de passagem.
  if (cfgLib.usaRegrasNovas(config) && raw && !raw.includes("{{quando}}")) raw = `${raw}\n{{quando}}`
  const quando = team.open ? "" : fill(config.mensagens.foraHorario || "", { ...baseVars(config), quando: team.quando })
  return fill(raw, { ...baseVars(config), nome: lead.nome || "", quando }).replace(/\s+$/g, "").trim()
}

/**
 * Executor. ctx = { deps, conversation, contact, agent, config, state, simulate, now, quickReplies, alertSink }
 * Devolve { exec(name,input), actions, effects } — effects: { stop, handoffMessage, extraBalloons, stageKey, marcos, ficha }.
 */
function createExecutor(ctx) {
  const { config, simulate } = ctx
  const actions = []
  const effects = { stop: false, handoffMessage: "", extraBalloons: [], stageKey: null, ficha: {}, marcos: [], escalation: null, tagsAdded: [], tagsRemoved: [], alerts: [] }
  const prisma = ctx.deps?.prisma
  const conv = ctx.conversation
  const now = ctx.now || new Date()

  const record = (name, input, out) => {
    actions.push({ tool: name, input, out, simulated: Boolean(simulate), at: new Date().toISOString() })
    return out
  }

  const real = !simulate && prisma && conv?.id
  const crm = real ? require("./crmOps") : null

  async function exec(name, input = {}) {
    const f = config.ferramentas[name]
    if (!f?.ativo) return record(name, input, { ok: false, error: "Ferramenta desligada." })

    if (name === "add_tag" || name === "remove_tag") {
      const tag = String(input.tag || "").trim()
      if (!tag) return record(name, input, { ok: false, error: "Tag vazia." })
      if (f.permitidas.length && !f.permitidas.some((t) => t.toLowerCase() === tag.toLowerCase())) return record(name, input, { ok: false, error: "Tag não permitida." })
      if (real) await (name === "add_tag" ? crm.addTag(ctx.deps, conv, tag, { agentId: ctx.agent?.id }) : crm.removeTag(ctx.deps, conv, tag))
      ;(name === "add_tag" ? effects.tagsAdded : effects.tagsRemoved).push(tag)
      if (name === "add_tag" && config.convivencia.tagsDesligam.some((t) => t.toLowerCase() === tag.toLowerCase())) {
        effects.stop = true
        // Parou sem avisar ninguém: pelo menos aparece em "Esperando a gente".
        if (real) await crm.openPending(ctx.deps.prisma, { conv, agent: ctx.agent, config, reasonKey: "tag_desliga", reason: `O agente aplicou a tag "${tag}" e parou`, alertIssue: "sem_aviso", now })
      }
      return record(name, input, { ok: true, tag })
    }

    if (name === "move_stage") {
      const st = stageByKey(config, input.estagio)
      if (!st) return record(name, input, { ok: false, error: "Estágio inexistente." })
      if (f.permitidas.length && !f.permitidas.includes(st.key)) return record(name, input, { ok: false, error: "Estágio não permitido." })
      const prev = stageByKey(config, effects.stageKey || ctx.state?.stageKey || config.funil.estagioInicial)
      if (real) await crm.applyStage(ctx.deps, conv, { prev, next: st, agentId: ctx.agent?.id, motivo: input.motivo })
      effects.stageKey = st.key
      const out = { ok: true, estagio: st.key, quemAtua: st.quemAtua }
      if (st.quemAtua !== "agente") {
        effects.stop = true
        if (real && st.quemAtua === "humano") await crm.openPending(ctx.deps.prisma, { conv, agent: ctx.agent, config, reasonKey: `estagio:${st.key}`, reason: `Entrou no estágio "${st.nome}", que é de uma pessoa`, alertIssue: "sem_aviso", now })
        out.aviso = "Estágio de humano: não escreva mais nada."
        effects.escalation = effects.escalation || { gatilho: `estagio:${st.key}`, motivo: input.motivo || `Entrou em ${st.nome}` }
      } else if (st.mensagemEntrada) {
        effects.extraBalloons.push(fill(st.mensagemEntrada, { ...baseVars(config), nome: ctx.lead?.nome || "" }))
      }
      return record(name, input, out)
    }

    if (name === "escalar_humano") {
      const g = cfgLib.gatilhosAtivos(config).find((x) => x.key === input.gatilho)
      if (!g) return record(name, input, { ok: false, error: "Gatilho desconhecido." })
      if (rules.temCondicao(g)) {
        const enviados =
          prisma && conv?.id
            ? (await prisma.crmMessage.findMany({ where: { conversationId: conv.id, fromMe: true }, orderBy: { timestamp: "desc" }, take: 300, select: { body: true } })).map((m) => m.body)
            : ctx.agentTexts || []
        const tags = [...(ctx.lead?.tags || []), ...effects.tagsAdded]
        if (!rules.condicaoCumprida(g, { enviados, tags })) return record(name, input, { ok: false, error: rules.erroCondicao(g) })
      }
      const dados = rules.lerDados(g, input)
      let collected = null
      if (rules.temColeta(g)) {
        const k = g.acao.coletar.chave
        const temOpcoes = rules.nomesOpcoes(g.acao.coletar).length > 0
        collected = (temOpcoes ? rules.valorColetado(g.acao.coletar, dados[k]) || rules.valorColetado(g.acao.coletar, (ctx.leadTexts || []).slice(-1)[0]) : dados[k]) || null
        dados[k] = collected || ""
      }
      const msg = handoffText(config, g.key, { now, lead: ctx.lead, dados, collected })
      const continua = !cfgLib.gatilhoPara(config, g)
      // Um gatilho que continua nunca desfaz a parada pedida por outra ferramenta no mesmo turno.
      effects.stop = cfgLib.usaRegrasNovas(config) ? effects.stop || !continua : g.acao.parar !== false
      if (!continua) effects.handoffMessage = msg
      effects.escalation = { gatilho: g.key, nome: g.nome, motivo: input.motivo, resumo: input.resumo, pedido: input.pedido || "", cep: input.cep || "", alertaTipo: g.acao.alertaTipo || "humano" }
      if (g.acao.estagio) effects.stageKey = g.acao.estagio
      for (const t of g.acao.tags || []) effects.tagsAdded.push(t)
      const esc = real ? await crm.applyEscalation(ctx.deps, { conv, agent: ctx.agent, config, gatilho: g, input, stageKey: g.acao.estagio, lead: ctx.lead, state: ctx.state, dados, collected, leadMessage: msg, since: now }) : null
      if (!real) {
        // Simulador e sugestão: mostra o aviso que sairia.
        effects.escalation.aviso = alerts.ruleAlert(config, g, { lead: ctx.lead, state: { ...ctx.state, stageKey: g.acao.estagio || ctx.state?.stageKey }, lastInbound: (ctx.leadTexts || []).slice(-1)[0] || "", input, dados }).text
        const prev = rules.previsaoLembretes(g, now, config.equipe.timezone)
        if (prev.length) effects.escalation.lembretes = prev
        if (rules.temColeta(g)) effects.escalation.coleta = { dado: g.acao.coletar.nome || g.acao.coletar.chave, valor: collected }
      }
      if (continua) {
        if (esc?.repetido) {
          return record(name, input, { ok: true, stop: false, mensagem: "O responsável já foi avisado disso nesta conversa. Continue atendendo normalmente, sem repetir o aviso." })
        }
        // O agente segue atendendo: a mensagem de passagem sai junto da resposta dele.
        if (msg && !effects.extraBalloons.includes(msg)) effects.extraBalloons.push(msg)
      }
      if (continua) return record(name, input, { ok: true, stop: effects.stop, mensagem: `Responsável avisado. Você CONTINUA atendendo: responda o lead normalmente.${msg ? " A mensagem de passagem sai junto, não a repita." : ""}` })
      return record(name, input, { ok: true, stop: effects.stop, mensagem: msg ? "A mensagem de passagem será enviada pelo sistema." : "Sem mensagem de passagem." })
    }

    if (name === "alertar_responsavel") {
      const alert = { tipo: input.urgente ? "humano" : "humano", motivo: input.motivo, resumo: input.resumo, urgente: Boolean(input.urgente) }
      effects.alerts.push(alert)
      if (real) await crm.sendAlert(ctx.deps, { conv, agent: ctx.agent, config, alert, lead: ctx.lead, state: ctx.state })
      return record(name, input, { ok: true })
    }

    if (name === "agendar_follow_up") {
      if (!cfgLib.aceitaMarcos(config)) return record(name, input, { ok: false, error: "Datas combinadas desligadas no painel." })
      const when = parseLocalDateTime(input.data, config.equipe.timezone)
      if (!when || when.getTime() < now.getTime() - 60000) return record(name, input, { ok: false, error: "Data inválida ou no passado." })
      const maxDias = Number(config.followUp.marcos.maxDias || 60)
      if (when.getTime() - now.getTime() > maxDias * 86400000) return record(name, input, { ok: false, error: `No máximo ${maxDias} dias.` })
      const marco = { data: input.data, at: when.toISOString(), motivo: String(input.motivo || "").slice(0, 200) }
      effects.marcos.push(marco)
      if (real) await require("./followup").scheduleMilestone(ctx.deps, { conv, agent: ctx.agent, config, marco })
      return record(name, input, { ok: true, quando: fmtLocal(when, config.equipe.timezone) })
    }

    if (name === "anotar_contato") {
      const campo = String(input.campo || "nota")
      const valor = String(input.valor || "").slice(0, 500)
      if (campo !== "nota" && config.ficha.validarTrecho !== false && Array.isArray(ctx.leadTexts)) {
        // Anti-invenção: o trecho citado tem que existir nas mensagens do lead.
        const trecho = normText(input.trecho)
        const all = normText(ctx.leadTexts.join("\n"))
        if (trecho.length < 2 || !all.includes(trecho)) {
          return record(name, input, { ok: false, error: "Trecho não encontrado nas mensagens do lead. Só anote o que ele disse; se não disse, pergunte." })
        }
      }
      if (campo !== "nota") effects.ficha[campo] = valor
      if (real) await crm.annotate(ctx.deps, conv, { campo, valor, config })
      return record(name, input, { ok: true })
    }

    if (name === "enviar_atalho") {
      const { qr, error } = atalhos.escolher(ctx.quickReplies, f.permitidas, input.atalho)
      if (!qr) return record(name, input, { ok: false, error })
      effects.quickReply = qr.id
      return record(name, input, { ok: true, aviso: "O atalho será enviado depois da sua mensagem." })
    }

    if (name === "enviar_link_catalogo") {
      const link = config.conhecimento.catalogo.link || config.conhecimento.links[0]?.url
      if (link && !effects.extraBalloons.includes(link)) effects.extraBalloons.push(link)
      return record(name, input, { ok: true, link })
    }

    if (name === "consultar_produto") {
      const found = searchProducts(config, input.busca)
      return record(name, input, { ok: true, produtos: found, total: found.length })
    }

    return record(name, input, { ok: false, error: "Ferramenta desconhecida." })
  }

  return {
    exec,
    actions,
    effects,
    /** Mensagens do lead desta conversa (para validar a ficha). */
    setLeadTexts(texts) {
      ctx.leadTexts = (texts || []).map((t) => String(t || ""))
    },
    /** O que nós já mandamos (condição prévia das regras, no simulador). */
    setAgentTexts(texts) {
      ctx.agentTexts = (texts || []).map((t) => String(t || ""))
    },
  }
}

function normText(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9@.,/ -]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

module.exports = { toolDefinitions, createExecutor, handoffText, TOOL_NAMES: cfgLib.TOOL_NAMES }
