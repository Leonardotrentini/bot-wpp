import { useCallback, useEffect, useRef, useState } from 'react'
import { Banknote, Bell, ChevronDown, FileText, History, Pencil, ReceiptText, Trash2 } from 'lucide-react'
import { Button } from '../common/Button.jsx'
import { FieldError } from '../common/Field.jsx'
import { Input } from '../common/Input.jsx'
import { RowMenu } from './funnel/RowMenu.jsx'
import { ConfirmModal, Modal } from '../common/Modal.jsx'
import { Notice, ErrorState } from '../common/States.jsx'
import { ListSkeleton } from '../common/Skeleton.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import {
  cancelCrmContactReminder,
  confirmCrmContactPurchase,
  createCrmContactReminder,
  deleteCrmContactActivity,
  getCrmContactActivity,
  getMetaIntegration,
  saveCrmContactQuote,
  updateCrmContactActivity,
} from '../../services/api.js'
import { ensureNotificationPermission } from '../../lib/browserNotifications.js'
import { contactTitle } from '../../lib/contactDisplay.js'
import { dayTime, hhmm, money, moneyShort } from '../../lib/relativeTime.js'
import { OrcamentoDoContato } from './orcamento/OrcamentoDoContato.jsx'
import { BigAmount, CustomerType, goldMoment } from '../sales/SaleFields.jsx'
import { adsText } from '../chat/adsFeedback.js'
import { amountToInput, apiMessage, dateField, fieldsToIso, parseAmount, timeField } from '../chat/chatHelpers.js'

const EDITABLE = ['quote_saved', 'purchase_confirmed']
const ICONS = { quote_saved: Banknote, purchase_confirmed: ReceiptText, reminder_set: Bell, reminder_cancelled: Bell, reminder_triggered: Bell }
const VALUE_ERROR = 'Escreva um valor maior que zero.'
const validAmount = (n) => Number.isFinite(n) && n > 0

function SaleDialog({ contact, onClose, onContact, onConversation, onDialog, onSaved }) {
  const toast = useToast()
  const quote = contact.quote?.amount
  const [amount, setAmount] = useState(() => amountToInput(quote))
  const [type, setType] = useState(null)
  const [ticket, setTicket] = useState('')
  const [more, setMore] = useState(false)
  const [errors, setErrors] = useState({})
  const [saving, setSaving] = useState(false)
  const [counted, setCounted] = useState(false)
  const [sold, setSold] = useState(false)

  useEffect(() => {
    let alive = true
    getMetaIntegration()
      .then(({ data }) => {
        const i = data?.integration
        if (alive) setCounted(Boolean(i && i.enabled !== false && i.sendPurchases !== false && (i.connected || i.pixelId)))
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])

  const save = async () => {
    const value = parseAmount(amount)
    const next = { amount: validAmount(value) ? '' : VALUE_ERROR, type: type ? '' : 'Escolha uma das duas opções.' }
    setErrors(next)
    if (next.amount || next.type) return
    setSaving(true)
    try {
      const { data } = await confirmCrmContactPurchase(contact.id, { amount: value, ticket: ticket.trim() || null, customerType: type })
      setAmount(amountToInput(value))
      setSold(true)
      await goldMoment()
      if (data.contact) onContact(data.contact)
      if (data.conversation) onConversation(data.conversation)
      onClose()
      const ads = adsText(data.tracking, { scope: contact.id })
      const done = `Venda de ${moneyShort(value)} registrada`
      if (ads && !ads.ok) toast.success(`${done}, mas não contada nos anúncios.`, { action: { label: 'Ver detalhes', onClick: () => onDialog({ type: 'details', text: ads.detail }) } })
      else toast.success(ads ? `${done} e contada nos anúncios.` : `${done}.`, { action: { label: 'Ver venda', onClick: () => onDialog({ type: 'history', contactId: contact.id }) } })
      onSaved?.('sale')
    } catch (err) {
      setErrors({ save: apiMessage(err, 'Não deu para registrar a venda. Tente de novo.') })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      isOpen
      onClose={onClose}
      dismissible={!saving}
      title="Registrar venda"
      size="sm"
      footer={
        <Button size="lg" className="w-full" loading={saving && !sold} disabled={sold} onClick={save}>
          {sold ? 'Venda registrada' : saving ? 'Registrando' : 'Registrar venda'}
        </Button>
      }
    >
      <p className="text-sm text-ink2">{contactTitle(contact)}</p>
      <BigAmount label="Valor da venda" sold={sold} value={amount} onChange={(v) => { setAmount(v); setErrors((x) => ({ ...x, amount: '' })) }} error={errors.amount} hint={quote != null ? 'Valor do orçamento. Toque para mudar.' : 'Valor total da venda.'} />
      <CustomerType value={type} onChange={setType} error={errors.type && !type ? errors.type : ''} />
      <button type="button" aria-expanded={more} onClick={() => setMore((v) => !v)} className="mt-3 flex min-h-11 w-full items-center justify-between text-sm font-medium text-ink2 hover:text-ink">
        Nº do pedido
        <ChevronDown size={18} strokeWidth={1.6} className={`transition-transform duration-[180ms] ${more ? 'rotate-180' : ''}`} aria-hidden />
      </button>
      {more ? <Input aria-label="Número do pedido" value={ticket} onChange={(e) => setTicket(e.target.value)} placeholder="Opcional" /> : null}
      {counted ? <p className="mt-3 text-sm text-ink2">Esta venda também será contada nos seus anúncios.</p> : null}
      {errors.save ? (
        <Notice tone="err" title="A venda não foi registrada" className="mt-3">
          {errors.save}
        </Notice>
      ) : null}
    </Modal>
  )
}

function QuoteDialog({ contact, onClose, onContact, onDialog }) {
  const toast = useToast()
  const [amount, setAmount] = useState(() => amountToInput(contact.quote?.amount))
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const save = async () => {
    const value = parseAmount(amount)
    if (!validAmount(value)) return setError(VALUE_ERROR)
    setSaving(true)
    setError('')
    try {
      const { data } = await saveCrmContactQuote(contact.id, { amount: value })
      if (data.contact) onContact(data.contact)
      onClose()
      const ads = adsText(data.tracking, { scope: contact.id })
      if (ads && !ads.ok) toast.success('Orçamento salvo, mas não contado nos anúncios.', { action: { label: 'Ver detalhes', onClick: () => onDialog({ type: 'details', text: ads.detail }) } })
      else toast.success(ads ? 'Orçamento salvo e contado nos anúncios.' : 'Orçamento salvo.')
    } catch (err) {
      setError(apiMessage(err, 'Não deu para salvar. Tente de novo.'))
    } finally {
      setSaving(false)
    }
  }
  return (
    <Modal
      isOpen
      onClose={onClose}
      dismissible={!saving}
      title="Salvar orçamento"
      size="sm"
      footer={
        <Button size="lg" className="w-full" loading={saving} onClick={save}>
          {saving ? 'Salvando' : 'Salvar orçamento'}
        </Button>
      }
    >
      <p className="text-sm text-ink2">{contactTitle(contact)}</p>
      <BigAmount label="Valor do orçamento" value={amount} onChange={(v) => { setAmount(v); setError('') }} error={error} hint="Fica guardado e já vem preenchido na venda." />
      <Button variant="secondary" className="mt-4 w-full" disabled={saving} onClick={() => onDialog({ type: 'quotePdf', contactId: contact.id })}>
        <FileText size={18} strokeWidth={1.6} aria-hidden /> Montar orçamento em PDF
      </Button>
    </Modal>
  )
}

function reminderPresets(now = new Date()) {
  const at = (days, h) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, h)
  const monday = (8 - now.getDay()) % 7 || 7
  return [
    ['Em 1 hora', new Date(now.getTime() + 3_600_000)],
    ['Hoje às 17h', at(0, 17)],
    ['Amanhã às 9h', at(1, 9)],
    monday > 1 && ['Segunda às 9h', at(monday, 9)],
  ].filter((p) => p && p[1] > now)
}

/** Lembretes marcados deste contato: concluir ou adiar. */
export function PendingReminders({ contact, onContact }) {
  const toast = useToast()
  const [busy, setBusy] = useState(null)
  const finish = async (r) => {
    setBusy(r.id)
    try {
      const { data } = await cancelCrmContactReminder(contact.id, r.id)
      if (data.contact) onContact(data.contact)
      toast.success('Lembrete concluído.')
      window.dispatchEvent(new Event('vesto:attention'))
    } catch (err) {
      toast.error(apiMessage(err, 'Não deu para concluir o lembrete.'))
    } finally {
      setBusy(null)
    }
  }
  // Cria o novo antes de tirar o atual: se falhar, o atual continua valendo.
  const postpone = async (r) => {
    setBusy(r.id)
    try {
      const base = Math.max(Date.now(), new Date(r.scheduledAt).getTime())
      const at = new Date(base + 3_600_000)
      const created = await createCrmContactReminder(contact.id, { scheduledAt: at.toISOString(), note: r.note || null })
      if (created.data.contact) onContact(created.data.contact)
      const { data } = await cancelCrmContactReminder(contact.id, r.id)
      if (data.contact) onContact(data.contact)
      toast.success(`Adiado para ${dayTime(at)}.`)
      window.dispatchEvent(new Event('vesto:attention'))
    } catch (err) {
      toast.error(apiMessage(err, 'Não deu para adiar. O lembrete continua no horário de antes.'))
    } finally {
      setBusy(null)
    }
  }
  return (contact.reminders || []).map((r) => (
    <div key={r.id} className="py-1.5">
      <p className="text-sm font-medium text-ink">{r.note || 'Lembrete'}</p>
      <p className={`v-num text-sm ${new Date(r.scheduledAt) < new Date() ? 'text-warn' : 'text-ink2'}`}>{dayTime(r.scheduledAt)}</p>
      <div className="-ml-3 flex">
        <Button size="sm" variant="ghost" disabled={busy === r.id} onClick={() => finish(r)}>
          Concluir
        </Button>
        <Button size="sm" variant="ghost" disabled={busy === r.id} onClick={() => postpone(r)}>
          Adiar 1 h
        </Button>
      </div>
    </div>
  ))
}

function ReminderDialog({ contact, onClose, onContact, onSaved }) {
  const toast = useToast()
  const [presets] = useState(reminderPresets)
  const [when, setWhen] = useState(() => ({ date: dateField(presets[0][1]), time: timeField(presets[0][1]) }))
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    void ensureNotificationPermission()
  }, [])

  const save = async () => {
    const scheduledAt = fieldsToIso(when.date, when.time)
    if (!scheduledAt) return setError('Escolha o dia e a hora.')
    if (new Date(scheduledAt).getTime() < Date.now() - 60_000) return setError('Este horário já passou.')
    setSaving(true)
    setError('')
    try {
      const { data } = await createCrmContactReminder(contact.id, { scheduledAt, note: note.trim() || null })
      if (data.contact) onContact(data.contact)
      onClose()
      toast.success(`Lembrete para ${dayTime(scheduledAt)}.`)
      onSaved?.('reminder')
    } catch (err) {
      setError(apiMessage(err, 'Não deu para criar o lembrete. Tente de novo.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      isOpen
      onClose={onClose}
      dismissible={!saving}
      title="Criar lembrete"
      size="sm"
      footer={
        <Button size="lg" className="w-full" loading={saving} onClick={save}>
          {saving ? 'Criando' : 'Criar lembrete'}
        </Button>
      }
    >
      <p className="text-sm text-ink2">{contactTitle(contact)}</p>
      <div className="mt-3 grid grid-cols-2 gap-2" role="group" aria-label="Sugestões de horário">
        {presets.map(([label, date]) => {
          const on = when.date === dateField(date) && when.time === timeField(date)
          return (
            <button
              key={label}
              type="button"
              aria-pressed={on}
              onClick={() => {
                setWhen({ date: dateField(date), time: timeField(date) })
                setError('')
              }}
              className={`min-h-11 rounded-lg border px-2 text-sm transition-colors duration-[120ms] ${on ? 'border-go bg-sel font-semibold text-ink' : 'border-line font-medium text-ink2 hover:text-ink'}`}
            >
              {label}
            </button>
          )
        })}
      </div>
      <div className="mt-4 grid grid-cols-2 gap-2">
        <Input label="Dia" type="date" min={dateField(new Date())} value={when.date} onChange={(e) => setWhen((w) => ({ ...w, date: e.target.value }))} />
        <Input label="Hora" type="time" value={when.time} onChange={(e) => setWhen((w) => ({ ...w, time: e.target.value }))} />
      </div>
      <div className="mt-4">
        <Input label="O que fazer (opcional)" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Mandar a tabela nova" />
      </div>
      <FieldError>{error}</FieldError>
      {contact.reminders?.length ? (
        <div className="mt-5 border-t border-line pt-3">
          <p className="text-sm font-semibold text-ink">Já marcados</p>
          <PendingReminders contact={contact} onContact={onContact} />
        </div>
      ) : null}
    </Modal>
  )
}

function ActivityEditor({ contact, activity, title, extra, onClose, onContact, onSaved }) {
  const toast = useToast()
  const sale = activity.type === 'purchase_confirmed'
  const p = activity.payload || {}
  const at = new Date(activity.at)
  const [amount, setAmount] = useState(() => amountToInput(p.amount))
  const [ticket, setTicket] = useState(p.ticket || '')
  const [type, setType] = useState(['new', 'returning'].includes(p.customerType) ? p.customerType : null)
  const [when, setWhen] = useState({ date: dateField(at), time: timeField(at) })
  const [errors, setErrors] = useState({})
  const [saving, setSaving] = useState(false)

  const save = async () => {
    const value = parseAmount(amount)
    const iso = fieldsToIso(when.date, when.time)
    const next = { amount: validAmount(value) ? '' : VALUE_ERROR, at: iso ? '' : 'Escolha o dia e a hora.', type: !sale || type ? '' : 'Escolha uma das duas opções.' }
    setErrors(next)
    if (next.amount || next.at || next.type) return
    setSaving(true)
    try {
      const { data } = await updateCrmContactActivity(contact.id, activity.id, { amount: value, at: iso, ...(sale && { ticket: ticket.trim() || null, customerType: type }) })
      if (data.contact) onContact(data.contact)
      toast.success(sale ? 'Venda corrigida.' : 'Orçamento corrigido.')
      onSaved(data.activity || null)
    } catch (err) {
      setErrors({ save: apiMessage(err, 'Não deu para salvar. Tente de novo.') })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      isOpen
      onClose={onClose}
      dismissible={!saving}
      title={title}
      size="sm"
      footer={
        <>
          {extra || (
            <Button variant="ghost" onClick={onClose} disabled={saving}>
              Cancelar
            </Button>
          )}
          <Button loading={saving} onClick={save}>
            {saving ? 'Salvando' : 'Salvar'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <BigAmount label="Valor" value={amount} onChange={(v) => { setAmount(v); setErrors((x) => ({ ...x, amount: '' })) }} error={errors.amount} />
        <div>
          <div className="grid grid-cols-2 gap-2">
            <Input label="Dia" type="date" value={when.date} onChange={(e) => setWhen((w) => ({ ...w, date: e.target.value }))} />
            <Input label="Hora" type="time" value={when.time} onChange={(e) => setWhen((w) => ({ ...w, time: e.target.value }))} />
          </div>
          <FieldError>{errors.at}</FieldError>
        </div>
        {sale ? (
          <>
            <Input label="Nº do pedido (opcional)" value={ticket} onChange={(e) => setTicket(e.target.value)} />
            <CustomerType value={type} onChange={setType} error={errors.type && !type ? errors.type : ''} />
          </>
        ) : null}
        <p className="text-sm text-ink2">Corrige o registro aqui. O valor já enviado à Meta não muda.</p>
        {errors.save ? (
          <Notice tone="err" title="Nada foi mudado">
            {errors.save}
          </Notice>
        ) : null}
      </div>
    </Modal>
  )
}

/** Abre direto a última venda registrada. Sem achar, vai para o Histórico, nunca para uma venda nova. */
function EditSaleDialog({ contact, onClose, onContact, onDialog }) {
  const [sales, setSales] = useState(null)
  const openHistory = useRef(onDialog)
  useEffect(() => {
    openHistory.current = onDialog
  }, [onDialog])
  useEffect(() => {
    let alive = true
    getCrmContactActivity(contact.id)
      .then(({ data }) => {
        if (!alive) return
        const list = (data.activities || []).filter((a) => a.type === 'purchase_confirmed').sort((a, b) => new Date(b.at) - new Date(a.at))
        if (list.length) setSales(list)
        else openHistory.current({ type: 'history', hint: 'Escolha a venda que quer corrigir.' })
      })
      .catch(() => alive && openHistory.current({ type: 'history', hint: 'Escolha a venda que quer corrigir.' }))
    return () => {
      alive = false
    }
  }, [contact.id])

  if (!sales) {
    return (
      <Modal isOpen onClose={onClose} title="Editar a última venda" size="sm">
        <ListSkeleton rows={3} />
      </Modal>
    )
  }
  return (
    <ActivityEditor
      contact={contact}
      activity={sales[0]}
      title="Editar a última venda"
      extra={
        sales.length > 1 ? (
          <Button variant="ghost" onClick={() => onDialog({ type: 'history', hint: 'Escolha a venda que quer corrigir.' })}>
            Ver todas
          </Button>
        ) : null
      }
      onClose={onClose}
      onContact={onContact}
      onSaved={onClose}
    />
  )
}

function activityText(a) {
  const p = a.payload || {}
  if (a.type === 'quote_saved') return ['Orçamento salvo', p.amount != null ? money(p.amount) : '']
  if (a.type === 'purchase_confirmed') {
    const kind = { new: 'cliente novo', returning: 'já comprou antes' }[p.customerType]
    return ['Venda registrada', [p.amount != null && money(p.amount), p.ticket && `pedido ${p.ticket}`, kind].filter(Boolean).join(', ')]
  }
  if (a.type === 'reminder_set') return ['Lembrete criado', p.note || '']
  if (a.type === 'reminder_cancelled') return ['Lembrete concluído', p.note || '']
  if (a.type === 'reminder_triggered') return ['Lembrete avisou', p.note || '']
  const label = String(a.label || 'Registro').replace(/\blead\b/gi, 'contato')
  return [label.charAt(0).toUpperCase() + label.slice(1), p.note || '']
}

function HistoryDialog({ contact, hint, onClose, onContact }) {
  const toast = useToast()
  const [state, setState] = useState({ status: 'loading', items: [] })
  const [editing, setEditing] = useState(null)
  const [removing, setRemoving] = useState(null)
  const [busy, setBusy] = useState(false)
  const contactId = contact.id
  const contactRef = useRef(onContact)
  useEffect(() => {
    contactRef.current = onContact
  }, [onContact])

  const load = useCallback(async () => {
    setState((s) => ({ ...s, status: 'loading' }))
    try {
      const { data } = await getCrmContactActivity(contactId)
      setState({ status: 'ready', items: data.activities || [] })
      if (data.contact) contactRef.current(data.contact)
    } catch (err) {
      setState({ status: 'error', items: [], message: apiMessage(err, 'Pode ser a conexão.') })
    }
  }, [contactId])
  useEffect(() => {
    load()
  }, [load])

  const remove = async () => {
    setBusy(true)
    try {
      const { data } = await deleteCrmContactActivity(contactId, removing.id)
      setState((s) => ({ ...s, items: s.items.filter((a) => a.id !== removing.id) }))
      if (data.contact) onContact(data.contact)
      toast.success('Registro removido.')
      setRemoving(null)
    } catch (err) {
      toast.error(apiMessage(err, 'Não deu para remover.'))
    } finally {
      setBusy(false)
    }
  }

  const groups = []
  for (const a of state.items) {
    const day = dayTime(a.at).split(',')[0]
    if (groups.at(-1)?.day !== day) groups.push({ day, items: [] })
    groups.at(-1).items.push(a)
  }

  return (
    <>
      <Modal isOpen onClose={onClose} title="Histórico" size="md">
        <p className="mb-3 text-sm text-ink2">{hint || contactTitle(contact)}</p>
        {state.status === 'loading' ? (
          <ListSkeleton rows={4} />
        ) : state.status === 'error' ? (
          <ErrorState title="Não deu para carregar o histórico" onRetry={load}>
            {state.message}
          </ErrorState>
        ) : !groups.length ? (
          <p className="py-6 text-center text-sm text-ink2">Orçamentos, vendas e lembretes deste contato aparecem aqui.</p>
        ) : (
          groups.map((g) => (
            <div key={`${g.day}-${g.items[0].id}`} className="mb-3">
              <p className="mb-1 text-xs text-ink3 first-letter:uppercase">{g.day}</p>
              <ul>
                {g.items.map((a) => {
                  const Icon = ICONS[a.type] || History
                  const [title, detail] = activityText(a)
                  return (
                    <li key={a.id} className="flex items-center gap-3 border-b border-line py-2 last:border-0">
                      <Icon size={18} strokeWidth={1.6} className={`shrink-0 ${a.type === 'purchase_confirmed' ? 'text-gold' : 'text-ink3'}`} aria-hidden />
                      <span className="min-w-0 flex-1 text-sm">
                        <span className="block text-ink">{title}</span>
                        {detail ? <span className="v-num block break-words text-ink2">{detail}</span> : null}
                      </span>
                      <span className="v-num shrink-0 text-xs text-ink3">{hhmm(a.at)}</span>
                      <RowMenu
                        label={`Opções: ${title}`}
                        items={[
                          EDITABLE.includes(a.type) && { label: 'Editar', icon: Pencil, onSelect: () => setEditing(a) },
                          { label: 'Remover', icon: Trash2, danger: true, onSelect: () => setRemoving(a) },
                        ]}
                      />
                    </li>
                  )
                })}
              </ul>
            </div>
          ))
        )}
      </Modal>
      {editing ? (
        <ActivityEditor
          key={editing.id}
          contact={contact}
          activity={editing}
          title={editing.type === 'purchase_confirmed' ? 'Editar venda' : 'Editar orçamento'}
          onClose={() => setEditing(null)}
          onContact={onContact}
          onSaved={(updated) => {
            setEditing(null)
            if (updated) setState((s) => ({ ...s, items: s.items.map((a) => (a.id === updated.id ? updated : a)) }))
            else load()
          }}
        />
      ) : null}
      <ConfirmModal
        isOpen={Boolean(removing)}
        onClose={() => setRemoving(null)}
        onConfirm={remove}
        loading={busy}
        loadingLabel="Removendo"
        title="Remover do histórico"
        message={
          removing?.type === 'purchase_confirmed'
            ? `A venda de ${money(removing.payload?.amount)} sai dos números. O que já foi enviado à Meta não muda.`
            : `"${removing ? activityText(removing)[0] : ''}" sai do histórico deste contato. Isso não tem volta.`
        }
        confirmLabel="Remover"
      />
    </>
  )
}

/** As janelas de negócio do contato: venda, orçamento, lembrete, histórico e correção. */
export function ContactLeadActions({ contact, dialog, onDialog, onContact, onConversation, onSaved }) {
  const close = useCallback(() => onDialog(null), [onDialog])
  if (dialog?.type === 'details') {
    return (
      <Modal isOpen onClose={close} title="Sobre os anúncios" size="sm">
        <p className="text-sm leading-[21px] text-ink2">{dialog.text}</p>
      </Modal>
    )
  }
  if (!contact?.id || !dialog) return null
  const props = { contact, onClose: close, onContact, onConversation, onDialog, onSaved }
  if (dialog.type === 'sale') return <SaleDialog key={contact.id} {...props} />
  if (dialog.type === 'quote') return <QuoteDialog key={contact.id} {...props} />
  if (dialog.type === 'quotePdf') return <OrcamentoDoContato key={contact.id} contact={contact} onClose={close} onContact={onContact} />
  if (dialog.type === 'reminder') return <ReminderDialog key={contact.id} {...props} />
  if (dialog.type === 'editSale') return <EditSaleDialog key={contact.id} {...props} />
  if (dialog.type === 'history') return <HistoryDialog key={contact.id} hint={dialog.hint} {...props} />
  return null
}
