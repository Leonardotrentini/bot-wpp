/**
 * Gera SQL de seed (stdout) para testar a migração de quadros num banco descartável.
 * NÃO roda contra produção: só imprime SQL. Uso: node scripts/_quadros-seed-sql.js > seed.sql
 * Cenário: 40 contas, etapas com nomes repetidos entre contas, conta sem etapas, contatos sem etapa,
 * duas empresas (dono + equipe), uma conta VESTO OFICIAL.
 */
let seed = 42
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
const pick = (a) => a[Math.floor(rnd() * a.length)]
const q = (v) => (v == null ? "NULL" : `'${String(v).replace(/'/g, "''")}'`)

const NAMES = ["Novo", "Em atendimento", "Negociando", "Fechado", "Qualificando", "Qualificado", "Orçamento", "Venda realizada", "Agendado", "Não agora", "Descarte", "Recepção"]
const out = []
const users = []
for (let i = 0; i < 40; i++) {
  const id = i === 0 ? "u_vesto_oficial" : `u_seed_${String(i).padStart(2, "0")}`
  users.push(id)
  out.push(`INSERT INTO "User"(id,name,email,"passwordHash","updatedAt") VALUES (${q(id)},${q(i === 0 ? "VESTO OFICIAL" : `Conta ${i}`)},${q(`${id}@seed.test`)},'x',now());`)
}
// Empresas: dono u_seed_01 com equipe 02..04; dono u_seed_05 com 06.
out.push(`INSERT INTO "Organization"(id,name,"updatedAt") VALUES ('org_a','Empresa A',now()),('org_b','Empresa B',now());`)
for (const [org, uid, role] of [["org_a", "u_seed_01", "OWNER"], ["org_a", "u_seed_02", "SELLER"], ["org_a", "u_seed_03", "SELLER"], ["org_a", "u_seed_04", "SELLER"], ["org_b", "u_seed_05", "OWNER"], ["org_b", "u_seed_06", "SELLER"]]) {
  out.push(`INSERT INTO "OrganizationMember"(id,"organizationId","userId",role) VALUES (${q(`om_${uid}`)},${q(org)},${q(uid)},${q(role)});`)
}
let stageN = 0
let convN = 0
for (const uid of users) {
  const nStages = uid === "u_seed_39" ? 0 : 3 + Math.floor(rnd() * 7)
  const names = [...NAMES].sort(() => rnd() - 0.5).slice(0, nStages)
  const stageIds = []
  // sortOrder com buracos e fora de ordem de criação, para pegar migração que "renumera".
  names.forEach((name, i) => {
    const id = `st_${String(++stageN).padStart(4, "0")}`
    stageIds.push(id)
    const sortOrder = i * (1 + Math.floor(rnd() * 3))
    out.push(`INSERT INTO "CrmKanbanStage"(id,"userId",name,color,"sortOrder","isDefault","updatedAt") VALUES (${q(id)},${q(uid)},${q(name)},'#64748b',${sortOrder},${i === 0},now());`)
  })
  const nConv = Math.floor(rnd() * 120)
  for (let c = 0; c < nConv; c++) {
    const cid = `ct_${++convN}`
    const jid = `55119${String(convN).padStart(8, "0")}@s.whatsapp.net`
    const st = stageIds.length && rnd() > 0.2 ? pick(stageIds) : null
    out.push(`INSERT INTO "CrmContact"(id,"userId","remoteJid",name,"updatedAt") VALUES (${q(cid)},${q(uid)},${q(jid)},${q(`Lead ${convN}`)},now());`)
    out.push(`INSERT INTO "CrmConversation"(id,"userId","contactId","remoteJid","kanbanStageId","kanbanOrder","updatedAt") VALUES (${q(`cv_${convN}`)},${q(uid)},${q(cid)},${q(jid)},${q(st)},${c},now());`)
  }
}
console.log("BEGIN;\n" + out.join("\n") + "\nCOMMIT;")
