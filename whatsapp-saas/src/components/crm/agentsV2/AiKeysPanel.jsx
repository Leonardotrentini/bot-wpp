// Chaves de IA da empresa e limite de gasto. Usado em Agentes de IA e pronto para Ajustes.
import { useState } from 'react'
import { CircleAlert, CircleCheck, CircleDashed, CircleX } from 'lucide-react'
import { Button } from '../../common/Button.jsx'
import { ConfirmModal } from '../../common/Modal.jsx'
import { useToast } from '../../../contexts/ToastContext.jsx'
import { agentsV2, apiError } from '../../../services/agentsV2Api.js'
import { Field, Grid, NumberInput, SectionCard, SelectInput, TextInput } from './ui.jsx'
import { VoicePreview } from './VoicePreview.jsx'

const PROVIDERS = [
  ['anthropic', 'Anthropic', 'Modelos Claude, para conversar.', 'sk-ant-…'],
  ['openai', 'OpenAI', 'Modelos GPT, áudio e imagem.', 'sk-…'],
  ['minimax', 'MiniMax', 'Voz do agente.', 'Cole a chave aqui'],
]

function situation(st, outras) {
  if (!st?.configured) return outras.length ? ['Conectada em outro lugar', 'text-warn', CircleAlert] : ['Não conectada', 'text-ink3', CircleDashed]
  if (st.status === 'invalida') return [`Final ${st.last4 || ''}, recusada`, 'text-err', CircleX]
  if (/^(sem_|erro_)/.test(String(st.status || ''))) return [`Final ${st.last4 || ''}, ainda não conferida`, 'text-warn', CircleAlert]
  return [`Final ${st.last4 || ''}, funcionando`, 'text-go', CircleCheck]
}

export function KeyRow({ label, hint, placeholder, info, outras = [], onSave, onRemove, busy }) {
  const [val, setVal] = useState('')
  const [open, setOpen] = useState(false)
  const [text, tone, Icon] = situation(info, outras)
  const cancel = () => {
    setVal('')
    setOpen(false)
  }
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-48">
          <p className="text-sm font-semibold text-ink">{label}</p>
          <p className="text-xs text-ink3">{hint}</p>
          <p className="mt-0.5 flex items-center gap-1.5 text-sm text-ink2">
            <Icon size={16} strokeWidth={1.6} className={`shrink-0 ${tone}`} aria-hidden /> {text}
          </p>
        </div>
        {!open && (
          <div className="flex gap-1">
            {info?.configured && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={onRemove}>
                Remover
              </Button>
            )}
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => setOpen(true)}>
              {info?.configured ? 'Trocar' : 'Conectar'}
            </Button>
          </div>
        )}
      </div>
      {outras.length > 0 && (
        <p className="mt-1 text-xs text-ink3">
          Em uso: {outras.map((o) => `${o.onde} (final ${o.last4 || ''})`).join(', ')}.{!info?.configured && ' Os agentes novos não usam essa chave: conecte uma aqui.'}
        </p>
      )}
      {open && (
        <form
          className="mt-3 flex flex-wrap gap-2"
          onSubmit={async (e) => {
            e.preventDefault()
            if (val.trim() && (await onSave(val.trim()))) cancel()
          }}
        >
          <input type="text" autoComplete="username" value={label} readOnly hidden />
          <div className="min-w-[12rem] flex-1">
            <TextInput type="password" autoComplete="off" value={val} onChange={setVal} placeholder={placeholder} ariaLabel={`Chave ${label}`} />
          </div>
          <Button type="submit" loading={busy} disabled={!val.trim()}>
            {busy ? 'Conferindo' : 'Salvar chave'}
          </Button>
          <Button variant="ghost" onClick={cancel} disabled={busy}>
            Cancelar
          </Button>
        </form>
      )}
    </li>
  )
}

/** keys = resposta de agentsV2.keys(); onChanged recarrega quem usa. `extra` recebe a chave dos agentes antigos. */
export function AiKeysPanel({ keys, onChanged, extra = null }) {
  const toast = useToast()
  const [busy, setBusy] = useState(null)
  const [removing, setRemoving] = useState(null)
  const [budget, setBudget] = useState({ monthlyUsd: keys?.budget?.monthlyUsd ?? null, action: keys?.budget?.action || 'pausar' })

  const save = async (provider, apiKey) => {
    setBusy(provider)
    try {
      const { data } = await agentsV2.saveKey(provider, apiKey)
      if (data.probe?.status === 'ok') toast.success('Chave salva e conferida.')
      else if (data.probe?.status === 'invalida') toast.error(provider === 'minimax' ? 'A MiniMax recusou esta chave. Confira se copiou inteira.' : 'Esta chave foi recusada. O agente não liga com ela.')
      else toast.info('Chave salva, mas não deu para conferir agora.')
      await onChanged?.()
      return true
    } catch (err) {
      toast.error(apiError(err, 'Não deu para salvar a chave.'))
      return false
    } finally {
      setBusy(null)
    }
  }
  const remove = async () => {
    setBusy(removing)
    try {
      await agentsV2.removeKey(removing)
      toast.success('Chave removida.')
      await onChanged?.()
    } catch (err) {
      toast.error(apiError(err, 'Não deu para remover a chave.'))
    } finally {
      setBusy(null)
      setRemoving(null)
    }
  }
  const saveBudget = async () => {
    setBusy('budget')
    try {
      await agentsV2.saveBudget({ monthlyUsd: budget.monthlyUsd, action: budget.action })
      toast.success('Limite de gasto salvo.')
      await onChanged?.()
    } catch (err) {
      toast.error(apiError(err, 'Não deu para salvar o limite.'))
    } finally {
      setBusy(null)
    }
  }

  const mm = keys?.minimax
  return (
    <div className="space-y-8">
      <div>
        <p className="max-w-[68ch] text-sm text-ink2">Cada empresa usa a própria conta de IA. Sem a chave certa o agente não liga.</p>
        <ul className="mt-3 divide-y divide-line border-y border-line">
          {PROVIDERS.map(([p, label, hint, placeholder]) => (
            <KeyRow key={p} label={label} hint={hint} placeholder={placeholder} info={keys?.[p]} outras={keys?.outras?.[p]} busy={busy === p} onSave={(k) => save(p, k)} onRemove={() => setRemoving(p)} />
          ))}
          {extra}
        </ul>
        {mm?.configured && mm.status !== 'invalida' && (
          <div className="pt-4">
            <VoicePreview key={mm.checkedAt} />
          </div>
        )}
      </div>
      <SectionCard title="Limite de gasto" description="Avisa em 80% do limite.">
        <Grid>
          <Field label="Por mês, em dólar" hint="Vazio: sem limite.">
            <NumberInput value={budget.monthlyUsd} onChange={(v) => setBudget((b) => ({ ...b, monthlyUsd: v }))} min={1} step={1} />
          </Field>
          <Field label="Quando chegar ao limite">
            <SelectInput
              value={budget.action}
              onChange={(v) => setBudget((b) => ({ ...b, action: v || 'pausar' }))}
              options={[
                { value: 'pausar', label: 'Parar os agentes' },
                { value: 'so_responder', label: 'Só responder, sem retomar contato' },
              ]}
            />
          </Field>
        </Grid>
        <Button variant="secondary" onClick={saveBudget} loading={busy === 'budget'}>
          Salvar limite
        </Button>
      </SectionCard>
      <ConfirmModal
        isOpen={Boolean(removing)}
        onClose={() => setRemoving(null)}
        onConfirm={remove}
        loading={Boolean(busy)}
        loadingLabel="Removendo"
        title="Remover chave"
        message={removing === 'minimax' ? 'Os agentes que usam esta chave passam a responder só em texto.' : 'Os agentes que usam esta chave param de responder.'}
        confirmLabel="Remover chave"
      />
    </div>
  )
}
