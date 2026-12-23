/** Checklist diário: lista de hoje, equipe, ranking de pontos e tabela de pontos. */
const express = require("express")
const { z } = require("zod")
const { authMiddleware } = require("../lib/auth")
const { requireOrgOwner } = require("../lib/orgScope")
const { dayKeyInSp } = require("../lib/messageMetrics")
const { PONTOS_PADRAO } = require("../lib/checklistRegras")
const { checklistLiberado } = require("../lib/checklistAcesso")
const lib = require("../lib/checklist")

const pontosSchema = z
  .object(Object.fromEntries(Object.keys(PONTOS_PADRAO).map((k) => [k, z.number().int().min(0).max(1000)])))
  .partial()
  .strict()

function createChecklistRouter({ io = null } = {}) {
  const router = express.Router()
  router.use(authMiddleware)
  router.use((req, res, next) =>
    checklistLiberado(req.dataScope?.orgId) ? next() : res.status(403).json({ error: "FORBIDDEN", message: "O Checklist ainda não está disponível para a sua empresa." }),
  )

  const rota = (fn) => async (req, res) => {
    try {
      if (!req.dataScope?.orgId) return res.status(404).json({ error: "NOT_FOUND", message: "Empresa não encontrada." })
      return await fn(req, res)
    } catch (err) {
      console.error("[checklist]", err?.message || err)
      return res.status(500).json({ error: "INTERNAL_ERROR", message: "Não foi possível carregar o checklist agora." })
    }
  }

  const ver = (req, userId) => lib.verLista(io, { orgId: req.dataScope.orgId, userId })

  router.get("/", rota(async (req, res) => {
    const userId = String(req.query.usuario || req.user.sub)
    // userIds do vendedor só tem ele mesmo; o do dono tem a equipe.
    if (!req.dataScope.userIds.includes(userId)) return res.status(404).json({ error: "NOT_FOUND", message: "Vendedor não encontrado." })
    return res.json(await ver(req, userId))
  }))

  router.post("/itens/:id/:acao", rota(async (req, res) => {
    const { id, acao } = req.params
    if (!["feito", "dispensar", "reabrir"].includes(acao)) return res.status(404).json({ error: "NOT_FOUND", message: "Ação não encontrada." })
    const r = await lib.mudarItem(io, { userId: req.user.sub, itemId: id, acao })
    if (r.erro === "NOT_FOUND") return res.status(404).json({ error: r.erro, message: "Esta tarefa não está na sua lista de hoje." })
    if (r.erro) return res.status(409).json({ error: r.erro, message: "O CRM já confirmou esta tarefa." })
    return res.json(await ver(req, req.user.sub))
  }))

  router.get("/equipe", requireOrgOwner, rota(async (req, res) => res.json({ equipe: await lib.verEquipe(req.dataScope.orgId) })))

  router.get("/ranking", rota(async (req, res) => {
    const mes = String(req.query.mes || dayKeyInSp(new Date()).slice(0, 7))
    if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(mes)) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Mês inválido." })
    return res.json({ mes, ranking: await lib.rankingPontos({ orgId: req.dataScope.orgId, mes, actorId: req.user.sub }) })
  }))

  router.get("/pontos", rota(async (req, res) => res.json(await lib.tabelaDePontos(req.dataScope.orgId))))

  router.put("/pontos", requireOrgOwner, rota(async (req, res) => {
    const r = pontosSchema.safeParse(req.body)
    if (!r.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Use pontos inteiros de 0 a 1.000." })
    return res.json(await lib.salvarPontos(req.dataScope.orgId, r.data))
  }))

  return router
}

module.exports = { createChecklistRouter }
