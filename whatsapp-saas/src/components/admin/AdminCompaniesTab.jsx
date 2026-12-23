import { useCallback, useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, Download, Plus } from 'lucide-react'
import { Button } from '../common/Button.jsx'
import { Card } from '../common/Card.jsx'
import { Input } from '../common/Input.jsx'
import { Modal } from '../common/Modal.jsx'
import { createAdminOrganization, getAdminCompanies } from '../../services/api.js'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { DataState, Delta, EnterButtons, PeriodPicker, SearchBox, Situation, actionCellClass, selectClass, tableCardClass } from './AdminUi.jsx'
import { AdminCompanyDrawer } from './AdminCompanyDrawer.jsx'
import { downloadCsv, errorMessage, fmtAgo, fmtDate, fmtMoney, fmtNumber, isEmail } from './adminFormat.js'
import { useAdminData } from './useAdminData.js'
import { useEnterAccount } from './useEnterAccount.js'

const SEVERITY = { critical: 0, warning: 1, ok: 2, muted: 3 }
const SORTS = {
  name: (c) => c.name.toLocaleLowerCase('pt-BR'),
  situation: (c) => SEVERITY[c.situation.level],
  messages: (c) => c.messages?.total ?? -1,
  contacts: (c) => c.contacts?.current ?? -1,
  sales: (c) => c.sales?.amount ?? -1,
  lastSeen: (c) => (c.lastSeenAt ? Date.parse(c.lastSeenAt) : 0),
  createdAt: (c) => Date.parse(c.createdAt),
}
const normalize = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

export function AdminCompaniesTab({ days, onDays, situation, onSituation, companyId, onOpenCompany, onCloseCompany }) {
  const { can } = useAuth()
  const { enter, entering } = useEnterAccount()
  const state = useAdminData(useCallback(() => getAdminCompanies({ days }), [days]))
  const [q, setQ] = useState('')
  const [sort, setSort] = useState({ key: 'situation', dir: 1 })
  const [creating, setCreating] = useState(false)
  const showSales = can('revenue.view')

  const companies = state.data?.companies
  const situations = useMemo(() => {
    const map = new Map()
    for (const c of companies || []) map.set(c.situation.key, { label: c.situation.label, count: (map.get(c.situation.key)?.count || 0) + 1 })
    return [...map]
  }, [companies])

  const rows = useMemo(() => {
    const term = normalize(q.trim())
    const pick = SORTS[sort.key]
    return (companies || [])
      .filter((c) => (!situation || c.situation.key === situation) && (!term || normalize(`${c.name} ${c.owner?.name} ${c.owner?.email}`).includes(term)))
      .sort((a, b) => {
        const x = pick(a)
        const y = pick(b)
        return (x < y ? -1 : x > y ? 1 : 0) * sort.dir || (b.messages?.total || 0) - (a.messages?.total || 0)
      })
  }, [companies, q, situation, sort])

  function exportCsv() {
    const header = ['Empresa', 'Dono', 'E-mail', 'Situação', 'Motivo', 'WhatsApps conectados', 'WhatsApps', `Mensagens ${days}d`, 'Período anterior', `Novos contatos ${days}d`]
    if (showSales) header.push(`Vendas ${days}d`, `Valor ${days}d (R$)`)
    header.push('Plano', 'Último acesso', 'Criada em')
    downloadCsv(
      `empresas-${new Date().toISOString().slice(0, 10)}.csv`,
      header,
      rows.map((c) => [
        c.name, c.owner?.name, c.owner?.email, c.situation.label, c.situation.reason, c.whatsapp.connected, c.whatsapp.total,
        c.messages?.total, c.messages?.previous, c.contacts?.current,
        ...(showSales ? [c.sales?.count, c.sales ? c.sales.amount.toFixed(2).replace('.', ',') : null] : []),
        c.plan?.name, c.lastSeenAt ? fmtDate(c.lastSeenAt) : '', fmtDate(c.createdAt),
      ]),
    )
  }

  const head = (id, label, right, extra = '') => {
    const active = sort.key === id
    const Icon = sort.dir === 1 ? ArrowUp : ArrowDown
    return (
      <th className={`px-3 py-3 font-medium ${right ? 'text-right' : ''} ${extra}`} aria-sort={active ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
        <button
          type="button"
          className="inline-flex items-center gap-1 whitespace-nowrap hover:text-ink max-lg:min-h-11"
          onClick={() => setSort({ key: id, dir: active ? -sort.dir : id === 'name' || id === 'situation' ? 1 : -1 })}
        >
          {label} {active && <Icon className="h-3.5 w-3.5" />}
        </button>
      </th>
    )
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <SearchBox value={q} onChange={setQ} placeholder="Buscar empresa, dono ou e-mail" />
        <select aria-label="Situação" className={selectClass} value={situation} onChange={(e) => onSituation(e.target.value)}>
          <option value="">Todas as situações</option>
          {situation && !situations.some(([k]) => k === situation) && <option value={situation}>Filtro atual (0)</option>}
          {situations.map(([key, s]) => (
            <option key={key} value={key}>
              {s.label} ({s.count})
            </option>
          ))}
        </select>
        <PeriodPicker days={days} onChange={onDays} />
        <div className="ml-auto flex gap-2">
          <Button variant="secondary" disabled={!rows.length} onClick={exportCsv}>
            <Download className="h-4 w-4" /> Exportar
          </Button>
          {can('companies.manage') && (
            <Button onClick={() => setCreating(true)}>
              <Plus className="h-4 w-4" /> Nova empresa
            </Button>
          )}
        </div>
      </div>

      <DataState state={state}>
        {() => (
          <Card padding={false} className={tableCardClass}>
            <table className="w-full text-left text-sm">
              <thead className="border-b border-line text-ink2">
                <tr>
                  {head('name', 'Empresa')}
                  {head('situation', 'Situação')}
                  <th className="px-3 py-3 font-medium max-lg:hidden">WhatsApp</th>
                  {head('messages', 'Mensagens', true, 'max-lg:hidden')}
                  {head('contacts', 'Contatos novos', true, 'max-lg:hidden')}
                  {showSales && head('sales', 'Vendas', true, 'max-lg:hidden')}
                  {head('lastSeen', 'Último acesso', false, 'max-lg:hidden')}
                  {head('createdAt', 'Criada em', false, 'hidden 2xl:table-cell')}
                  <th className={`${actionCellClass} max-lg:hidden`}>
                    <span className="sr-only">Ações</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line text-ink2">
                {rows.map((c) => (
                  <tr key={c.id} className="hover:bg-s2">
                    <td className="px-3 py-3">
                      <button type="button" className="block max-w-48 truncate text-left font-medium max-lg:min-h-11 text-ink hover:text-go hover:underline" onClick={() => onOpenCompany(c.id)}>
                        {c.name}
                      </button>
                      <span className="block max-w-48 truncate text-xs text-ink2">{c.owner?.email || 'Sem dono'}</span>
                    </td>
                    <td className="px-3 py-3">
                      <Situation situation={c.situation} />
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 tabular-nums max-lg:hidden">
                      {c.whatsapp.connected} de {c.whatsapp.total}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums max-lg:hidden">
                      {fmtNumber(c.messages?.total)} <Delta current={c.messages?.total} previous={c.messages?.previous} />
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums max-lg:hidden">{fmtNumber(c.contacts?.current)}</td>
                    {showSales && <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums max-lg:hidden">{fmtMoney(c.sales?.amount)}</td>}
                    <td className="whitespace-nowrap px-3 py-3 max-lg:hidden">{c.lastSeenAt ? fmtAgo(c.lastSeenAt) : '–'}</td>
                    <td className="hidden whitespace-nowrap px-3 py-3 2xl:table-cell">{fmtDate(c.createdAt)}</td>
                    <td className={`${actionCellClass} max-lg:hidden`}>
                      <div className="flex justify-end gap-2">
                        {!c.owner?.isStaff && <EnterButtons userId={c.owner?.id} onEnter={enter} disabled={entering} compact />}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!rows.length && <p className="py-12 text-center text-sm text-ink2">Nenhuma empresa com esses filtros.</p>}
          </Card>
        )}
      </DataState>

      {companyId && (
        <AdminCompanyDrawer key={companyId} companyId={companyId} days={days} onClose={onCloseCompany} onChanged={state.reload} />
      )}
      {creating && (
        <CreateCompanyModal
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false)
            state.reload()
            onOpenCompany(id)
          }}
        />
      )}
    </div>
  )
}

function CreateCompanyModal({ onClose, onCreated }) {
  const toast = useToast()
  const [form, setForm] = useState({ company: '', name: '', email: '', password: '' })
  const [saving, setSaving] = useState(false)
  const bind = (k) => ({ value: form[k], onChange: (e) => setForm((f) => ({ ...f, [k]: e.target.value })) })

  async function submit(e) {
    e.preventDefault()
    const owner = { name: form.name.trim(), email: form.email.trim().toLowerCase(), password: form.password }
    if (form.company.trim().length < 2) return toast.error('Informe o nome da empresa.')
    if (owner.name.length < 2) return toast.error('Informe o nome do dono.')
    if (!isEmail(owner.email)) return toast.error('Informe um e-mail válido para o dono.')
    if (owner.password.length < 6) return toast.error('A senha precisa de pelo menos 6 caracteres.')
    setSaving(true)
    try {
      const { data } = await createAdminOrganization({ name: form.company.trim(), owner })
      toast.success('Empresa criada.')
      onCreated(data.organization.id)
    } catch (err) {
      toast.error(errorMessage(err))
      setSaving(false)
    }
  }

  return (
    <Modal isOpen onClose={() => !saving && onClose()} title="Nova empresa">
      <form onSubmit={submit} className="space-y-4">
        <Input label="Nome da empresa" autoFocus {...bind('company')} />
        <Input label="Nome do dono" {...bind('name')} />
        <Input label="E-mail do dono (login)" type="email" {...bind('email')} />
        <Input label="Senha inicial" type="password" revealable autoComplete="new-password" {...bind('password')} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" disabled={saving} onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? 'Criando…' : 'Criar empresa'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
