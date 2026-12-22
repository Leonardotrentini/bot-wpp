// Prévia das vozes da MiniMax com a chave da empresa. Só toca aqui no painel; nada vai para o WhatsApp.
import { useState } from 'react'
import { Volume2 } from 'lucide-react'
import { Button } from '../../common/Button.jsx'
import { useToast } from '../../../contexts/ToastContext.jsx'
import { agentsV2, apiError } from '../../../services/agentsV2Api.js'
import { Field, Grid, SelectInput, TextArea } from './ui.jsx'

const FRASE = 'Oi, Carla, tudo bem? Aqui é da loja! Então, o vestido midi tá saindo por R$ 189,90, e no Pix ainda tem um descontinho. Quer que eu veja se tem o M pra você?'

export function VoicePreview() {
  const toast = useToast()
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [voiceId, setVoiceId] = useState('')
  const [model, setModel] = useState('speech-2.8-turbo')
  const [text, setText] = useState(FRASE)
  const [samples, setSamples] = useState([])

  const open = async () => {
    setLoading(true)
    try {
      const { data: d } = await agentsV2.voices()
      setData(d)
      setVoiceId(d.voices[0]?.id || '')
    } catch (err) {
      toast.error(apiError(err, 'Não deu para carregar as vozes.'))
    } finally {
      setLoading(false)
    }
  }

  const listen = async () => {
    setPlaying(true)
    try {
      const { data: d } = await agentsV2.previewVoice({ voiceId, model, text })
      const voice = data.voices.find((v) => v.id === voiceId)
      const quality = data.models.find((m) => m.id === model)
      setSamples((s) => [{ id: Date.now(), title: `${voice?.name || voiceId} · ${quality?.label || model}`, voiceId, chars: d.chars, src: `data:${d.mime};base64,${d.base64}` }, ...s].slice(0, 10))
    } catch (err) {
      toast.error(apiError(err, 'Não deu para gerar a prévia.'))
    } finally {
      setPlaying(false)
    }
  }

  if (!data) {
    return (
      <Button size="sm" variant="outline" disabled={loading} onClick={open}>
        <Volume2 className="h-4 w-4" /> {loading ? 'Carregando vozes…' : 'Ouvir vozes'}
      </Button>
    )
  }

  const max = data.maxChars
  const selected = data.voices.find((v) => v.id === voiceId)
  return (
    <div className="space-y-3 rounded-xl border border-brand-800 p-3">
      <p className="text-xs text-stone-500">A prévia toca só aqui e gasta caracteres da sua conta MiniMax. O agente ainda não envia áudio.</p>
      <Grid>
        <Field label={`Voz (${data.voices.length})`} hint={selected?.description}>
          <SelectInput value={voiceId} onChange={(v) => setVoiceId(v || '')} options={data.voices.map((v) => ({ value: v.id, label: v.own ? `${v.name} (sua voz)` : v.name }))} />
        </Field>
        <Field label="Qualidade">
          <SelectInput value={model} onChange={(v) => setModel(v || 'speech-2.8-turbo')} options={data.models.map((m) => ({ value: m.id, label: m.label }))} />
        </Field>
      </Grid>
      <Field label="Frase" hint={`${text.length}/${max} caracteres`} error={text.length > max ? `Use até ${max} caracteres (agora ${text.length}).` : null}>
        <TextArea value={text} onChange={setText} rows={3} />
      </Field>
      <Button size="sm" disabled={playing || !voiceId || !text.trim() || text.length > max} onClick={listen}>
        <Volume2 className="h-4 w-4" /> {playing ? 'Gerando…' : 'Gerar e ouvir'}
      </Button>
      {samples.map((s, i) => (
        <div key={s.id} className="space-y-1">
          <p className="text-xs text-stone-300">
            {s.title} <span className="text-stone-500">· {s.voiceId} · {s.chars} caracteres</span>
          </p>
          <audio controls autoPlay={i === 0} src={s.src} className="h-9 w-full" />
        </div>
      ))}
    </div>
  )
}
