/**
 * "Esperando a gente": leads aguardando uma pessoa e avisos internos que não chegaram.
 * Cada um vê só as contas do próprio escopo. Nada aqui escreve para o lead.
 */

const pending = require("../lib/humanPending")
const { KIND_ALERT, STATUS } = require("../lib/alertRetry")

function mountWaitingRoutes(router, { prisma, scopeWhere, canMutate }) {
  const erro = (res, err) => {
    console.warn("[esperando]", err?.message || err)
    return res.status(500).json({ error: "WAITING_ERROR", message: "Não foi possível carregar quem está esperando." })
  }

  router.get("/waiting", async (req, res) => {
    try {
      return res.json(await pending.overview(prisma, scopeWhere(req)))
    } catch (err) {
      return erro(res, err)
    }
  })

  router.post("/waiting/:id/close", async (req, res) => {
    try {
      const row = await prisma.crmHumanPending.findFirst({ where: { id: req.params.id, ...scopeWhere(req) } })
      if (!row) return res.status(404).json({ error: "NOT_FOUND", message: "Pendência não encontrada." })
      if (!canMutate(req, row.userId)) return res.status(403).json({ error: "FORBIDDEN", message: "Somente o vendedor responsável pode encerrar." })
      // Já fechada por outra pessoa: o resultado é o mesmo.
      await pending.closeManually(prisma, { id: row.id, ...scopeWhere(req) }, req.user.sub)
      return res.json({ ok: true })
    } catch (err) {
      return erro(res, err)
    }
  })

  /** acao: "retry" manda de novo ao responsável; "dismiss" tira da lista. Só o dono da empresa. */
  router.post("/waiting/alerts/:id/:acao", async (req, res) => {
    const { acao } = req.params
    if (!["retry", "dismiss"].includes(acao)) return res.status(404).json({ error: "NOT_FOUND" })
    if (!req.dataScope?.isOwner) return res.status(403).json({ error: "FORBIDDEN", message: "Só o dono da empresa trata os avisos." })
    try {
      const where = { id: req.params.id, ...scopeWhere(req), kind: KIND_ALERT }
      const row = await prisma.crmDelivery.findFirst({ where })
      if (!row) return res.status(404).json({ error: "NOT_FOUND", message: "Aviso não encontrado." })
      if (acao === "dismiss") {
        const out = await prisma.crmDelivery.updateMany({ where: { ...where, status: { in: [STATUS.wait, STATUS.failed] } }, data: { status: STATUS.cancelled } })
        return res.json({ ok: Boolean(out.count) })
      }
      let meta = {}
      try {
        meta = JSON.parse(row.body || "{}") || {}
      } catch {
        /* corpo ilegível: segue sem o contador */
      }
      const out = await prisma.crmDelivery.updateMany({
        where: { ...where, status: { in: [STATUS.wait, STATUS.failed] } },
        data: { status: STATUS.wait, scheduledAt: new Date(), body: JSON.stringify({ ...meta, tentativas: 0 }) },
      })
      return res.json({ ok: Boolean(out.count) })
    } catch (err) {
      return erro(res, err)
    }
  })
}

module.exports = { mountWaitingRoutes }
