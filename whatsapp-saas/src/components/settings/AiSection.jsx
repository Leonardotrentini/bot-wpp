import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, KeyRound, Trash2 } from 'lucide-react'
import { useToast } from '../../contexts/ToastContext.jsx'
import { agentsV2, apiError } from '../../services/agentsV2Api.js'
import { deleteCrmAiSettings, getCrmAiSettings, saveCrmAiSettings } from '../../services/api.js'
import { parseMoney } from '../../lib/money.js'
import { Button, IconButton } from '../common/Button.jsx'
import { Input } from '../common/Input.jsx'
import { ConfirmModal, Modal } from '../common/Modal.jsx'
import { Select } from '../common/Select.jsx'
import { ListSkeleton } from '../common/Skeleton.jsx'
import { ErrorState } from '../common/States.jsx'
import { VoicePreview } from '../crm/agentsV2/VoicePreview.jsx'
import { SectionTitle } from '../layout/Page.jsx'
import { Row, RowList } from './parts.jsx'

const PROVIDERS = [
  { id: 'anthropic', name: 'Claude (Anthropic)', use: 'Conversa e decisões dos agentes', placeholder: 'sk-ant-…' },
  { id: 'openai', name: 'OpenAI', use: 'Áudio, imagem e modelos GPT', placeholder: 'sk-…' },
  { id: 'minimax', name: 'MiniMax', use: 'Voz do agente', placeholder: 'Cole a chave aqui' },
]
const LEGACY = { id: 'legacy', name: 'Chave dos agentes antigos', use: 'Agentes antigos, resumo de conversas e fluxos com IA', placeholder: 'sk-…' }

function KeyState({ info, others = [] }) {
  if (!info?.configured) {
    return others.length ? <>Sem chave aqui. Em uso: {others.map((o) => `${o.onde} (final ${o.last4 || '????'})`).join(', ')}. Os agentes novos não usam essa chave.</> : 'Sem chave'
  }
  if (info.status === 'invalida') {
    return <span className="inline-flex items-center gap-1.5 text-err"><AlertTriangle size={16} strokeWidth={1.6} aria-hidden /> Final {info.last4}, recusada</span>
  }
  const unchecked = /^(sem_|erro_)/.test(String(info.status || ''))
  return <>Final {info.last4}{unchecked ? ', ainda não conferida' : ''}</>
}

function KeyRow({ provider, info, others, onEdit, onRemove }) {
  return (
    <Row
      lead={<KeyRound size={20} strokeWidth={1.6} className="shrink-0 text-ink2 max-sm:hidden" aria-hidden />}
      title={provider.name}
      detail={<><span className="block">{provider.use}</span><span className="block"><KeyState info={info} others={others} /></span></>}
    >
      <span className="flex items-center gap-1">
        <Button variant="secondary" onClick={() => onEdit(provider)} aria-label={`${info?.configured ? 'Trocar' : 'Adicionar'} chave ${provider.name}`}>{info?.configured ? 'Trocar' : 'Adicionar'}</Button>
        {info?.configured ? <IconButton icon={Trash2} label={`Remover chave ${provider.name}`} onClick={() => onRemove(provider)} /> : null}
      </span>
    </Row>
  )
}

function KeyModal({ provider, onClose, onSave }) {
  const [value, setValue] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const submit = async (e) => {
    e.preventDefault()
    if (value.trim().length < 12) return setError('Cole a chave inteira.')
    setError('')
    setSaving(true)
    const problem = await onSave(provider, value.trim())
    setSaving(false)
    if (problem) setError(problem)
    return undefined
  }
  return (
    <Modal isOpen onClose={() => !saving && onClose()} title={provider.name} size="sm" footer={<>
      <Button variant="ghost" onClick={onClose} disabled={saving}>Cancelar</Button>
      <Button type="submit" form="chave-ia" loading={saving}>{saving ? 'Conferindo' : 'Salvar chave'}</Button>
    </>}>
      <form id="chave-ia" onSubmit={submit}>
        <Input label="Chave" type="password" revealable autoComplete="off" placeholder={provider.placeholder} value={value} onChange={(e) => { setValue(e.target.value); setError('') }} error={error} data-autofocus />
        <p className="mt-2.5 text-sm text-ink2">Depois de salvar, só os quatro últimos caracteres aparecem.</p>
      </form>
    </Modal>
  )
}

function BudgetForm({ budget, onSaved }) {
  const toast = useToast()
  const saved = budget?.monthlyUsd == null ? '' : String(budget.monthlyUsd).replace('.', ',')
  const [amount, setAmount] = useState(saved)
  const [action, setAction] = useState(budget?.action || 'pausar')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const dirty = amount !== saved || action !== (budget?.action || 'pausar')
  const submit = async (e) => {
    e.preventDefault()
    const raw = amount.trim()
    const n = raw === '' ? null : raw.startsWith('-') ? NaN : parseMoney(raw)
    if (n !== null && !(n > 0)) return setError('Escreva um valor maior que zero ou deixe vazio.')
    setSaving(true)
    try {
      const { data } = await agentsV2.saveBudget({ monthlyUsd: n, action })
      onSaved(data?.budget || { monthlyUsd: n, action })
      toast.success(n === null ? 'Agora sem limite de gasto.' : 'Limite de gasto salvo.')
    } catch (err) {
      setError(apiError(err, 'Não deu para salvar o limite. Tente de novo.'))
    } finally {
      setSaving(false)
    }
    return undefined
  }
  return (
    <form onSubmit={submit} className="flex flex-wrap items-start gap-4">
      <div className="w-44 max-sm:w-full">
        <Input label="Limite por mês, em dólar" inputMode="decimal" placeholder="Sem limite" value={amount} onChange={(e) => { setAmount(e.target.value); setError('') }} error={error} />
      </div>
      <div className="w-80 max-sm:w-full">
        <Select label="Quando chegar no limite" value={action} onChange={(e) => setAction(e.target.value || 'pausar')}>
          <option value="pausar">Pausar os agentes</option>
          <option value="so_responder">Só responder, sem retomar contato</option>
        </Select>
      </div>
      <Button type="submit" variant="secondary" loading={saving} disabled={!dirty} className="mt-[26px] max-sm:mt-0">{saving ? 'Salvando' : 'Salvar limite'}</Button>
    </form>
  )
}

export function AiSection() {
  const toast = useToast()
  const [keys, setKeys] = useState(null)
  const [legacy, setLegacy] = useState(null)
  const [failed, setFailed] = useState(false)
  const [editing, setEditing] = useState(null)
  const [removing, setRemoving] = useState(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setFailed(false)
    const [k, l] = await Promise.allSettled([agentsV2.keys(), getCrmAiSettings()])
    if (k.status === 'fulfilled') setKeys(k.value.data)
    if (l.status === 'fulfilled') setLegacy(l.value.data)
    if (k.status === 'rejected' || l.status === 'rejected') setFailed(true)
  }, [])
  useEffect(() => {
    load()
  }, [load])

  const save = async (provider, value) => {
    try {
      if (provider.id === 'legacy') {
        const { data } = await saveCrmAiSettings({ apiKey: value })
        setLegacy(data)
        toast.success('Chave salva.')
      } else {
        const { data } = await agentsV2.saveKey(provider.id, value)
        setKeys((k) => ({ ...k, ...data, outras: data.outras || k?.outras }))
        const st = data.probe?.status
        if (st === 'invalida') return `${provider.name} recusou esta chave. Confira e cole de novo.`
        if (st === 'ok') toast.success('Chave salva e conferida.')
        else toast.info('Chave salva. Não deu para conferir agora.')
      }
      setEditing(null)
      load()
      return null
    } catch (err) {
      return apiError(err, 'Não deu para salvar a chave. Tente de novo.')
    }
  }
  const remove = async () => {
    setBusy(true)
    try {
      if (removing.id === 'legacy') await deleteCrmAiSettings()
      else await agentsV2.removeKey(removing.id)
      await load()
      toast.success('Chave removida.')
      setRemoving(null)
    } catch (err) {
      toast.error(apiError(err, 'Não deu para remover a chave. Tente de novo.'))
    } finally {
      setBusy(false)
    }
  }

  if (failed && !keys && !legacy) return <ErrorState onRetry={load} />
  if (!keys && !legacy && !failed) return <ListSkeleton rows={4} avatar={false} />
  return (
    <div className="space-y-8">
      <section>
        <SectionTitle>Chaves dos agentes</SectionTitle>
        {keys ? (
          <RowList>
            {PROVIDERS.map((p) => <KeyRow key={p.id} provider={p} info={keys[p.id]} others={keys.outras?.[p.id]} onEdit={setEditing} onRemove={setRemoving} />)}
          </RowList>
        ) : <ErrorState onRetry={load} className="!py-6" />}
      </section>
      {keys ? (
        <section>
          <SectionTitle>Limite de gasto</SectionTitle>
          <BudgetForm key={`${keys.budget?.monthlyUsd}-${keys.budget?.action}`} budget={keys.budget} onSaved={(budget) => setKeys((k) => ({ ...k, budget }))} />
        </section>
      ) : null}
      {keys?.minimax?.configured && keys.minimax.status !== 'invalida' ? (
        <section>
          <SectionTitle>Vozes</SectionTitle>
          <VoicePreview key={keys.minimax.checkedAt} />
        </section>
      ) : null}
      <section>
        <SectionTitle>Agentes antigos</SectionTitle>
        {legacy ? (
          <RowList><KeyRow provider={LEGACY} info={legacy} onEdit={setEditing} onRemove={setRemoving} /></RowList>
        ) : <ErrorState onRetry={load} className="!py-6" />}
      </section>
      {editing ? <KeyModal key={editing.id} provider={editing} onClose={() => setEditing(null)} onSave={save} /> : null}
      <ConfirmModal
        isOpen={Boolean(removing)}
        onClose={() => !busy && setRemoving(null)}
        onConfirm={remove}
        loading={busy}
        title={`Remover ${removing?.id === 'legacy' ? 'a chave dos agentes antigos' : `a chave ${removing?.name || ''}`}?`}
        message="Os agentes que usam esta chave param de responder."
        confirmLabel="Remover chave"
        loadingLabel="Removendo"
      />
    </div>
  )
}
