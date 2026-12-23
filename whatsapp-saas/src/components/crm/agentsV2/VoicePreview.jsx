// Prévia das vozes da MiniMax com a chave da empresa. Só toca aqui no painel; nada vai para o WhatsApp.
import { useState } from 'react'
import { Mic, Pencil, Volume2 } from 'lucide-react'
import { Button } from '../../common/Button.jsx'
import { ConfirmModal } from '../../common/Modal.jsx'
import { useToast } from '../../../contexts/ToastContext.jsx'
import { agentsV2, apiError } from '../../../services/agentsV2Api.js'
import { Field, Grid, SelectInput, TextArea, TextInput } from './ui.jsx'
import { VoiceRecorder } from './VoiceRecorder.jsx'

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
  const [recorderOpen, setRecorderOpen] = useState(false)
  const [confirmFee, setConfirmFee] = useState(false)
  const [rename, setRename] = useState(null)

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

  const addSample = (s) => setSamples((list) => [{ id: Date.now(), ...s }, ...list].slice(0, 10))
  const patchVoice = (id, patch) => setData((d) => ({ ...d, voices: d.voices.map((v) => (v.id === id ? { ...v, ...patch } : v)) }))

  const created = (d) => {
    setData((cur) => ({ ...cur, voices: [d.voice, ...cur.voices] }))
    setVoiceId(d.voice.id)
    if (d.demoUrl) addSample({ title: `${d.voice.name} · amostra`, voiceId: d.voice.id, chars: d.chars, src: d.demoUrl })
    setRecorderOpen(false)
  }

  const saveName = async () => {
    try {
      const { data: d } = await agentsV2.renameVoice(voiceId, rename)
      patchVoice(voiceId, { name: d.name })
      setRename(null)
    } catch (err) {
      toast.error(apiError(err, 'Não deu para renomear.'))
    }
  }

  const listen = async (aceitaTaxa = false) => {
    setConfirmFee(false)
    setPlaying(true)
    try {
      const { data: d } = await agentsV2.previewVoice({ voiceId, model, text, aceitaTaxa })
      const voice = data.voices.find((v) => v.id === voiceId)
      const quality = data.models.find((m) => m.id === model)
      addSample({ title: `${voice?.name || voiceId} · ${quality?.label || model}`, voiceId, chars: d.chars, src: `data:${d.mime};base64,${d.base64}` })
      if (voice?.pending) patchVoice(voiceId, { pending: false })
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
          <SelectInput value={voiceId} onChange={(v) => { setVoiceId(v || ''); setRename(null) }} options={data.voices.map((v) => ({ value: v.id, label: v.own ? `${v.name} (sua voz${v.pending ? ', ainda não usada' : ''})` : v.name }))} />
        </Field>
        <Field label="Qualidade">
          <SelectInput value={model} onChange={(v) => setModel(v || 'speech-2.8-turbo')} options={data.models.map((m) => ({ value: m.id, label: m.label }))} />
        </Field>
      </Grid>
      {selected?.own &&
        (rename == null ? (
          <Button size="sm" variant="ghost" onClick={() => setRename(selected.name === selected.id ? '' : selected.name)}>
            <Pencil className="h-4 w-4" /> Renomear esta voz
          </Button>
        ) : (
          <div className="flex flex-col gap-2 sm:flex-row">
            <TextInput value={rename} onChange={setRename} placeholder="Nome da voz" />
            <Button size="sm" disabled={!rename.trim() || rename.trim().length > 40} onClick={saveName}>
              Salvar nome
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setRename(null)}>
              Cancelar
            </Button>
          </div>
        ))}
      <Field label="Frase" hint={`${text.length}/${max} caracteres`} error={text.length > max ? `Use até ${max} caracteres (agora ${text.length}).` : null}>
        <TextArea value={text} onChange={setText} rows={3} />
      </Field>
      <Button size="sm" disabled={playing || !voiceId || !text.trim() || text.length > max} onClick={() => (selected?.pending ? setConfirmFee(true) : listen())}>
        <Volume2 className="h-4 w-4" /> {playing ? 'Gerando…' : 'Gerar e ouvir'}
      </Button>
      {!recorderOpen && (
        <Button size="sm" variant="outline" className="ml-2" onClick={() => setRecorderOpen(true)}>
          <Mic className="h-4 w-4" /> Gravar minha voz
        </Button>
      )}
      {recorderOpen && <VoiceRecorder text={text.trim().slice(0, max) || FRASE} model={model} feeUsd={data.cloneFeeUsd} onCreated={created} onClose={() => setRecorderOpen(false)} />}
      <ConfirmModal
        isOpen={confirmFee}
        onClose={() => setConfirmFee(false)}
        onConfirm={() => listen(true)}
        title="Primeiro uso desta voz"
        message={`A MiniMax cobra US$ ${data.cloneFeeUsd.toFixed(2)} da sua conta agora, uma única vez, para ativar "${selected?.name}". Continuar?`}
        confirmLabel="Ativar e ouvir"
      />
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
