// "Voz": responder em áudio. Em teste: o servidor só envia áudio para os números de teste.
import { useEffect, useState } from 'react'
import { Volume2 } from 'lucide-react'
import { Button } from '../../common/Button.jsx'
import { useToast } from '../../../contexts/ToastContext.jsx'
import { agentsV2, apiError } from '../../../services/agentsV2Api.js'
import { Callout, Field, Grid, NumberInput, SectionCard, SelectInput, Switch } from './ui.jsx'
import { VoicePreview } from './VoicePreview.jsx'

const FRASE = 'Oi, tudo bem? Vi que você gostou do vestido, ele é lindo mesmo! Quer que eu separe uns modelos pra você?'
const VELOCIDADES = [0.8, 0.9, 1, 1.1, 1.2]
const nomeVelocidade = (v) => `${String(v).replace('.', ',')}x${v === 1 ? ' (normal)' : ''}`

export function VoiceReplyFields({ voz, piloto, set, meta, keys }) {
  const toast = useToast()
  const [voices, setVoices] = useState(null)
  const [loadError, setLoadError] = useState('')
  const [playing, setPlaying] = useState(false)
  const [sample, setSample] = useState(null)
  const [reload, setReload] = useState(0)
  const hasKey = Boolean(keys?.minimax?.configured)
  const canList = Boolean(voz.ativo && hasKey && meta?.isOwner)

  useEffect(() => {
    if (!canList) return undefined
    let alive = true
    agentsV2
      .voices()
      .then(({ data }) => {
        if (!alive) return
        setVoices(data.voices)
        setLoadError('')
      })
      .catch((err) => alive && setLoadError(apiError(err, 'Não deu para carregar as vozes.')))
    return () => {
      alive = false
    }
  }, [canList, reload])

  const models = meta?.voiceModels || []
  const price = models.find((m) => m.id === voz.modelo)?.perMillionChars
  const maxCost = price && voz.maxCaracteres ? ((price * voz.maxCaracteres) / 1e6).toFixed(3).replace('.', ',') : null
  const chosen = voices?.find((v) => v.id === voz.vozId)
  const missing = Boolean(voices && voz.vozId && !chosen)
  const options = (voices || []).map((v) => ({
    value: v.id,
    label: v.own ? `${v.name} (sua voz${v.pending ? ', ative antes em Minhas vozes' : ''})` : v.name,
    disabled: Boolean(v.pending),
  }))
  if (voz.vozId && !chosen) options.unshift({ value: voz.vozId, label: `${voz.vozNome || voz.vozId}${missing ? ' (não existe mais)' : ''}` })
  const speeds = [...new Set([...VELOCIDADES, voz.velocidade].filter(Boolean))].sort((a, b) => a - b)

  const pick = (id) => {
    set('midia.voz', { ...voz, vozId: id, vozNome: voices?.find((v) => v.id === id)?.name || '' })
    setSample(null)
  }

  const listen = async () => {
    setPlaying(true)
    try {
      const { data } = await agentsV2.previewVoice({ voiceId: voz.vozId, model: voz.modelo, velocidade: voz.velocidade, text: FRASE })
      setSample(`data:${data.mime};base64,${data.base64}`)
    } catch (err) {
      toast.error(apiError(err, 'Não deu para gerar o áudio.'))
    } finally {
      setPlaying(false)
    }
  }

  return (
    <SectionCard title="Voz" summary={voz.ativo ? `Responde em áudio${voz.vozNome ? ` com ${voz.vozNome}` : ''}` : 'Responde só em texto'} description="O agente responde com mensagem de voz, usando a MiniMax." paths={['midia.voz']}>
      <Callout tone="warn">
        Em teste: o áudio sai só para os números de teste.{voz.ativo && !piloto?.ativo ? ' Eles estão desligados em Onde atende, então o agente responde só em texto.' : ''}
      </Callout>
      <Switch checked={voz.ativo} onChange={(v) => set('midia.voz.ativo', v)} label="Responder em áudio" />
      {voz.ativo && (
        <>
          {!hasKey && <Callout tone="error">Falta a chave MiniMax da empresa. O dono conecta em Chaves de IA.</Callout>}
          {loadError && <Callout tone="error">{loadError}</Callout>}
          {missing && <Callout tone="error">A voz escolhida não existe mais na conta MiniMax. Escolha outra.</Callout>}
          <Field label="Quando usar" path="midia.voz.quando">
            <SelectInput
              value={voz.quando}
              onChange={(v) => set('midia.voz.quando', v)}
              options={[
                { value: 'lead_audio', label: 'Só quando o cliente mandar áudio (recomendado)' },
                { value: 'sempre', label: 'Sempre que a resposta couber nos limites' },
              ]}
            />
          </Field>
          <Grid>
            <Field label="Voz" path="midia.voz.vozId" hint={meta?.isOwner ? 'Suas vozes e as do catálogo em português.' : 'Só o dono da empresa escolhe a voz.'}>
              <SelectInput value={voz.vozId} onChange={pick} disabled={!voices} placeholder={canList && !voices && !loadError ? 'Carregando vozes…' : 'Escolha uma voz'} options={options} />
            </Field>
            <Field label="Qualidade" path="midia.voz.modelo">
              <SelectInput value={voz.modelo} onChange={(v) => set('midia.voz.modelo', v)} options={models.map((m) => ({ value: m.id, label: m.label }))} />
            </Field>
            <Field label="Velocidade da fala" path="midia.voz.velocidade">
              <SelectInput value={voz.velocidade} onChange={(v) => set('midia.voz.velocidade', Number(v))} options={speeds.map((v) => ({ value: v, label: nomeVelocidade(v) }))} />
            </Field>
            <Field label="Áudios por conversa por dia" hint="Passou do limite, responde em texto." path="midia.voz.limiteConversaDia">
              <NumberInput value={voz.limiteConversaDia} onChange={(v) => set('midia.voz.limiteConversaDia', v)} min={1} max={50} />
            </Field>
            <Field label="Tamanho máximo" hint={`Resposta maior vai em texto.${maxCost ? ` Um áudio desse tamanho custa cerca de US$ ${maxCost}.` : ''}`} path="midia.voz.maxCaracteres">
              <NumberInput value={voz.maxCaracteres} onChange={(v) => set('midia.voz.maxCaracteres', v)} min={50} max={1000} suffix="letras" />
            </Field>
          </Grid>
          {meta?.isOwner && (
            <div className="space-y-2">
              <Button size="sm" variant="secondary" disabled={!hasKey || !chosen || chosen.pending} loading={playing} onClick={listen}>
                {playing ? 'Gerando' : <><Volume2 size={16} strokeWidth={1.6} aria-hidden /> Ouvir com estas opções</>}
              </Button>
              <p className="text-xs text-ink3">Toca só aqui e gasta {FRASE.length} letras da conta MiniMax.</p>
              {sample && <audio controls autoPlay src={sample} className="h-10 w-full" />}
            </div>
          )}
          <p className="max-w-[68ch] text-sm text-ink2">Preço, link, Pix, endereço, prazo e qualquer número vão sempre em texto, para o cliente copiar e conferir. A primeira mensagem pronta e a passagem para uma pessoa também. Se a MiniMax falhar, a resposta vai em texto.</p>
        </>
      )}
      {meta?.isOwner && hasKey && keys.minimax.status !== 'invalida' && (
        <div className="border-t border-line pt-5">
          <VoicePreview key={keys.minimax.checkedAt} onChanged={() => setReload((n) => n + 1)} />
        </div>
      )}
    </SectionCard>
  )
}
