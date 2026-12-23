// Utilidades do servidor de mentira: sorteio com semente, datas, mídias geradas e erros HTTP.
export const EMPTY = process.env.MOCK_EMPTY === '1'
export const ERROR = process.env.MOCK_ERROR === '1'
export const OFFLINE_WA = process.env.MOCK_OFFLINE_WA === '1'

export const MIN = 60_000
export const HOUR = 60 * MIN
export const DAY = 24 * HOUR
export const NOW = Date.now()

let seed = 20240611
export const rnd = () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
export const int = (a, b) => a + Math.floor(rnd() * (b - a + 1))
export const pick = (arr) => arr[Math.floor(rnd() * arr.length)]
export const chance = (p) => rnd() < p
export const sample = (arr, n) => {
  const copy = [...arr]
  const out = []
  while (copy.length && out.length < n) out.push(copy.splice(Math.floor(rnd() * copy.length), 1)[0])
  return out
}

let seq = 0
export const newId = (p = 'id') => `${p}_${Date.now().toString(36)}${(seq++).toString(36)}`
export const iso = (ms) => (ms == null ? null : new Date(ms).toISOString())
export const ago = (ms) => iso(NOW - ms)
export const ahead = (ms) => iso(NOW + ms)
export const ts = (v) => new Date(v).getTime()
export const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)))
export const round2 = (n) => Math.round(n * 100) / 100
export const brl = (n) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(n) || 0)
export const norm = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim()
export const spDay = (v) => new Date(v).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })

/** Horário comercial de N dias atrás (nunca no futuro). */
export const workTime = (daysAgo) => {
  const d = new Date(NOW - daysAgo * DAY)
  d.setHours(int(8, 19), int(0, 59), int(0, 59), 0)
  return Math.min(d.getTime(), NOW - int(3, 50) * MIN)
}

export class HttpError extends Error {
  constructor(status, error, message, extra = {}) {
    super(message)
    this.status = status
    this.body = { error, message, ...extra }
  }
}
export const notFound = (what = 'Registro') => new HttpError(404, 'NOT_FOUND', `${what} não encontrado.`)
export const bad = (message) => new HttpError(400, 'VALIDATION_ERROR', message)
export const created = (body) => ({ __status: 201, body })
export const raw = (type, body) => ({ __raw: true, type, body })

// ── Mídias geradas (nada é baixado) ──
const b64 = (s) => Buffer.from(s).toString('base64')
const PALETTES = [
  ['#e8c4a0', '#8a5a44', '#f7ece1'], ['#c9d6df', '#52616b', '#f0f5f9'], ['#f4b6c2', '#a8324a', '#fdeff2'],
  ['#b5c99a', '#4f6f3a', '#eef4e6'], ['#d7c6f0', '#5b4a8a', '#f4f0fb'], ['#ffd8a8', '#b35c1e', '#fff4e6'],
]
/** Foto de produto: uma peça desenhada sobre fundo claro. */
export const productSvg = (label = 'Peça', i = 0, w = 720, h = 900) => {
  const [a, b, bg] = PALETTES[i % PALETTES.length]
  const dress = 'M300 210 Q360 260 420 210 L470 250 L440 400 L520 740 Q360 800 200 740 L280 400 L250 250 Z'
  const shirt = 'M270 220 Q360 280 450 220 L590 320 L530 430 L480 390 L480 700 L240 700 L240 390 L190 430 L130 320 Z'
  const pants = 'M260 200 L460 200 L500 760 L400 760 L360 400 L320 760 L220 760 Z'
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 720 900"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="720" height="900" fill="${bg}"/><ellipse cx="360" cy="800" rx="230" ry="22" fill="#000" opacity=".08"/><path d="${[dress, shirt, pants][i % 3]}" fill="url(#g)"/><text x="360" y="868" font-family="Arial" font-size="28" text-anchor="middle" fill="${b}">${label.replace(/[<&>]/g, '')}</text></svg>`
}
export const productImage = (label, i) => ({ kind: 'image', mimetype: 'image/svg+xml', base64: b64(productSvg(label, i)) })
export const productDataUri = (label, i) => `data:image/svg+xml;base64,${b64(productSvg(label, i, 240, 300))}`
export const avatarUri = (name, i = 0) => {
  const [a, b] = PALETTES[i % PALETTES.length]
  const ini = String(name || '?').split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase()
  return `data:image/svg+xml;base64,${b64(`<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="160" height="160" fill="url(#g)"/><text x="80" y="98" font-family="Arial" font-size="56" font-weight="600" text-anchor="middle" fill="#fff">${ini.replace(/[<&>]/g, '')}</text></svg>`)}`
}
/** WAV mono 8 kHz com sílabas falsas, para o player e a onda terem o que mostrar. */
export const voiceNote = (seconds = 6) => {
  const rate = 8000
  const n = Math.round(rate * seconds)
  const buf = Buffer.alloc(44 + n)
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n, 4); buf.write('WAVEfmt ', 8)
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate, 28); buf.writeUInt16LE(1, 32); buf.writeUInt16LE(8, 34)
  buf.write('data', 36); buf.writeUInt32LE(n, 40)
  for (let i = 0; i < n; i++) {
    const t = i / rate
    const env = Math.max(0, Math.sin(t * 9) * Math.sin(t * 1.7 + 1)) * 0.5
    buf[44 + i] = 128 + Math.round(90 * env * Math.sin(2 * Math.PI * (170 + 40 * Math.sin(t * 5)) * t))
  }
  return { kind: 'audio', mimetype: 'audio/wav', base64: buf.toString('base64') }
}
export const pdfDoc = (title) => {
  const text = `BT /F1 20 Tf 60 760 Td (${title.normalize('NFD').replace(/[^\x20-\x7e]/g, '').replace(/[()\\]/g, '')}) Tj ET`
  const objs = [
    '<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    `<</Length ${text.length}>>stream\n${text}\nendstream`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
  ]
  let out = '%PDF-1.4\n'
  const pos = objs.map((o, i) => { const p = out.length; out += `${i + 1} 0 obj${o}endobj\n`; return p })
  const x = out.length
  out += `xref\n0 6\n0000000000 65535 f \n${pos.map((p) => `${String(p).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size 6/Root 1 0 R>>startxref\n${x}\n%%EOF`
  return { kind: 'document', mimetype: 'application/pdf', base64: b64(out) }
}
/** QR de mentira (não é escaneável). */
export const fakeQr = () => {
  const n = 29
  let cells = ''
  const finder = (x, y) => (cx, cy) => cx >= x && cx < x + 7 && cy >= y && cy < y + 7
  const zones = [finder(0, 0), finder(n - 7, 0), finder(0, n - 7)]
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    if (zones.some((z) => z(x, y)) || (x * 7 + y * 13 + x * y * 3 + ((x ^ y) * 5)) % 5 > 2) continue
    if ((x < 8 && y < 8) || (x > n - 9 && y < 8) || (x < 8 && y > n - 9)) continue
    cells += `M${x} ${y}h1v1h-1z`
  }
  for (const [x, y] of [[0, 0], [n - 7, 0], [0, n - 7]]) cells += `M${x} ${y}h7v7h-7zM${x + 1} ${y + 1}v5h5v-5zM${x + 2} ${y + 2}h3v3h-3z`
  return `data:image/svg+xml;base64,${b64(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="-2 -2 ${n + 4} ${n + 4}" width="330" height="330"><rect x="-2" y="-2" width="100%" height="100%" fill="#fff"/><path d="${cells}" fill="#000" fill-rule="evenodd"/></svg>`)}`
}
