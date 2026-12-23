export const STATUS_DISPARO = {
  agendado: { label: 'Agendado', classe: 'border-sky-500/30 bg-sky-500/10 text-sky-300' },
  rodando: { label: 'Enviando', classe: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300' },
  pausado: { label: 'Pausado', classe: 'border-amber-500/30 bg-amber-500/10 text-amber-300' },
  concluido: { label: 'Concluído', classe: 'border-brand-600 bg-white/5 text-stone-300' },
  cancelado: { label: 'Cancelado', classe: 'border-brand-700 bg-white/5 text-stone-500' },
}

/** Situação mostrada ao lado do nome: separa quem envia agora de quem espera a vez ou o horário. */
export function situacaoDisparo(d) {
  if (d.naFila) return { ...STATUS_DISPARO.agendado, label: 'Na fila' }
  if (d.status === 'rodando' && new Date(d.proximoEnvioEm) - Date.now() > 3600_000) return { ...STATUS_DISPARO.agendado, label: 'Aguardando horário' }
  return STATUS_DISPARO[d.status]
}

export const RISCO = {
  baixo: { label: 'Risco baixo', classe: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300' },
  medio: { label: 'Risco médio', classe: 'border-amber-500/30 bg-amber-500/10 text-amber-300' },
  alto: { label: 'Risco alto', classe: 'border-red-500/40 bg-red-500/10 text-red-300' },
}

export const DIAS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb']

export const quando = (v) =>
  v
    ? new Date(v).toLocaleString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
    : ''

/** Base pequena não vira porcentagem sem sentido: sem envios, traço. */
export const pct = (parte, total) => (total ? `${Math.round((parte / total) * 100)}%` : '–')

export const erroDe = (err, padrao) => err?.response?.data?.message || err?.message || padrao

export const brl = (v) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(v) || 0)

export const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`

const lerBase64 = (blob) =>
  new Promise((ok, falha) => {
    const r = new FileReader()
    r.onload = () => ok(String(r.result).split(',')[1] || '')
    r.onerror = () => falha(new Error('Não foi possível ler o arquivo.'))
    r.readAsDataURL(blob)
  })

/** Foto é reduzida no navegador; vídeo vai inteiro e o servidor converte. `url` é só para mostrar na tela. */
export async function arquivoParaMidia(file, limites) {
  if (file.type.startsWith('video/')) {
    if (file.size > limites.video) throw new Error(`O vídeo pode ter até ${Math.round(limites.video / 1048576)} MB.`)
    return { tipo: 'video', mime: file.type, nome: file.name, base64: await lerBase64(file), url: URL.createObjectURL(file) }
  }
  const origem = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = origem
    await img.decode()
    const escala = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight))
    const tela = document.createElement('canvas')
    tela.width = Math.max(1, Math.round(img.naturalWidth * escala))
    tela.height = Math.max(1, Math.round(img.naturalHeight * escala))
    const ctx = tela.getContext('2d')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, tela.width, tela.height)
    ctx.drawImage(img, 0, 0, tela.width, tela.height)
    const blob = await new Promise((ok) => tela.toBlob(ok, 'image/jpeg', 0.85))
    return { tipo: 'image', mime: 'image/jpeg', nome: `${file.name.replace(/\.[^.]+$/, '') || 'foto'}.jpg`, base64: await lerBase64(blob), url: URL.createObjectURL(blob) }
  } catch {
    throw new Error('Não foi possível abrir essa imagem. Use JPG ou PNG.')
  } finally {
    URL.revokeObjectURL(origem)
  }
}
