/**
 * Orçamentos: validação, contas (sempre em centavos) e reprocessamento de imagens.
 */

const { z } = require("zod")
const { loadImage, createCanvas } = require("@napi-rs/canvas")

const STATUS = Object.freeze(["rascunho", "enviado", "aprovado", "recusado"])
const MAX_ITENS = 60
const MAX_TOTAL = 2_000_000_000 // cabe em Int4 (R$ 20 milhões)
const MAX_LADO_IMAGEM = 4000

const texto = (max) =>
  z
    .string()
    .max(max)
    .nullish()
    .transform((v) => (v || "").trim() || null)

const imagem = (max) =>
  z
    .string()
    .max(max, "Imagem muito grande.")
    .regex(/^data:image\/(png|jpeg);base64,/, "Use uma imagem PNG ou JPG.")
    .nullish()

const itemSchema = z.object({
  descricao: z.string().trim().min(1, "Todo item precisa de uma descrição.").max(200),
  detalhe: texto(200),
  quantidade: z.number().int().min(1, "Quantidade mínima é 1.").max(1_000_000),
  valorUnitario: z.number().int().min(0).max(MAX_TOTAL),
  foto: imagem(150_000),
})

const orcamentoSchema = z.object({
  contactId: z.string().max(60).nullish(),
  clienteNome: z.string().trim().min(1, "Informe o nome do cliente.").max(160),
  clienteTelefone: texto(40),
  clienteDocumento: texto(40),
  clienteEndereco: texto(240),
  itens: z.array(itemSchema).min(1, "Adicione pelo menos um item.").max(MAX_ITENS, `Máximo de ${MAX_ITENS} itens.`),
  descontoTipo: z.enum(["valor", "percentual"]).default("valor"),
  descontoEntrada: z.number().int().min(0).max(MAX_TOTAL).default(0),
  frete: z.number().int().min(0).max(MAX_TOTAL).default(0),
  validadeDias: z.number().int().min(1).max(365).default(7),
  pagamento: texto(400),
  prazoEntrega: texto(200),
  observacao: texto(1500),
})

const configSchema = z.object({
  empresaNome: texto(120),
  documento: texto(40),
  telefone: texto(40),
  email: texto(120),
  endereco: texto(240),
  logo: imagem(1_500_000),
  cor: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Cor inválida."),
  validadeDias: z.number().int().min(1).max(365),
  pagamentoPadrao: texto(400),
  observacaoPadrao: texto(1500),
})

/** Contas do orçamento. Devolve { error } quando o resultado não faz sentido. */
function calcularTotais({ itens, descontoTipo, descontoEntrada = 0, frete = 0 }) {
  const subtotal = itens.reduce((soma, i) => soma + i.quantidade * i.valorUnitario, 0)
  if (descontoTipo === "percentual" && descontoEntrada > 10_000) return { error: "O desconto não pode passar de 100%." }
  const desconto = descontoTipo === "percentual" ? Math.round((subtotal * descontoEntrada) / 10_000) : descontoEntrada
  if (desconto > subtotal) return { error: "O desconto não pode ser maior que a soma dos itens." }
  const total = subtotal - desconto + frete
  if (subtotal > MAX_TOTAL || total > MAX_TOTAL) return { error: "O valor do orçamento é alto demais." }
  if (total <= 0) return { error: "O total do orçamento precisa ser maior que zero." }
  return { subtotal, desconto, frete, total }
}

/** Dimensões lidas do cabeçalho, sem decodificar (barra imagem-bomba). */
function dimensoes(buf) {
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) {
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let p = 2
    while (p + 9 < buf.length) {
      if (buf[p] !== 0xff) return null
      const m = buf[p + 1]
      if (m === 0xff) {
        p += 1
        continue
      }
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) {
        return { h: buf.readUInt16BE(p + 5), w: buf.readUInt16BE(p + 7) }
      }
      p += 2 + buf.readUInt16BE(p + 2)
    }
  }
  return null
}

/**
 * Decodifica e regrava a imagem. Um PNG corrompido derrubaria o processo dentro do pdfkit,
 * então só entra no banco o que foi gerado aqui.
 */
async function reprocessarImagem(dataUrl, { max, formato }) {
  if (!dataUrl) return null
  const invalida = () => Object.assign(new Error("Não foi possível ler a imagem. Use PNG ou JPG."), { code: "IMAGEM" })
  const buf = Buffer.from(String(dataUrl).split(",")[1] || "", "base64")
  const dim = dimensoes(buf)
  if (!dim || !dim.w || !dim.h || dim.w > MAX_LADO_IMAGEM || dim.h > MAX_LADO_IMAGEM) throw invalida()
  let img
  try {
    img = await loadImage(buf)
  } catch {
    throw invalida()
  }
  const escala = Math.min(1, max / Math.max(img.width, img.height))
  const w = Math.max(1, Math.round(img.width * escala))
  const h = Math.max(1, Math.round(img.height * escala))
  const canvas = createCanvas(w, h)
  const ctx = canvas.getContext("2d")
  if (formato === "jpeg") {
    ctx.fillStyle = "#ffffff"
    ctx.fillRect(0, 0, w, h)
  }
  ctx.drawImage(img, 0, 0, w, h)
  const out = formato === "jpeg" ? canvas.toBuffer("image/jpeg", 82) : canvas.toBuffer("image/png")
  return `data:image/${formato};base64,${out.toString("base64")}`
}

module.exports = { STATUS, orcamentoSchema, configSchema, calcularTotais, reprocessarImagem }
