/**
 * Desenha o orçamento em PDF (A4). Tudo com posição explícita para a tabela
 * quebrar de página sem cortar item nem deixar os totais órfãos.
 */

const PDFDocument = require("pdfkit")

const M = 42
const TINTA = "#1c1917"
const SUAVE = "#78716c"
const LINHA = "#e7e5e4"
const FUNDO = "#f7f6f4"

const brl = (centavos) =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(centavos / 100).replace(/\s/g, " ")

const data = (d) => new Date(d).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })

const CP1252_EXTRA = "€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ"

/** As fontes padrão do PDF só têm Latin-1: emoji viraria lixo no documento. */
function limpar(v) {
  return [...String(v ?? "").normalize("NFC").replace(/\r\n?/g, "\n").replace(/\t/g, " ")]
    .filter((c) => c === "\n" || (c >= " " && c <= "~") || (c >= "\u00a0" && c <= "\u00ff") || CP1252_EXTRA.includes(c))
    .join("")
    .replace(/ {2,}/g, " ")
    .trim()
}

function luminancia(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

const bufferDe = (dataUrl) => Buffer.from(dataUrl.split(",")[1], "base64")

const formatarNumero = (n) => String(n).padStart(4, "0")

function nomeArquivo(orc) {
  const cliente = limpar(orc.clienteNome)
    .normalize("NFD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 40)
  return `Orcamento-${formatarNumero(orc.numero)}${cliente ? `-${cliente}` : ""}.pdf`
}

function gerarOrcamentoPdf(orc, config = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margins: { top: M, left: M, right: M, bottom: 0 },
      bufferPages: true,
      info: { Title: `Orçamento ${formatarNumero(orc.numero)}`, Author: limpar(config.empresaNome) || "Orçamento" },
    })
    const partes = []
    doc.on("data", (c) => partes.push(c))
    doc.on("end", () => resolve(Buffer.concat(partes)))
    doc.on("error", reject)
    try {
      desenhar(doc, orc, config)
      doc.end()
    } catch (err) {
      reject(err)
    }
  })
}

function desenhar(doc, orc, config) {
  const cor = /^#[0-9a-f]{6}$/i.test(config.cor || "") ? config.cor : "#1d4836"
  const clara = luminancia(cor) > 0.4
  const sobreCor = clara ? TINTA : "#ffffff"
  // Cor clara some no papel branco: nesse caso o texto fica escuro.
  const corTexto = clara ? TINTA : cor
  const W = doc.page.width
  const L = W - M * 2
  const LIMITE = doc.page.height - 58
  let y

  const escrever = (t, x, yy, { fonte = "Helvetica", tam = 9.5, c = TINTA, ...o } = {}) => {
    doc.font(fonte).fontSize(tam).fillColor(c).text(limpar(t), x, yy, o)
  }
  const altura = (t, largura, tam = 9.5, fonte = "Helvetica", lineGap = 0) => {
    const s = limpar(t)
    return s ? doc.font(fonte).fontSize(tam).heightOfString(s, { width: largura, lineGap }) : 0
  }
  /** Uma linha só, com reticências. */
  const linha = (t, x, yy, largura, o = {}) =>
    escrever(String(t).replace(/\n/g, " "), x, yy, { width: largura, height: (o.tam || 9.5) * 1.1, ellipsis: true, ...o })
  const novaPagina = () => {
    doc.addPage()
    doc.rect(0, 0, W, 6).fill(cor)
    y = 34
  }

  // ——— Cabeçalho ———
  doc.rect(0, 0, W, 6).fill(cor)
  y = 34
  const numeroL = 170
  const empresaL = L - numeroL - 20
  let topo = y
  if (config.logo) {
    const img = doc.openImage(bufferDe(config.logo))
    const k = Math.min(190 / img.width, 62 / img.height)
    doc.image(img, M, topo, { width: img.width * k, height: img.height * k })
    topo += img.height * k + 10
  }
  if (config.empresaNome) {
    const tam = config.logo ? 11 : 18
    escrever(config.empresaNome, M, topo, { fonte: "Helvetica-Bold", tam, width: empresaL })
    topo += altura(config.empresaNome, empresaL, tam, "Helvetica-Bold") + 3
  }
  for (const t of [
    config.documento,
    [config.telefone, config.email].filter(Boolean).join("  ·  "),
    config.endereco,
  ].filter(Boolean)) {
    escrever(t, M, topo, { tam: 8.5, c: SUAVE, width: empresaL })
    topo += altura(t, empresaL, 8.5) + 2
  }

  const nx = W - M - numeroL
  escrever("ORÇAMENTO", nx, y, { tam: 9, c: SUAVE, width: numeroL, align: "right", characterSpacing: 1.6 })
  escrever(`Nº ${formatarNumero(orc.numero)}`, nx, y + 13, {
    fonte: "Helvetica-Bold", tam: 22, c: corTexto, width: numeroL, align: "right",
  })
  escrever(`Emitido em ${data(orc.emitidoEm)}`, nx, y + 42, { tam: 8.5, c: SUAVE, width: numeroL, align: "right" })
  escrever(`Válido até ${data(orc.validoAte)}`, nx, y + 54, {
    fonte: "Helvetica-Bold", tam: 8.5, width: numeroL, align: "right",
  })
  y = Math.max(topo, y + 68) + 14

  // ——— Cliente ———
  const contato = [orc.clienteTelefone, orc.clienteDocumento].filter(Boolean).join("  ·  ")
  const vendL = orc.vendedorNome ? 150 : 0
  const cliL = L - 28 - (vendL ? vendL + 16 : 0)
  const hNome = altura(orc.clienteNome, cliL, 13, "Helvetica-Bold")
  const hCont = contato ? altura(contato, cliL, 9) + 3 : 0
  const hEnd = orc.clienteEndereco ? altura(orc.clienteEndereco, cliL, 9) + 3 : 0
  const hCli = 26 + hNome + hCont + hEnd + 11
  doc.roundedRect(M, y, L, hCli, 6).fill(FUNDO)
  escrever("CLIENTE", M + 14, y + 12, { tam: 7.5, c: SUAVE, characterSpacing: 1 })
  escrever(orc.clienteNome, M + 14, y + 24, { fonte: "Helvetica-Bold", tam: 13, width: cliL })
  if (contato) escrever(contato, M + 14, y + 27 + hNome, { tam: 9, c: SUAVE, width: cliL })
  if (orc.clienteEndereco) escrever(orc.clienteEndereco, M + 14, y + 27 + hNome + hCont, { tam: 9, c: SUAVE, width: cliL })
  if (vendL) {
    const vx = W - M - 14 - vendL
    escrever("ATENDIDO POR", vx, y + 12, { tam: 7.5, c: SUAVE, characterSpacing: 1, width: vendL, align: "right" })
    linha(orc.vendedorNome, vx, y + 26, vendL, { tam: 10, align: "right" })
  }
  y += hCli + 18

  // ——— Itens ———
  const itens = orc.itens || []
  const temFoto = itens.some((i) => i.foto)
  const FOTO = 46
  const cTotal = { w: 86, x: W - M - 10 - 86 }
  const cUnit = { w: 80, x: cTotal.x - 80 - 6 }
  const cQtd = { w: 48, x: cUnit.x - 48 - 6 }
  const dx = M + 10 + (temFoto ? FOTO + 12 : 0)
  const dw = cQtd.x - dx - 8

  const cabecalhoTabela = () => {
    doc.roundedRect(M, y, L, 24, 4).fill(cor)
    const o = { fonte: "Helvetica-Bold", tam: 8.5, c: sobreCor }
    escrever("Item", M + 10, y + 8, o)
    escrever("Qtd.", cQtd.x, y + 8, { ...o, width: cQtd.w, align: "right" })
    escrever("Valor unit.", cUnit.x, y + 8, { ...o, width: cUnit.w, align: "right" })
    escrever("Total", cTotal.x, y + 8, { ...o, width: cTotal.w, align: "right" })
    y += 24
  }
  if (y + 90 > LIMITE) novaPagina()
  cabecalhoTabela()
  for (const item of itens) {
    const hDesc = altura(item.descricao, dw, 10, "Helvetica-Bold")
    const hDet = item.detalhe ? altura(item.detalhe, dw, 8.5) + 2 : 0
    const hTexto = hDesc + hDet
    const h = Math.max(hTexto, item.foto ? FOTO : 0) + 16
    if (y + h > LIMITE) {
      novaPagina()
      cabecalhoTabela()
    }
    const meio = y + h / 2
    if (item.foto) {
      doc.save()
      doc.roundedRect(M + 10, meio - FOTO / 2, FOTO, FOTO, 4).clip()
      doc.image(bufferDe(item.foto), M + 10, meio - FOTO / 2, { cover: [FOTO, FOTO], align: "center", valign: "center" })
      doc.restore()
    }
    escrever(item.descricao, dx, meio - hTexto / 2, { fonte: "Helvetica-Bold", tam: 10, width: dw })
    if (item.detalhe) escrever(item.detalhe, dx, meio - hTexto / 2 + hDesc + 2, { tam: 8.5, c: SUAVE, width: dw })
    const ny = meio - 5
    linha(item.quantidade.toLocaleString("pt-BR"), cQtd.x, ny, cQtd.w, { align: "right" })
    linha(brl(item.valorUnitario), cUnit.x, ny, cUnit.w, { align: "right" })
    linha(brl(item.quantidade * item.valorUnitario), cTotal.x, ny, cTotal.w, { fonte: "Helvetica-Bold", align: "right" })
    y += h
    doc.moveTo(M, y).lineTo(W - M, y).lineWidth(0.6).strokeColor(LINHA).stroke()
  }

  // ——— Totais ———
  const pecas = itens.reduce((s, i) => s + i.quantidade, 0)
  const linhas = []
  if (orc.desconto || orc.frete) linhas.push(["Subtotal", brl(orc.subtotal)])
  if (orc.desconto) {
    const pct =
      orc.descontoTipo === "percentual"
        ? ` (${(orc.descontoEntrada / 100).toLocaleString("pt-BR", { maximumFractionDigits: 2 })}%)`
        : ""
    linhas.push([`Desconto${pct}`, `- ${brl(orc.desconto)}`])
  }
  if (orc.frete) linhas.push(["Frete", brl(orc.frete)])
  const hTot = 12 + linhas.length * 17 + 40
  if (y + hTot > LIMITE) novaPagina()
  const tw = 240
  const tx = W - M - tw
  y += 12
  escrever(`${pecas.toLocaleString("pt-BR")} ${pecas === 1 ? "unidade" : "unidades"} no total`, M + 10, y + 2, {
    tam: 9, c: SUAVE, width: tx - M - 20,
  })
  for (const [rotulo, valor] of linhas) {
    escrever(rotulo, tx + 12, y + 2, { c: SUAVE, width: 100 })
    escrever(valor, tx + 100, y + 2, { width: tw - 110, align: "right" })
    y += 17
  }
  doc.roundedRect(tx, y + 4, tw, 34, 5).fill(cor)
  escrever("TOTAL", tx + 12, y + 16.5, { fonte: "Helvetica-Bold", c: sobreCor })
  escrever(brl(orc.total), tx + 70, y + 13, { fonte: "Helvetica-Bold", tam: 15, c: sobreCor, width: tw - 80, align: "right" })
  y += 60

  // ——— Condições ———
  for (const [rotulo, valor] of [
    ["Forma de pagamento", orc.pagamento],
    ["Prazo de entrega", orc.prazoEntrega],
    ["Observações", orc.observacao],
  ]) {
    if (!limpar(valor)) continue
    // Parágrafo a parágrafo: observação longa atravessa a página sem ser cortada.
    const paragrafos = limpar(valor).split("\n")
    if (y + 14 + altura(paragrafos[0] || "x", L, 9.5, "Helvetica", 2) > LIMITE) novaPagina()
    escrever(rotulo, M, y, { fonte: "Helvetica-Bold", tam: 9, c: corTexto })
    y += 14
    for (const p of paragrafos) {
      const h = altura(p || "x", L, 9.5, "Helvetica", 2)
      if (y + h > LIMITE) novaPagina()
      if (p) escrever(p, M, y, { width: L, lineGap: 2 })
      y += h
    }
    y += 12
  }

  // ——— Rodapé ———
  const { count } = doc.bufferedPageRange()
  for (let i = 0; i < count; i++) {
    doc.switchToPage(i)
    const ry = doc.page.height - 34
    doc.moveTo(M, ry - 8).lineTo(W - M, ry - 8).lineWidth(0.6).strokeColor(LINHA).stroke()
    linha(config.empresaNome || "", M, ry, L - 140, { tam: 8, c: SUAVE })
    escrever(`Orçamento ${formatarNumero(orc.numero)}  ·  ${i + 1}/${count}`, W - M - 130, ry, {
      tam: 8, c: SUAVE, width: 130, align: "right", lineBreak: false,
    })
  }
}

module.exports = { gerarOrcamentoPdf, nomeArquivo, formatarNumero }
