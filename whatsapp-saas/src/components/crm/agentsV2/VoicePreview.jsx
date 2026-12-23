// "Minhas vozes": ouvir, renomear, apagar e gravar vozes da conta MiniMax da empresa. Só toca aqui; nada vai para o WhatsApp.
import { useState } from 'react'
import { Mic, Pencil, Trash2, Volume2 } from 'lucide-react'
import { Button } from '../../common/Button.jsx'
import { ConfirmModal } from '../../common/Modal.jsx'
import { useToast } from '../../../contexts/ToastContext.jsx'
import { agentsV2, apiError } from '../../../services/agentsV2Api.js'
import { Field, Grid, SelectInput, TextArea, TextInput } from './ui.jsx'
import { VoiceRecorder } from './VoiceRecorder.jsx'

const FRASE = 'Oi, Carla, tudo bem? Aqui é da loja! Então, o vestido midi tá saindo por R$ 189,90, e no Pix ainda tem um descontinho. Quer que eu veja se tem o M pra você?'

export function VoicePreview({ onChanged }) {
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
  const [saving, setSaving] = useState(false)
  const [toDelete, setToDelete] = useState(null)
  const [deleting, setDeleting] = useState(false)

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
    if (d.demoUrl) addSample({ title: `${d.voice.name}, amostra`, voiceId: d.voice.id, chars: d.chars, src: d.demoUrl })
    setRecorderOpen(false)
    onChanged?.()
  }

  const saveName = async () => {
    setSaving(true)
    try {
      const { data: d } = await agentsV2.renameVoice(voiceId, rename)
      patchVoice(voiceId, { name: d.name })
      setRename(null)
      toast.success('Nome da voz salvo.')
      onChanged?.()
    } catch (err) {
      toast.error(apiError(err, 'Não deu para renomear.'))
    } finally {
      setSaving(false)
    }
  }

  const removeVoice = async () => {
    const { id, name } = toDelete
    setDeleting(true)
    try {
      const { data: d } = await agentsV2.deleteVoice(id)
      const voices = data.voices.filter((v) => v.id !== id)
      setData((cur) => ({ ...cur, voices: cur.voices.filter((v) => v.id !== id) }))
      setVoiceId(voices[0]?.id || '')
      setSamples((list) => list.filter((s) => s.voiceId !== id))
      setRename(null)
      toast.success(d.apagadaNaMinimax ? `Voz "${name}" apagada.` : `Voz "${name}" saiu da lista. Como nunca foi usada, a MiniMax descarta sozinha em até 7 dias, sem cobrar.`)
      onChanged?.()
    } catch (err) {
      toast.error(apiError(err, 'Não deu para apagar a voz.'))
    } finally {
      setDeleting(false)
      setToDelete(null)
    }
  }

  const listen = async (aceitaTaxa = false) => {
    setConfirmFee(false)
    setPlaying(true)
    try {
      const { data: d } = await agentsV2.previewVoice({ voiceId, model, text, aceitaTaxa })
      const voice = data.voices.find((v) => v.id === voiceId)
      const quality = data.models.find((m) => m.id === model)
      addSample({ title: `${voice?.name || voiceId}, ${quality?.label || model}`, voiceId, chars: d.chars, src: `data:${d.mime};base64,${d.base64}` })
      if (voice?.pending) {
        patchVoice(voiceId, { pending: false })
        onChanged?.()
      }
    } catch (err) {
      toast.error(apiError(err, 'Não deu para gerar o áudio.'))
    } finally {
      setPlaying(false)
    }
  }

  if (!data) {
    return (
      <div className="flex items-center gap-4">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-ink">Minhas vozes</p>
          <p className="text-xs text-ink3">Ouvir, renomear, apagar ou gravar a sua.</p>
        </div>
        <Button size="sm" variant="secondary" loading={loading} onClick={open}>
          {loading ? 'Carregando' : 'Abrir'}
        </Button>
      </div>
    )
  }

  const max = data.maxChars
  const selected = data.voices.find((v) => v.id === voiceId)
  return (
    <div className="space-y-5">
      <div>
        <p className="text-sm font-semibold text-ink">Minhas vozes</p>
        <p className="text-xs text-ink3">Toca só aqui e gasta letras da sua conta MiniMax.</p>
      </div>
      <Grid>
        <Field label={`Ouvir a voz (${data.voices.length})`} hint={selected?.description}>
          <SelectInput
            value={voiceId}
            onChange={(v) => {
              setVoiceId(v || '')
              setRename(null)
            }}
            options={data.voices.map((v) => ({ value: v.id, label: v.own ? `${v.name} (sua voz${v.pending ? ', ainda não usada' : ''})` : v.name }))}
          />
        </Field>
        <Field label="Qualidade">
          <SelectInput value={model} onChange={(v) => setModel(v || 'speech-2.8-turbo')} options={data.models.map((m) => ({ value: m.id, label: m.label }))} />
        </Field>
      </Grid>
      {selected?.own &&
        (rename == null ? (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => setRename(selected.name === selected.id ? '' : selected.name)}>
              <Pencil size={16} strokeWidth={1.6} aria-hidden /> Renomear
            </Button>
            <Button size="sm" variant="secondary" disabled={playing} onClick={() => setToDelete(selected)}>
              <Trash2 size={16} strokeWidth={1.6} aria-hidden /> Apagar
            </Button>
          </div>
        ) : (
          <Field label="Nome da voz">
            <div className="flex flex-wrap gap-2">
              <div className="min-w-[10rem] flex-1">
                <TextInput value={rename} onChange={setRename} />
              </div>
              <Button disabled={!rename.trim() || rename.trim().length > 40} loading={saving} onClick={saveName}>
                Salvar
              </Button>
              <Button variant="ghost" onClick={() => setRename(null)}>
                Cancelar
              </Button>
            </div>
          </Field>
        ))}
      <Field label="Frase" hint={`${text.length} de ${max} letras`} error={text.length > max ? `Use até ${max} letras (agora ${text.length}).` : null}>
        <TextArea value={text} onChange={setText} rows={3} />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" disabled={!voiceId || !text.trim() || text.length > max} loading={playing} onClick={() => (selected?.pending ? setConfirmFee(true) : listen())}>
          {playing ? 'Gerando' : <><Volume2 size={16} strokeWidth={1.6} aria-hidden /> Ouvir a frase</>}
        </Button>
        {!recorderOpen && (
          <Button size="sm" variant="secondary" onClick={() => setRecorderOpen(true)}>
            <Mic size={16} strokeWidth={1.6} aria-hidden /> Gravar minha voz
          </Button>
        )}
      </div>
      {samples.map((s, i) => (
        <div key={s.id} className="space-y-1.5">
          <p className="text-sm text-ink">
            {s.title} <span className="text-xs text-ink3">{s.chars} letras</span>
          </p>
          <audio controls autoPlay={i === 0} src={s.src} className="h-10 w-full" />
        </div>
      ))}
      {recorderOpen && <VoiceRecorder text={text.trim().slice(0, max) || FRASE} model={model} feeUsd={data.cloneFeeUsd} onCreated={created} onClose={() => setRecorderOpen(false)} />}
      <ConfirmModal
        isOpen={confirmFee}
        onClose={() => setConfirmFee(false)}
        onConfirm={() => listen(true)}
        variant="primary"
        title="Ativar esta voz"
        message={`A MiniMax cobra US$ ${data.cloneFeeUsd.toFixed(2).replace('.', ',')} da sua conta agora, uma única vez, para ativar "${selected?.name}".`}
        confirmLabel="Ativar e ouvir"
      />
      <ConfirmModal
        isOpen={Boolean(toDelete)}
        onClose={() => !deleting && setToDelete(null)}
        onConfirm={removeVoice}
        loading={deleting}
        loadingLabel="Apagando"
        title="Apagar voz"
        message={`"${toDelete?.name}" sai da sua conta MiniMax e não volta.${toDelete?.pending ? '' : ' Se ela for usada em outro lugar, para de funcionar lá também.'}`}
        confirmLabel="Apagar voz"
      />
    </div>
  )
}
