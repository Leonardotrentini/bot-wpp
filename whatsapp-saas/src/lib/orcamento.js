/** Orçamentos: dinheiro sempre em centavos (inteiro) para a conta bater com o PDF. */

export const STATUS_ORCAMENTO = {
  rascunho: { label: 'Rascunho', classe: 'text-ink2' },
  enviado: { label: 'Enviado', classe: 'text-info' },
  aprovado: { label: 'Aprovado', classe: 'text-go' },
  recusado: { label: 'Recusado', classe: 'text-err' },
}

export function brl(centavos) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format((Number(centavos) || 0) / 100)
}

/** "1.250,90", "1250.90", "R$ 89" → número. Vazio vale 0; inválido vale NaN. */
export function lerDecimal(raw) {
  let s = String(raw ?? '').replace(/[R$\s%]/g, '')
  if (!s) return 0
  // Ponto só vale como milhar bem formado ou decimal; "1.039.5" é erro de digitação, não 10395.
  if (/^\d{1,3}(\.\d{3})+(,\d{0,2})?$/.test(s)) s = s.replace(/\./g, '')
  s = s.replace(',', '.')
  return /^\d+(\.\d{0,2})?$/.test(s) ? Number(s) : NaN
}

/** Serve para reais → centavos e para % → centésimos de %. */
export const lerCentesimos = (raw) => Math.round(lerDecimal(raw) * 100)

export function centesimosParaTexto(n) {
  if (!n) return ''
  return (n / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

export function calcularTotais({ itens, descontoTipo, descontoEntrada, frete }) {
  const ok = (n) => (Number.isFinite(n) ? n : 0)
  const subtotal = itens.reduce((s, i) => s + ok(i.quantidade) * ok(i.valorUnitario), 0)
  const desconto =
    descontoTipo === 'percentual' ? Math.round((subtotal * ok(descontoEntrada)) / 10000) : ok(descontoEntrada)
  return { subtotal, desconto, total: subtotal - desconto + ok(frete) }
}

export const numeroOrcamento = (n) => String(n).padStart(4, '0')

export function formatarTelefone(phone) {
  const d = String(phone || '').replace(/\D/g, '')
  const local = d.startsWith('55') && d.length >= 12 ? d.slice(2) : d
  if (local.length !== 10 && local.length !== 11) return d
  return `(${local.slice(0, 2)}) ${local.slice(2, -4)}-${local.slice(-4)}`
}

export const formatarData = (iso) =>
  iso ? new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '—'

export const estaVencido = (o) => o.status === 'enviado' && new Date(o.validoAte).getTime() < Date.now()

/** Reduz a imagem no navegador e devolve data URL (PNG preserva a transparência da logo). */
export async function imagemParaDataUrl(file, { max, formato }) {
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const w0 = img.naturalWidth || max
    const h0 = img.naturalHeight || max
    const escala = Math.min(1, max / Math.max(w0, h0))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(w0 * escala))
    canvas.height = Math.max(1, Math.round(h0 * escala))
    const ctx = canvas.getContext('2d')
    if (formato === 'jpeg') {
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    }
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL(`image/${formato}`, 0.82)
  } catch {
    throw new Error('Não foi possível abrir essa imagem. Use PNG ou JPG.')
  } finally {
    URL.revokeObjectURL(url)
  }
}

export function blobParaBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).split(',')[1] || '')
    r.onerror = () => reject(new Error('Falha ao ler o PDF.'))
    r.readAsDataURL(blob)
  })
}

export function nomeArquivoPdf(o) {
  const cliente = String(o.clienteNome || '')
    .normalize('NFD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 40)
  return `Orcamento-${numeroOrcamento(o.numero)}${cliente ? `-${cliente}` : ''}.pdf`
}
