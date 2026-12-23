// "Gravar minha voz": grava ou envia um áudio e cria uma voz própria na conta MiniMax da empresa.
import { useEffect, useRef, useState } from 'react'
import { Upload } from 'lucide-react'
import { Button } from '../../common/Button.jsx'
import { useToast } from '../../../contexts/ToastContext.jsx'
import { blobToAudioAttachment, revokeAudioPreview } from '../../../lib/audioRecorder.js'
import { agentsV2, apiError } from '../../../services/agentsV2Api.js'
import { AudioRecorderButton } from '../AudioRecorderButton.jsx'
import { CheckRow, Field, Switch, TextInput } from './ui.jsx'

const ROTEIRO =
  'Oi, tudo bem? Aqui é da loja! Vi que você gostou do vestido, ele é lindo mesmo. Tenho em três cores, e o tecido é bem fresquinho. Me conta: você prefere mais soltinho ou mais justo? Se quiser, eu separo uns modelos e te mando as fotos agora. Qualquer dúvida, pode me chamar, viu?'
const MIN_SECONDS = 10
const MAX_BYTES = 15 * 1024 * 1024

export function VoiceRecorder({ text, model, feeUsd, onCreated, onClose }) {
  const toast = useToast()
  const [name, setName] = useState('')
  const [audio, setAudio] = useState(null)
  const [recording, setRecording] = useState(false)
  const [noise, setNoise] = useState(false)
  const [allowed, setAllowed] = useState(false)
  const [saving, setSaving] = useState(false)
  const fileRef = useRef(null)

  useEffect(() => () => revokeAudioPreview(audio), [audio])

  const short = audio?.durationSeconds != null && audio.durationSeconds < MIN_SECONDS

  const pickFile = async (file) => {
    if (file.size > MAX_BYTES) {
      toast.error('Áudio grande demais. Limite: 15 MB.')
      return
    }
    try {
      setAudio(await blobToAudioAttachment(file))
    } catch (err) {
      toast.error(err?.message || 'Não deu para ler o arquivo.')
    }
  }

  const create = async () => {
    setSaving(true)
    try {
      const { data } = await agentsV2.cloneVoice({ nome: name, audioBase64: audio.base64, text, model, reduzirRuido: noise, autorizado: allowed })
      toast.success('Voz criada. A amostra está na lista.')
      onCreated(data)
    } catch (err) {
      toast.error(apiError(err, 'Não deu para criar a voz.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-5 border-t border-line pt-5">
      <div>
        <p className="text-sm font-semibold text-ink">Gravar minha voz</p>
        <p className="max-w-[68ch] text-sm text-ink2">Grave de 20 a 60 segundos (mínimo {MIN_SECONDS}), em lugar silencioso, falando como num áudio de WhatsApp. Pode ler este texto:</p>
      </div>
      <p className="max-w-[68ch] border-l-2 border-line pl-3.5 text-sm text-ink">{ROTEIRO}</p>
      <div className="flex min-h-[44px] flex-wrap items-center gap-2.5">
        <AudioRecorderButton disabled={saving} onRecorded={setAudio} onError={(m) => toast.error(m)} onRecordingChange={setRecording} />
        {!recording && (
          <>
            <span className="text-sm text-ink2">Toque no microfone para {audio ? 'gravar de novo' : 'gravar'} ou</span>
            <Button size="sm" variant="secondary" disabled={saving} onClick={() => fileRef.current?.click()}>
              <Upload size={16} strokeWidth={1.6} aria-hidden /> Enviar arquivo
            </Button>
          </>
        )}
        <input ref={fileRef} type="file" aria-label="Arquivo de áudio" accept="audio/*,.mp3,.m4a,.wav" className="hidden" onChange={(e) => e.target.files?.[0] && pickFile(e.target.files[0]).finally(() => (e.target.value = ''))} />
      </div>
      {audio && !recording && <audio controls src={audio.previewUrl} className="h-10 w-full" />}
      {short && <p role="alert" className="text-sm text-err">Ficou com {audio.durationSeconds} segundos. Grave pelo menos {MIN_SECONDS}.</p>}
      <Field label="Nome da voz">
        <TextInput value={name} onChange={setName} placeholder="Ex.: Marina" maxLength={40} />
      </Field>
      <Switch checked={noise} onChange={setNoise} label="Reduzir ruído de fundo (só se a gravação tiver barulho)" />
      <CheckRow
        className="px-0"
        checked={allowed}
        onChange={setAllowed}
        label="Esta voz é minha, ou a pessoa me autorizou a criar uma cópia dela com IA."
        hint="O áudio será enviado à MiniMax. O painel não guarda a gravação."
      />
      <p className="max-w-[68ch] text-xs text-ink3">
        Criar e ouvir a amostra gasta só as letras da frase. A taxa de US$ {feeUsd.toFixed(2).replace('.', ',')} da MiniMax é cobrada no primeiro uso da voz. Sem uso em 7 dias, a MiniMax apaga a voz.
      </p>
      <div className="flex gap-2">
        <Button disabled={recording || !audio || short || !name.trim() || name.trim().length > 40 || !allowed} loading={saving} onClick={create}>
          {saving ? 'Criando voz' : 'Criar voz'}
        </Button>
        <Button variant="ghost" disabled={saving || recording} onClick={onClose}>
          Fechar
        </Button>
      </div>
    </div>
  )
}
