import { ChevronDown, Search, UserPlus, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createCrmSale, getCrmConversations, getCrmStages, updateCrmContactActivity } from '../../services/api.js'
import { useToast } from '../../contexts/ToastContext.jsx'
import { brPhone, fromLocalInput, moneyInput, parseMoney, showPhone, toLocalInput } from '../../lib/money.js'
import { moneyShort } from '../../lib/relativeTime.js'
import { Button, IconButton } from '../common/Button.jsx'
import { FieldLabel } from '../common/Field.jsx'
import { Input } from '../common/Input.jsx'
import { Modal } from '../common/Modal.jsx'
import { Select } from '../common/Select.jsx'
import { Toggle } from '../common/Toggle.jsx'
import { UserAvatar } from '../common/UserAvatar.jsx'
import { adsText } from '../chat/adsFeedback.js'
import { BigAmount, CustomerType, goldMoment } from './SaleFields.jsx'

/** Registrar ou editar venda. `sale` presente = edição. */
export function SaleModal({ isOpen, sale, sellers = [], isOwner = false, onClose, onSaved }) {
  if (!isOpen) return null
  return <SaleForm key={sale?.id || 'nova'} sale={sale} sellers={sellers} isOwner={isOwner} onClose={onClose} onSaved={onSaved} />
}

function SaleForm({ sale, sellers, isOwner, onClose, onSaved }) {
  const toast = useToast()
  const editing = Boolean(sale)
  const [contact, setContact] = useState(null)
  const [name, setName] = useState('')
  const [amount, setAmount] = useState(moneyInput(sale?.amount))
  const [type, setType] = useState(sale?.customerType || null)
  const [ticket, setTicket] = useState(sale?.ticket || '')
  const [at, setAt] = useState(() => (editing ? toLocalInput(sale.confirmedAt) : ''))
  const [seller, setSeller] = useState('')
  const [details, setDetails] = useState(editing)
  const [closedStage, setClosedStage] = useState(null)
  const [moveToClosed, setMoveToClosed] = useState(true)
  const [errors, setErrors] = useState({})
  const [saving, setSaving] = useState(false)
  const [sold, setSold] = useState(false)
  const amountRef = useRef(null)

  useEffect(() => {
    if (editing) return undefined
    let alive = true
    getCrmStages().then(({ data }) => alive && setClosedStage([...(data?.stages || [])].sort((a, b) => a.sortOrder - b.sortOrder).find((s) => /fechado|ganho|vendido/i.test(String(s.name))) || null)).catch(() => {})
    return () => {
      alive = false
    }
  }, [editing])

  const owner = contact?.userId ? sellers.find((s) => s.userId === contact.userId) : null

  const submit = async (e) => {
    e?.preventDefault()
    const value = parseMoney(amount)
    const when = at ? fromLocalInput(at) : null
    const next = {
      contact: !editing && !contact ? 'Escolha o contato ou digite um telefone.' : '',
      amount: !(value > 0) ? 'Digite o valor da venda.' : '',
      type: !type ? 'Escolha uma opção.' : '',
      at: (editing && !when) || (when && Date.parse(when) > Date.now() + 60_000) ? 'A data precisa ser hoje ou antes.' : '',
    }
    setErrors(next)
    if (Object.values(next).some(Boolean)) {
      if (next.at) setDetails(true)
      return
    }
    setSaving(true)
    try {
      if (editing) {
        await updateCrmContactActivity(sale.contact.id, sale.id, { amount: value, ticket: ticket.trim() || null, customerType: type, at: when })
        toast.success('Venda atualizada.')
      } else {
        const { data } = await createCrmSale({
          contactId: contact.id || undefined,
          phone: contact.id ? undefined : contact.phone,
          name: contact.id ? undefined : name.trim() || undefined,
          amount: value,
          ticket: ticket.trim() || null,
          customerType: type,
          moveToClosed: Boolean(closedStage && moveToClosed),
          sellerUserId: isOwner && !contact.id && seller ? seller : undefined,
          at: when || undefined,
        })
        setAmount(moneyInput(value))
        setSold(true)
        await goldMoment()
        const ads = adsText(data?.tracking, { scope: contact.id || contact.phone })
        toast.success(`Venda de ${moneyShort(value)} registrada${ads ? (ads.ok ? ' e contada nos anúncios' : ', mas não contada nos anúncios') : ''}.${data?.contactCreated ? ' Contato criado.' : ''}`)
      }
      onSaved?.()
      onClose()
    } catch (err) {
      toast.error(err?.response?.data?.message || (editing ? 'Não deu para salvar a venda. Tente de novo.' : 'Não deu para registrar a venda. Tente de novo.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      isOpen
      onClose={onClose}
      dismissible={!saving}
      title={editing ? `Editar venda de ${sale.contact?.name || 'contato'}` : 'Registrar venda'}
      size="sm"
      footer={
        editing ? (
          <>
            <Button variant="ghost" onClick={onClose} disabled={saving}>Cancelar</Button>
            <Button onClick={submit} loading={saving}>{saving ? 'Salvando' : 'Salvar'}</Button>
          </>
        ) : (
          <Button size="lg" className="w-full" onClick={submit} loading={saving && !sold} disabled={sold}>{sold ? 'Venda registrada' : saving ? 'Registrando' : 'Registrar venda'}</Button>
        )
      }
    >
      <form onSubmit={submit} className="space-y-5 pt-1" noValidate>
        {editing ? null : contact ? (
          <div>
            <FieldLabel>Contato</FieldLabel>
            <div className="flex items-center gap-3 rounded-lg border border-line py-2 pl-3 pr-1.5">
              <UserAvatar name={contact.name} src={contact.avatarUrl} size="sm" autoFetch={false} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold">{contact.name || showPhone(contact.phone)}</p>
                {contact.name ? <p className="v-num text-xs text-ink2">{showPhone(contact.phone)}</p> : null}
              </div>
              <IconButton icon={X} size={18} label="Trocar contato" onClick={() => setContact(null)} />
            </div>
            {!contact.id ? <p className="mt-1.5 text-xs text-ink2">Este número ainda não está no CRM. Vamos criar o contato.</p> : null}
            {isOwner && owner && sellers.length > 1 ? <p className="mt-1.5 text-xs text-ink2">A venda entra na conta de {owner.name}, que atende este contato.</p> : null}
            {!contact.id ? (
              <div className="mt-3"><Input label="Nome" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="Como você conhece este cliente" /></div>
            ) : null}
          </div>
        ) : (
          <ContactPicker
            error={errors.contact}
            onPick={(c) => {
              setContact(c)
              setErrors((x) => ({ ...x, contact: '' }))
              if (c.bought) setType((t) => t || 'returning')
              setTimeout(() => amountRef.current?.focus(), 30)
            }}
          />
        )}
        <BigAmount
          label="Valor da venda"
          inputRef={amountRef}
          sold={sold}
          focusFirst={editing}
          value={amount}
          onChange={(v) => { setAmount(v); setErrors((x) => ({ ...x, amount: '' })) }}
          onBlur={() => parseMoney(amount) > 0 && setAmount(moneyInput(parseMoney(amount)))}
          error={errors.amount}
          hint={editing ? '' : 'Valor total da venda.'}
        />
        <CustomerType value={type} onChange={(v) => { setType(v); setErrors((x) => ({ ...x, type: '' })) }} error={errors.type} />
        {!editing && closedStage ? (
          <label className="flex min-h-11 cursor-pointer items-center gap-3">
            <span className="flex-1">Mover para {closedStage.name}</span>
            <Toggle checked={moveToClosed} onChange={setMoveToClosed} label={`Mover para ${closedStage.name}`} />
          </label>
        ) : null}
        {editing ? null : (
          <button type="button" aria-expanded={details} onClick={() => setDetails((v) => !v)} className="-my-1 flex min-h-9 items-center gap-1.5 font-semibold text-ink2 hover:text-ink max-lg:min-h-11">
            <ChevronDown size={18} strokeWidth={1.6} className={`transition-transform ${details ? 'rotate-180' : ''}`} aria-hidden />Data e nº do pedido
          </button>
        )}
        {details ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Input label="Data" type="datetime-local" value={at} max={toLocalInput()} onChange={(e) => setAt(e.target.value)} error={errors.at} />
            <Input label="Nº do pedido" value={ticket} maxLength={120} onChange={(e) => setTicket(e.target.value)} />
            {!editing && isOwner && sellers.length > 1 && !contact?.id ? (
              <div className="sm:col-span-2">
                <Select label="Vendedor" value={seller} onChange={(e) => setSeller(e.target.value)}>
                  <option value="">Eu</option>
                  {sellers.filter((s) => s.role !== 'OWNER').map((s) => <option key={s.userId} value={s.userId}>{s.name}</option>)}
                </Select>
              </div>
            ) : null}
          </div>
        ) : null}
        <button type="submit" className="hidden" tabIndex={-1} aria-hidden />
      </form>
    </Modal>
  )
}

function ContactPicker({ onPick, error }) {
  const [q, setQ] = useState('')
  const [state, setState] = useState({ q: '', rows: [], failed: false })
  const term = q.trim()
  useEffect(() => {
    if (term.length < 2) return undefined
    let alive = true
    const t = setTimeout(() => {
      getCrmConversations({ q: term, limit: 8, includeTotal: 0 })
        .then(({ data }) => alive && setState({ q: term, rows: data?.conversations || [], failed: false }))
        .catch(() => alive && setState({ q: term, rows: [], failed: true }))
    }, 300)
    return () => {
      alive = false
      clearTimeout(t)
    }
  }, [term])
  const ready = term.length >= 2 && state.q === term
  const phone = brPhone(term)
  const digits = phone.slice(-8)
  const known = ready && phone && state.rows.some((c) => String(c.contact?.phone || '').endsWith(digits))
  return (
    <div>
      <Input data-autofocus label="Contato" icon={Search} value={q} onChange={(e) => setQ(e.target.value)} enterKeyHint="search" placeholder="Nome ou telefone com DDD" autoComplete="off" error={error} />
      {term.length >= 2 ? (
        <ul className="mt-1.5 max-h-[240px] overflow-y-auto rounded-lg border border-line vg-scrollbar" aria-label="Contatos encontrados">
          {ready
            ? state.rows.map((c) => (
                <li key={c.id}>
                  <button type="button" onClick={() => onPick({ id: c.contact.id, name: c.contact.name, phone: c.contact.phone, avatarUrl: c.contact.avatarUrl, userId: c.userId, bought: Boolean(c.contact.purchase) })} className="flex min-h-12 w-full items-center gap-3 px-3 text-left hover:bg-s2 focus-visible:-outline-offset-2">
                    <UserAvatar name={c.contact?.name} src={c.contact?.avatarUrl} size="sm" autoFetch={false} />
                    <span className="min-w-0 flex-1"><span className="block truncate font-semibold">{c.contact?.name || showPhone(c.contact?.phone)}</span><span className="v-num block text-xs text-ink2">{showPhone(c.contact?.phone)}</span></span>
                  </button>
                </li>
              ))
            : <li className="px-3 py-3 text-ink2" role="status">Buscando…</li>}
          {ready && phone && !known ? (
            <li><button type="button" onClick={() => onPick({ id: null, name: '', phone })} className="flex min-h-12 w-full items-center gap-3 px-3 text-left font-semibold hover:bg-s2"><UserPlus size={20} strokeWidth={1.6} className="text-go" aria-hidden />Usar {showPhone(phone)}</button></li>
          ) : null}
          {ready && !state.rows.length && !phone ? <li className="px-3 py-3 text-ink2">{state.failed ? 'Não deu para buscar agora. Digite o telefone com DDD.' : 'Ninguém com esse nome. Digite o telefone com DDD.'}</li> : null}
        </ul>
      ) : null}
    </div>
  )
}
