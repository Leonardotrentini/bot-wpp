/** Lê o vídeo no próprio aparelho: poucos quadros pequenos e o som. O arquivo não é enviado. */
export const MAX_ANALISE_S = 90
const MAX_ARQUIVO = 200 * 1024 * 1024
const LADO = 640
const TAXA = 16000

const espera = (alvo, evento, ms) =>
  new Promise((ok, falha) => {
    const fim = (f) => (x) => {
      clearTimeout(timer)
      alvo.removeEventListener(evento, bom)
      alvo.removeEventListener('error', ruim)
      f(x)
    }
    const bom = fim(ok)
    const ruim = fim(() => falha(new Error('ler')))
    const timer = setTimeout(ruim, ms)
    alvo.addEventListener(evento, bom)
    alvo.addEventListener('error', ruim)
  })

/** Mais quadros no começo, onde o gancho acontece. */
export function momentos(duracao) {
  const fim = Math.max(0.1, duracao - 0.15)
  const meio = Array.from({ length: 9 }, (_, i) => 4 + ((fim - 4) * i) / 8)
  const todos = duracao > 8 ? [0.1, 1, 2, 3, ...meio] : Array.from({ length: 6 }, (_, i) => 0.1 + ((fim - 0.1) * i) / 5)
  return [...new Set(todos.map((t) => Math.round(Math.min(t, fim) * 10) / 10))]
}

const semCabecalho = (dataUrl) => dataUrl.slice(dataUrl.indexOf(',') + 1)

async function quadrosDe(file, onStep) {
  const url = URL.createObjectURL(file)
  const video = document.createElement('video')
  Object.assign(video, { muted: true, playsInline: true, preload: 'auto' })
  try {
    const pronto = espera(video, 'loadeddata', 30000)
    video.src = url
    video.load()
    await pronto
    // Gravação do navegador vem sem duração; pular para o fim faz ele calcular.
    if (!Number.isFinite(video.duration)) {
      const mudou = espera(video, 'durationchange', 8000)
      video.currentTime = 1e7
      await mudou
    }
    const total = video.duration
    if (!Number.isFinite(total) || !video.videoWidth) throw new Error('ler')
    if (total < 2) throw new Error('curto')
    const duracao = Math.min(total, MAX_ANALISE_S)
    const escala = Math.min(1, LADO / Math.max(video.videoWidth, video.videoHeight))
    const tela = document.createElement('canvas')
    tela.width = Math.round(video.videoWidth * escala)
    tela.height = Math.round(video.videoHeight * escala)
    const pincel = tela.getContext('2d')
    const ts = momentos(duracao)
    const quadros = []
    for (const t of ts) {
      const chegou = espera(video, 'seeked', 15000)
      video.currentTime = t
      await chegou
      pincel.drawImage(video, 0, 0, tela.width, tela.height)
      quadros.push({ t, jpeg: semCabecalho(tela.toDataURL('image/jpeg', 0.6)) })
      onStep(quadros.length / ts.length)
    }
    return { quadros, duracao, cortado: total > MAX_ANALISE_S + 1, capa: `data:image/jpeg;base64,${quadros[0].jpeg}` }
  } finally {
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}

function wav(amostras) {
  const v = new DataView(new ArrayBuffer(44 + amostras.length * 2))
  const s = (at, txt) => [...txt].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)))
  s(0, 'RIFF')
  v.setUint32(4, 36 + amostras.length * 2, true)
  s(8, 'WAVEfmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true)
  v.setUint16(22, 1, true)
  v.setUint32(24, TAXA, true)
  v.setUint32(28, TAXA * 2, true)
  v.setUint16(32, 2, true)
  v.setUint16(34, 16, true)
  s(36, 'data')
  v.setUint32(40, amostras.length * 2, true)
  amostras.forEach((x, i) => v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x)) * 0x7fff, true))
  return new Blob([v], { type: 'audio/wav' })
}
const emBase64 = (blob) =>
  new Promise((ok, falha) => {
    const r = new FileReader()
    r.onload = () => ok(semCabecalho(r.result))
    r.onerror = falha
    r.readAsDataURL(blob)
  })

/** Som em voz baixa qualidade, o bastante para transcrever. Vídeo mudo devolve vazio. */
async function somDe(file, duracao) {
  const contexto = new OfflineAudioContext(1, Math.ceil(duracao * TAXA), TAXA)
  const som = await contexto.decodeAudioData(await file.arrayBuffer())
  const fonte = contexto.createBufferSource()
  fonte.buffer = som
  fonte.connect(contexto.destination)
  fonte.start()
  const amostras = (await contexto.startRendering()).getChannelData(0)
  return amostras.some((x) => Math.abs(x) > 0.01) ? emBase64(wav(amostras)) : undefined
}

export async function lerVideo(file, onStep = () => {}) {
  if (file.size > MAX_ARQUIVO) throw new Error('grande')
  const { quadros, duracao, cortado, capa } = await quadrosDe(file, onStep)
  const audio = await somDe(file, duracao).catch(() => undefined)
  return { envio: { quadros, duracao, ...(audio ? { audio } : {}) }, cortado, capa, temSom: Boolean(audio) }
}

export const erroDoVideo = (err) =>
  ({
    grande: 'O vídeo passa de 200 MB. Use um menor.',
    curto: 'O vídeo é curto demais. Use um de pelo menos 2 segundos.',
    ler: 'O navegador não abriu este vídeo. Tente em MP4.',
  })[err?.message] || ''
