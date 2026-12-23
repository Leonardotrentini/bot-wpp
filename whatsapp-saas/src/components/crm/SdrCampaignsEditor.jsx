// Campanhas por frase do anúncio do atendimento do sistema (campo "campanhas.lista").
import { useEffect, useRef, useState } from 'react'
import { Loader2, Trash2, Upload } from 'lucide-react'
import { arquivoParaMidia } from '../../lib/disparo.js'
import { getSdrCampaignVideo, uploadSdrCampaignVideo } from '../../services/api.js'
import { Button } from '../common/Button.jsx'
import { Callout, ChipsInput, Field, Grid, ListEditor, Switch, TextArea, TextInput } from './agentsV2/ui.jsx'

const LIMITE_VIDEO = 16 * 1024 * 1024
const MAX_BALOES = 4

const mb = (bytes) => `${(Number(bytes || 0) / 1048576).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB`

/** Código interno: não muda quando o nome muda, porque as conversas já em andamento guardam ele. */
function novaCampanha(items) {
  let n = items.length + 1
  while (items.some((c) => c.key === `campanha_${n}`)) n += 1
  return { key: `campanha_${n}`, nome: '', ativo: false, frases: [], tags: [], etapaNome: '', abertura: [''], roteiro: '', video: null, legenda: '' }
}

function CampaignVideo({ video, onChange }) {
  const input = useRef(null)
  const urlRef = useRef(null)
  const [url, setUrl] = useState(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const show = (blob) => {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current)
    urlRef.current = blob ? URL.createObjectURL(blob) : null
    setUrl(urlRef.current)
  }
  useEffect(
    () => () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current)
    },
    [],
  )

  const run = async (label, fn, fallback) => {
    setBusy(label)
    setError('')
    try {
      await fn()
    } catch (err) {
      setError(err?.response?.data?.message || (err?.response ? fallback : err?.message) || fallback)
    } finally {
      setBusy('')
      if (input.current) input.current.value = ''
    }
  }
  const upload = (file) =>
    file &&
    run(
      'Enviando e preparando o vídeo…',
      async () => {
        if (!file.type.startsWith('video/')) throw new Error('Use um vídeo em MP4.')
        const m = await arquivoParaMidia(file, { video: LIMITE_VIDEO })
        URL.revokeObjectURL(m.url)
        const { data } = await uploadSdrCampaignVideo({ nome: m.nome, mime: m.mime, base64: m.base64 })
        show(null)
        onChange(data.video)
      },
      'Não deu para enviar o vídeo. Tente de novo.',
    )
  const watch = () => run('Abrindo…', async () => show((await getSdrCampaignVideo(video.id)).data), 'Não deu para abrir o vídeo agora.')

  return (
    <div className="space-y-2">
      <input ref={input} type="file" accept="video/mp4" className="hidden" aria-label="Escolher vídeo" onChange={(e) => upload(e.target.files?.[0])} />
      {video && (
        <p className="break-words text-sm text-ink">
          {video.nome} <span className="text-ink3">({mb(video.tamanho)})</span>
        </p>
      )}
      {url && <video src={url} controls className="max-h-80 max-w-full rounded-lg bg-black" />}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" disabled={Boolean(busy)} onClick={() => input.current?.click()}>
          {busy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <Upload size={16} strokeWidth={1.6} aria-hidden />} {busy || (video ? 'Trocar vídeo' : 'Escolher vídeo')}
        </Button>
        {video && !url && (
          <Button size="sm" variant="ghost" disabled={Boolean(busy)} onClick={watch}>
            Ver vídeo
          </Button>
        )}
        {video && (
          <Button
            size="sm"
            variant="ghost"
            disabled={Boolean(busy)}
            onClick={() => {
              show(null)
              onChange(null)
            }}
          >
            <Trash2 size={16} strokeWidth={1.6} aria-hidden /> Tirar
          </Button>
        )}
      </div>
      {error && <Callout tone="error">{error}</Callout>}
    </div>
  )
}

export function SdrCampaignsEditor({ value, onChange, stages = [] }) {
  // O envio do vídeo demora: ao terminar, grava por cima do que está na tela agora, não do que estava no começo.
  const latest = useRef({ value, onChange })
  useEffect(() => {
    latest.current = { value, onChange }
  })
  const setVideo = (key, video) => {
    const now = latest.current
    now.onChange((Array.isArray(now.value) ? now.value : []).map((c) => (c.key === key ? { ...c, video } : c)))
  }
  return (
    <ListEditor
      items={Array.isArray(value) ? value : []}
      onChange={onChange}
      collapsible
      max={20}
      addLabel="Campanha"
      newItem={novaCampanha}
      itemTitle={(c) => `${c.nome || 'Sem nome'}${c.ativo ? '' : ' (desligada)'}`}
      itemNote={(c) => (c.frases || []).filter(Boolean).join(' ou ')}
      renderItem={(c, patch) => (
        <>
          <Switch checked={Boolean(c.ativo)} onChange={(v) => patch({ ativo: v })} label="Ligada" />
          <Field label="Nome">
            <TextInput value={c.nome} onChange={(v) => patch({ nome: v })} maxLength={60} placeholder="Oferta Janeiro" />
          </Field>
          <Field label="Frase do anúncio" hint="A mensagem pronta que o cliente manda ao clicar. Maiúscula, acento, emoji e pontuação não importam. Mais de uma: uma por linha.">
            <TextArea value={(c.frases || []).join('\n')} onChange={(v) => patch({ frases: v.split('\n') })} rows={2} />
          </Field>
          <Grid>
            <Field label="Pôr as tags">
              <ChipsInput value={c.tags || []} onChange={(v) => patch({ tags: v })} />
            </Field>
            <Field
              label="Mover para a etapa"
              hint="Nome igual ao do Funil. Vazio não muda."
              error={c.etapaNome && stages.length && !stages.some((s) => s.toLowerCase() === c.etapaNome.trim().toLowerCase()) ? 'Essa etapa não existe no Funil: o cliente não vai mudar de etapa.' : null}
            >
              <TextInput list="sdr-campanha-etapas" value={c.etapaNome || ''} onChange={(v) => patch({ etapaNome: v })} />
              <datalist id="sdr-campanha-etapas">
                {stages.map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </Field>
          </Grid>
          <Field label="Abertura" hint="Entra no lugar das mensagens 01, 02 e 03. Cada item é uma mensagem.">
            <ListEditor
              items={c.abertura || []}
              onChange={(v) => patch({ abertura: v })}
              sortable
              max={MAX_BALOES}
              addLabel="Mensagem"
              newItem={() => ''}
              itemTitle={(_b, i) => `Mensagem ${i + 1}`}
              renderItem={(b, _patch, i) => <TextArea ariaLabel={`Mensagem ${i + 1} da abertura`} value={b} rows={3} onChange={(v) => patch({ abertura: c.abertura.map((x, k) => (k === i ? v : x)) })} />}
            />
          </Field>
          <Field label="Roteiro" hint="Instruções que valem só nas conversas desta campanha, inclusive ao retomar contato.">
            <TextArea value={c.roteiro} onChange={(v) => patch({ roteiro: v })} rows={14} />
          </Field>
          <Field label="Vídeo “como funciona”" hint="MP4 de até 16 MB. Sai uma vez por conversa, quando o cliente pergunta como funciona. Depois de escolher, salve o rascunho.">
            <CampaignVideo key={c.key} video={c.video} onChange={(v) => setVideo(c.key, v)} />
          </Field>
          <Field label="Mensagem depois do vídeo" hint="Opcional. Vazio: a IA escreve a pergunta.">
            <TextInput value={c.legenda || ''} onChange={(v) => patch({ legenda: v })} maxLength={500} />
          </Field>
        </>
      )}
    />
  )
}

/** Texto de leitura, para comparar versões. */
export function campaignsAsText(list) {
  return (Array.isArray(list) ? list : [])
    .map((c) =>
      [
        `${c.nome || c.key}${c.ativo ? ' (ligada)' : ' (desligada)'}`,
        `frases: ${(c.frases || []).join(' | ')}`,
        c.tags?.length && `tags: ${c.tags.join(', ')}`,
        c.etapaNome && `etapa: ${c.etapaNome}`,
        `abertura:\n${(c.abertura || []).join('\n\n')}`,
        `roteiro:\n${c.roteiro || ''}`,
        `vídeo: ${c.video ? `${c.video.nome} (${mb(c.video.tamanho)})` : 'nenhum'}`,
        c.legenda && `depois do vídeo: ${c.legenda}`,
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n\n')
}
