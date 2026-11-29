/**
 * gerar_link_exportacao — arquivo temporário (15 min, uso único).
 * Exclusivo VESTO OFICIAL. Nunca embute dados no corpo da tool.
 */

const fs = require("fs")
const path = require("path")
const os = require("os")
const crypto = require("crypto")
const {
  exportarContatos,
  parseExportFilters,
  resolveExportFilterIds,
} = require("../mcp/tools")
const { assertIgToolAllowed } = require("./mcpInstagramEval")

const TTL_MS = 15 * 60 * 1000
const MAX_ROWS = 50_000

/** @type {Map<string, { filePath: string, expiresAt: number, used: boolean, filename: string, contentType: string, userId: string }>} */
const tokens = new Map()

function publicBaseUrl() {
  return String(process.env.BACKEND_PUBLIC_URL || process.env.PUBLIC_BACKEND_URL || "")
    .trim()
    .replace(/\/+$/, "")
}

function csvEscape(value) {
  const s = value == null ? "" : String(value)
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`
  return s
}

function rowsToCsv(rows) {
  const headers = [
    "nome",
    "telefone",
    "instagram",
    "etapa",
    "tags",
    "origem",
    "campanha",
    "meta_ctwa",
    "meta_fbclid",
    "primeira_msg_em",
    "ultima_msg_do_lead_em",
    "total_msgs",
    "msgs_do_lead",
    "arquivado",
  ]
  const lines = [headers.join(",")]
  for (const r of rows) {
    lines.push(
      [
        r.nome,
        r.telefone,
        r.instagram,
        r.etapa,
        Array.isArray(r.tags) ? r.tags.join("|") : "",
        r.origem,
        r.campanha,
        r.meta_ctwa ? "sim" : "nao",
        r.meta_fbclid,
        r.primeira_msg_em,
        r.ultima_msg_do_lead_em,
        r.total_msgs,
        r.msgs_do_lead,
        r.arquivado ? "sim" : "nao",
      ]
        .map(csvEscape)
        .join(","),
    )
  }
  return Buffer.from(`\uFEFF${lines.join("\n")}`, "utf8")
}

/** SpreadsheetML (.xls) aberto pelo Excel — sem dependência extra. */
function rowsToSpreadsheetMl(rows) {
  const headers = [
    "nome",
    "telefone",
    "instagram",
    "etapa",
    "tags",
    "origem",
    "campanha",
    "meta_ctwa",
    "meta_fbclid",
    "primeira_msg_em",
    "ultima_msg_do_lead_em",
    "total_msgs",
    "msgs_do_lead",
    "arquivado",
  ]
  const esc = (v) =>
    String(v == null ? "" : v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")

  const cell = (v) => {
    const s = v == null ? "" : String(v)
    const num = Number(s)
    if (s !== "" && Number.isFinite(num) && String(num) === s) {
      return `<Cell><Data ss:Type="Number">${esc(s)}</Data></Cell>`
    }
    return `<Cell><Data ss:Type="String">${esc(s)}</Data></Cell>`
  }

  const body = []
  body.push(`<Row>${headers.map((h) => cell(h)).join("")}</Row>`)
  for (const r of rows) {
    body.push(
      `<Row>${[
        r.nome,
        r.telefone,
        r.instagram,
        r.etapa,
        Array.isArray(r.tags) ? r.tags.join("|") : "",
        r.origem,
        r.campanha,
        r.meta_ctwa ? "sim" : "nao",
        r.meta_fbclid,
        r.primeira_msg_em,
        r.ultima_msg_do_lead_em,
        r.total_msgs,
        r.msgs_do_lead,
        r.arquivado ? "sim" : "nao",
      ]
        .map(cell)
        .join("")}</Row>`,
    )
  }

  const xml = `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Worksheet ss:Name="contatos">
  <Table>
${body.join("\n")}
  </Table>
 </Worksheet>
</Workbook>`
  return Buffer.from(xml, "utf8")
}

function purgeExpired() {
  const now = Date.now()
  for (const [token, row] of tokens.entries()) {
    if (row.used || row.expiresAt <= now) {
      fs.promises.unlink(row.filePath).catch(() => {})
      tokens.delete(token)
    }
  }
}

setInterval(purgeExpired, 60_000).unref?.()

async function collectAllExportRows(userId, args) {
  const rows = []
  let offset = 0
  for (;;) {
    const page = await exportarContatos(userId, {
      ...args,
      modo: "lista",
      offset,
      limite: 500,
    })
    if (page?.erro) return page
    const batch = page?.contatos || []
    rows.push(...batch)
    if (!page?.proximo_offset || rows.length >= MAX_ROWS) break
    offset = page.proximo_offset
  }
  return { rows, total: rows.length }
}

async function gerarLinkExportacao(userId, args = {}) {
  const gate = await assertIgToolAllowed(userId)
  if (!gate.ok) return { erro: gate.erro }

  const base = publicBaseUrl()
  if (!base) return { erro: "BACKEND_PUBLIC_URL não configurada." }

  const parsed0 = parseExportFilters(args)
  if (parsed0.erro) return { erro: parsed0.erro }
  const parsed = await resolveExportFilterIds(userId, parsed0)
  if (parsed.erro) return { erro: parsed.erro }

  const formato = String(args.formato || "xlsx").toLowerCase() === "csv" ? "csv" : "xlsx"
  const collected = await collectAllExportRows(userId, {
    ...args,
    incluir_arquivados: parsed.incluirArquivados,
    tag: parsed.tag,
    etapa: parsed.etapa,
  })
  if (collected.erro) return collected

  const buf = formato === "csv" ? rowsToCsv(collected.rows) : rowsToSpreadsheetMl(collected.rows)
  const token = crypto.randomBytes(24).toString("hex")
  const ext = formato === "csv" ? "csv" : "xls"
  const filename = `export-contatos-${new Date().toISOString().slice(0, 10)}.${ext}`
  const filePath = path.join(os.tmpdir(), `vesto-export-${token}.${ext}`)
  await fs.promises.writeFile(filePath, buf)

  const expiresAt = Date.now() + TTL_MS
  tokens.set(token, {
    filePath,
    expiresAt,
    used: false,
    filename,
    contentType:
      formato === "csv"
        ? "text/csv; charset=utf-8"
        : "application/vnd.ms-excel",
    userId,
  })

  return {
    ok: true,
    total: collected.total,
    formato,
    expira_em: new Date(expiresAt).toISOString(),
    uso_unico: true,
    url: `${base}/api/public/export-download/${token}`,
  }
}

function consumeExportDownload(token) {
  purgeExpired()
  const row = tokens.get(String(token || ""))
  if (!row) return { error: "NOT_FOUND", status: 404, message: "Link inválido ou expirado." }
  if (row.used) return { error: "USED", status: 410, message: "Link já utilizado." }
  if (row.expiresAt <= Date.now()) {
    tokens.delete(token)
    fs.promises.unlink(row.filePath).catch(() => {})
    return { error: "EXPIRED", status: 410, message: "Link expirado." }
  }
  row.used = true
  tokens.set(token, row)
  return { ok: true, row }
}

module.exports = {
  gerarLinkExportacao,
  consumeExportDownload,
}
