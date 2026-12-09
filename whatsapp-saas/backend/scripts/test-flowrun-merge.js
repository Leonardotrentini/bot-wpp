/** Teste local: mesclar contatos não quebra com execuções de fluxo repetidas (crmFlowRun @@unique). */
const { createDb } = require("./lib/fakePrismaSdr")
const { moveFlowRunsAvoidingDupes } = require("../src/lib/crmContactMerge")
let pass = 0, fail = 0
const ok = (c, l) => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"} ${l}`) }
;(async () => {
  const db = createDb()
  const runs = db.t("crmFlowRun")
  runs.push({ id: "t1", flowId: "F1", conversationId: "T", triggerKey: "msg:1" })
  runs.push({ id: "s1", flowId: "F1", conversationId: "S", triggerKey: "msg:1" }) // colide com t1
  runs.push({ id: "s2", flowId: "F1", conversationId: "S", triggerKey: "msg:2" })
  runs.push({ id: "s3", flowId: "F2", conversationId: "S", triggerKey: null })
  const out = await moveFlowRunsAvoidingDupes(db.prisma, { sourceConversationId: "S", targetConversationId: "T", toUserId: "U" })
  ok(out.droppedDupes === 1 && out.moved === 2, `1 repetida descartada, 2 movidas (${JSON.stringify(out)})`)
  const after = db.t("crmFlowRun")
  const keys = after.filter((r) => r.conversationId === "T").map((r) => `${r.flowId}|${r.triggerKey}`)
  ok(new Set(keys).size === keys.length, "nenhuma chave (fluxo, conversa, triggerKey) repetida na principal")
  ok(!after.some((r) => r.conversationId === "S"), "nada sobra na conversa duplicada")
  console.log(`\n${pass} passaram, ${fail} falharam`); process.exit(fail ? 1 : 0)
})()
