/**
 * ver_midia (somente leitura): devolve imagem/PDF de uma mensagem como conteúdo de imagem MCP.
 * PDF → 1ª página renderizada (pdfjs-dist + @napi-rs/canvas) + texto extraído.
 * A mídia recebida não fica salva no CRM: é baixada sob demanda via Evolution (mesmo caminho
 * da inbox), então exige WhatsApp da conta conectado e mídia ainda disponível no WhatsApp.
 */

const { getPrismaReadonly } = require("../../lib/prismaReadonly")
const { normalizeMessageMediaKind } = require("../../lib/crmCore")
const { formatSp } = require("./mask")

const MAX_IMAGE_BYTES = 3.5 * 1024 * 1024
const MAX_TEXT_CHARS = 8000
const PDF_TARGET_WIDTH = 1400
const IMAGE_MAX_SIDE = 1800

let pdfjsPromise = null
function loadPdfjs() {
  // pdfjs-dist (Apache-2.0) + @napi-rs/canvas (MIT): sem dependência AGPL.
  if (!pdfjsPromise) pdfjsPromise = import("pdfjs-dist/legacy/build/pdf.mjs")
  return pdfjsPromise
}

function authorOf(msg) {
  if (!msg.fromMe) return "lead"
  return msg.sentBySource && msg.sentBySource !== "lead" ? `atendente (${msg.sentBySource})` : "atendente"
}

async function downloadMessageMedia(db, msg) {
  const {
    readStoredMessageMedia,
    ensureMessageRaw,
    extractMediaBase64Payload,
  } = require("../../lib/crmMedia")
  const stored = readStoredMessageMedia(msg)
  if (stored?.base64) return { base64: stored.base64, mimetype: stored.mimetype }

  const conn = await db.whatsAppConnection.findUnique({ where: { userId: msg.userId } }).catch(() => null)
  if (!conn?.instanceName) throw new Error("Conta sem instância WhatsApp — não dá para baixar a mídia.")
  // db readonly: se o raw precisar ser re-buscado, a regravação do ponteiro falha em silêncio.
  const raw = await ensureMessageRaw({ prisma: db }, msg)
  if (!raw) throw new Error("Mídia indisponível para esta mensagem (sem payload).")
  const { getBase64FromMediaMessage } = require("../../lib/evolution")
  const resp = await getBase64FromMediaMessage(conn.instanceName, raw)
  const media = extractMediaBase64Payload(resp)
  if (!media?.base64) throw new Error("Não foi possível baixar a mídia (pode ter expirado no WhatsApp).")
  return media
}

/** Reduz imagem grande (ou converte formato não suportado) para JPEG. */
async function shrinkImage(buf) {
  const { loadImage, createCanvas } = require("@napi-rs/canvas")
  const img = await loadImage(buf)
  const side = Math.max(img.width, img.height) || 1
  const scale = Math.min(1, IMAGE_MAX_SIDE / side)
  const canvas = createCanvas(Math.max(1, Math.round(img.width * scale)), Math.max(1, Math.round(img.height * scale)))
  canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height)
  return canvas.encode("jpeg", 80)
}

async function renderPdf(buf) {
  const pdfjs = await loadPdfjs()
  const { createCanvas } = require("@napi-rs/canvas")
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(buf),
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
  }).promise
  try {
    const pages = doc.numPages
    const page = await doc.getPage(1)
    const base = page.getViewport({ scale: 1 })
    let scale = Math.min(4, Math.max(1, PDF_TARGET_WIDTH / Math.max(1, base.width)))
    const draw = async (sc) => {
      const vp = page.getViewport({ scale: sc })
      const canvas = createCanvas(Math.ceil(vp.width), Math.ceil(vp.height))
      const ctx = canvas.getContext("2d")
      ctx.fillStyle = "#ffffff"
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      await page.render({ canvasContext: ctx, viewport: vp }).promise
      return canvas.encode("png")
    }
    let png = await draw(scale)
    if (png.length > MAX_IMAGE_BYTES) {
      scale /= 2
      png = await draw(scale)
    }
    let text = ""
    for (let i = 1; i <= pages && text.length < MAX_TEXT_CHARS; i += 1) {
      try {
        const tc = await (await doc.getPage(i)).getTextContent()
        text += `${tc.items.map((it) => it.str + (it.hasEOL ? "\n" : " ")).join("")}\n`
      } catch {
        /* página sem texto */
      }
    }
    if (!text.trim()) {
      try {
        const pdfParse = require("pdf-parse")
        text = (await pdfParse(buf)).text || ""
      } catch {
        /* sem texto */
      }
    }
    return { png: Buffer.from(png), pages, text: text.replace(/[ \t]+\n/g, "\n").trim().slice(0, MAX_TEXT_CHARS) }
  } finally {
    await doc.destroy().catch(() => {})
  }
}

/**
 * Retorna { meta, image?: {data, mimeType} } — o servidor MCP monta o content.
 */
async function verMidiaCore({ accountId, args = {}, db: dbIn } = {}) {
  const db = dbIn || getPrismaReadonly()
  const id = String(args.message_id || "").trim()
  if (!id) return { meta: { erro: "message_id é obrigatório." } }
  let msg = await db.crmMessage.findFirst({ where: { id, userId: accountId } })
  if (!msg) msg = await db.crmMessage.findFirst({ where: { messageId: id, userId: accountId } })
  if (!msg) return { meta: { erro: "Mensagem não encontrada nesta conta." } }

  const kind = normalizeMessageMediaKind(msg.type)
  const baseMeta = {
    message_id: msg.id,
    conversation_id: msg.conversationId,
    enviado_por: authorOf(msg),
    horario: formatSp(msg.timestamp),
    horario_iso: msg.timestamp?.toISOString?.() || null,
    tipo: kind || msg.type,
    legenda: msg.body ? String(msg.body).slice(0, 1000) : null,
  }
  if (kind !== "image" && kind !== "document") {
    return { meta: { ...baseMeta, erro: "Mensagem não é imagem nem documento." } }
  }

  let media
  try {
    media = await downloadMessageMedia(db, msg)
  } catch (err) {
    return { meta: { ...baseMeta, erro: String(err?.message || err).slice(0, 300) } }
  }
  const mime = String(media.mimetype || msg.mediaMime || "application/octet-stream").split(";")[0].trim().toLowerCase()
  const buf = Buffer.from(media.base64, "base64")

  if (mime === "application/pdf") {
    try {
      const { png, pages, text } = await renderPdf(buf)
      return {
        meta: { ...baseMeta, mime, paginas: pages, pagina_renderizada: 1, texto_extraido: text || null },
        image: { data: png.toString("base64"), mimeType: "image/png" },
      }
    } catch (err) {
      return { meta: { ...baseMeta, mime, erro: `Falha ao renderizar PDF: ${String(err?.message || err).slice(0, 200)}` } }
    }
  }

  if (mime.startsWith("image/")) {
    let data = buf
    let outMime = mime === "image/jpg" ? "image/jpeg" : mime
    const supported = ["image/jpeg", "image/png", "image/gif", "image/webp"].includes(outMime)
    if (data.length > MAX_IMAGE_BYTES || !supported) {
      try {
        data = Buffer.from(await shrinkImage(buf))
        outMime = "image/jpeg"
      } catch (err) {
        if (!supported) return { meta: { ...baseMeta, mime, erro: `Formato de imagem não suportado (${mime}).` } }
      }
    }
    return { meta: { ...baseMeta, mime, bytes: data.length }, image: { data: data.toString("base64"), mimeType: outMime } }
  }

  return {
    meta: {
      ...baseMeta,
      mime,
      bytes: buf.length,
      nome_arquivo: msg.raw?._localMedia?.fileName || null,
      erro: "Documento não é PDF nem imagem — não há como mostrar visualmente.",
    },
  }
}

module.exports = { verMidiaCore, renderPdf }
