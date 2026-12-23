import { useCallback, useState } from 'react'
import { Ban, Pencil, RotateCcw, Trash2, UserPlus } from 'lucide-react'
import { Badge } from '../common/Badge.jsx'
import { Button } from '../common/Button.jsx'
import { Input } from '../common/Input.jsx'
import { ConfirmModal, Modal } from '../common/Modal.jsx'
import {
  createAdminOrgMember,
  deleteAdminOrgMember,
  deleteAdminOrganization,
  getAdminCompany,
  patchAdminOrgMember,
  patchAdminOrganization,
  setAdminCompanySuspension,
} from '../../services/api.js'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { DataState, Drawer, EnterButtons, SelectField, Situation, Stat, SuspendModal, selectClass } from './AdminUi.jsx'
import { MessagesChart } from './MessagesChart.jsx'
import { EditUserModal } from './EditUserModal.jsx'
import { AUDIT_ACTIONS, WHATSAPP_STATE, errorMessage, fmtAgo, fmtDate, fmtDateTime, fmtMoney, fmtNumber, isEmail, plural } from './adminFormat.js'
import { useAdminData } from './useAdminData.js'
import { useEnterAccount } from './useEnterAccount.js'

export function AdminCompanyDrawer({ companyId, days, onClose, onChanged }) {
  const { can } = useAuth()
  const toast = useToast()
  const { enter, entering } = useEnterAccount()
  const state = useAdminData(useCallback(() => getAdminCompany(companyId, { days }), [companyId, days]))
  const [modal, setModal] = useState(null)
  const [busy, setBusy] = useState(false)
  const company = state.data?.company
  const closeModal = () => setModal(null)

  function changed() {
    setModal(null)
    state.reload()
    onChanged()
  }

  async function act(run, message) {
    setBusy(true)
    try {
      await run()
      toast.success(message)
      changed()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function removeCompany() {
    setBusy(true)
    try {
      await deleteAdminOrganization(companyId)
      toast.success('Empresa excluída.')
      onChanged()
      onClose()
    } catch (e) {
      toast.error(errorMessage(e))
      setBusy(false)
    }
  }

  return (
    <Drawer title={company?.name || 'Empresa'} onClose={onClose}>
      <DataState state={state}>
        {({ members, daily, audit }) => (
          <div className="space-y-6">
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <Situation situation={company.situation} />
                <span className="text-sm text-stone-400">
                  {company.suspendedReason ? `Motivo: ${company.suspendedReason}` : company.situation.reason || 'Tudo funcionando.'}
                </span>
              </div>
              <p className="text-sm text-stone-400">
                Cliente desde {fmtDate(company.createdAt)} · Plano {company.plan?.name || 'não definido'} · Último acesso{' '}
                {company.lastSeenAt ? fmtAgo(company.lastSeenAt) : 'ainda não registrado'}
              </p>
              <div className="flex flex-wrap gap-2">
                {!company.owner?.isStaff && <EnterButtons userId={company.owner?.id} onEnter={enter} disabled={entering} />}
                {can('companies.manage') && (
                  <Button size="sm" variant="secondary" onClick={() => setModal({ type: 'rename' })}>
                    <Pencil className="h-4 w-4" /> Renomear
                  </Button>
                )}
                {can('accounts.suspend') && !company.hasStaff && (
                  <Button size="sm" variant="secondary" onClick={() => setModal({ type: 'suspend' })}>
                    {company.suspendedAt ? <RotateCcw className="h-4 w-4" /> : <Ban className="h-4 w-4" />}
                    {company.suspendedAt ? 'Reativar' : 'Suspender'}
                  </Button>
                )}
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <Stat
                label={`Mensagens em ${days} dias`}
                value={fmtNumber(company.messages?.total)}
                current={company.messages?.total}
                previous={company.messages?.previous}
                detail={company.messages ? `${fmtNumber(company.messages.ai)} respondidas por IA` : 'Indisponível agora'}
              />
              <Stat label="Novos contatos" value={fmtNumber(company.contacts?.current)} current={company.contacts?.current} previous={company.contacts?.previous} />
              {can('revenue.view') && (
                <Stat
                  label="Vendas registradas"
                  value={fmtMoney(company.sales?.amount)}
                  current={company.sales?.amount}
                  previous={company.sales?.previousAmount}
                  detail={company.sales ? plural(company.sales.count, 'venda', 'vendas') : 'Indisponível agora'}
                />
              )}
              <Stat label="Última mensagem" value={company.lastMessageAt ? fmtAgo(company.lastMessageAt) : '—'} detail={company.lastMessageAt ? null : `Nenhuma nos últimos ${days * 2} dias`} />
            </div>

            <section>
              <h3 className="mb-2 text-base font-semibold text-stone-100">Mensagens por dia</h3>
              <MessagesChart daily={daily} height={190} />
            </section>

            <section>
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-base font-semibold text-stone-100">Pessoas ({members.length})</h3>
                {can('companies.manage') && (
                  <Button size="sm" variant="secondary" onClick={() => setModal({ type: 'add' })}>
                    <UserPlus className="h-4 w-4" /> Adicionar
                  </Button>
                )}
              </div>
              <ul className="divide-y divide-brand-800">
                {members.map((m) => (
                  <li key={m.userId} className="space-y-2 py-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="flex flex-wrap items-center gap-2 font-medium text-stone-100">
                          {m.name}
                          {m.isStaff && <Badge variant="warning">Equipe</Badge>}
                          {m.suspendedAt && <Badge variant="muted">Suspenso</Badge>}
                        </p>
                        <p className="truncate text-sm text-stone-400">{m.email}</p>
                      </div>
                      {can('companies.manage') ? (
                        <select
                          aria-label={`Papel de ${m.name}`}
                          className={selectClass}
                          value={m.role}
                          disabled={busy}
                          onChange={(e) => act(() => patchAdminOrgMember(companyId, m.userId, { role: e.target.value }), 'Papel atualizado.')}
                        >
                          <option value="OWNER">Dono</option>
                          <option value="SELLER">Vendedor</option>
                        </select>
                      ) : (
                        <span className="text-sm text-stone-400">{m.role === 'OWNER' ? 'Dono' : 'Vendedor'}</span>
                      )}
                    </div>
                    <p className="text-sm text-stone-400">
                      WhatsApp: {m.whatsapp ? `${WHATSAPP_STATE[m.whatsapp.state] || m.whatsapp.state}${m.whatsapp.phone ? ` (${m.whatsapp.phone})` : ''}` : 'nunca conectou'} · Acesso:{' '}
                      {m.lastSeenAt ? fmtAgo(m.lastSeenAt) : 'ainda não registrado'}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {!m.isStaff && <EnterButtons userId={m.userId} onEnter={enter} disabled={entering} />}
                      {can('users.manage') && (!m.isStaff || can('team.manage')) && (
                        <Button size="sm" variant="ghost" onClick={() => setModal({ type: 'edit', user: { id: m.userId, name: m.name, email: m.email } })}>
                          Editar
                        </Button>
                      )}
                      {can('companies.manage') && m.role === 'SELLER' && (
                        <Button size="sm" variant="ghost" onClick={() => setModal({ type: 'remove', member: m })}>
                          Remover da empresa
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
                {!members.length && <li className="py-4 text-sm text-stone-400">Ninguém tem acesso a esta empresa.</li>}
              </ul>
            </section>

            {audit && (
              <section>
                <h3 className="mb-2 text-base font-semibold text-stone-100">Últimas ações da equipe</h3>
                {audit.length ? (
                  <ul className="space-y-2 text-sm">
                    {audit.map((a) => (
                      <li key={a.id} className="flex justify-between gap-4 text-stone-300">
                        <span>
                          {a.actor.name}: {AUDIT_ACTIONS[a.action] || a.action}
                        </span>
                        <span className="shrink-0 text-stone-400">{fmtDateTime(a.createdAt)}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-stone-400">Nenhuma ação registrada.</p>
                )}
              </section>
            )}

            {can('accounts.delete') && !company.hasStaff && (
              <Button variant="danger" size="sm" onClick={() => setModal({ type: 'delete' })}>
                <Trash2 className="h-4 w-4" /> Excluir empresa
              </Button>
            )}
          </div>
        )}
      </DataState>

      {modal?.type === 'rename' && (
        <RenameModal name={company.name} busy={busy} onClose={closeModal} onSave={(name) => act(() => patchAdminOrganization(companyId, { name }), 'Nome atualizado.')} />
      )}
      {modal?.type === 'add' && (
        <AddMemberModal hasOwner={Boolean(company.owner)} busy={busy} onClose={closeModal} onSave={(body) => act(() => createAdminOrgMember(companyId, body), 'Pessoa adicionada.')} />
      )}
      {modal?.type === 'edit' && <EditUserModal user={modal.user} onClose={closeModal} onSaved={changed} />}
      {modal?.type === 'suspend' && (
        <SuspendModal
          target={{ kind: 'empresa', name: company.name, suspended: Boolean(company.suspendedAt), submit: (b) => setAdminCompanySuspension(companyId, b) }}
          onClose={closeModal}
          onDone={changed}
        />
      )}
      <ConfirmModal
        isOpen={modal?.type === 'remove'}
        onClose={closeModal}
        loading={busy}
        title="Remover da empresa"
        confirmLabel="Remover"
        message={`${modal?.member?.name} deixa de fazer parte desta empresa. A conta de login continua existindo.`}
        onConfirm={() => act(() => deleteAdminOrgMember(companyId, modal.member.userId), 'Pessoa removida da empresa.')}
      />
      <ConfirmModal
        isOpen={modal?.type === 'delete'}
        onClose={closeModal}
        loading={busy}
        title="Excluir empresa"
        confirmLabel="Excluir para sempre"
        requireTypedPhrase={company?.name.trim()}
        message={`Apaga "${company?.name}" e ${plural(company?.memberCount, 'conta', 'contas')}, com WhatsApp, CRM, grupos e automações. Não dá para desfazer. Para só bloquear o acesso, use Suspender.`}
        onConfirm={removeCompany}
      />
    </Drawer>
  )
}

function RenameModal({ name, busy, onClose, onSave }) {
  const [value, setValue] = useState(name)
  const valid = value.trim().length >= 2 && value.trim() !== name
  return (
    <Modal isOpen onClose={() => !busy && onClose()} title="Renomear empresa">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault()
          if (valid) onSave(value.trim())
        }}
      >
        <Input label="Nome" autoFocus value={value} onChange={(e) => setValue(e.target.value)} />
        <div className="flex justify-end">
          <Button type="submit" disabled={busy || !valid}>
            Salvar nome
          </Button>
        </div>
      </form>
    </Modal>
  )
}

function AddMemberModal({ hasOwner, busy, onClose, onSave }) {
  const toast = useToast()
  const [form, setForm] = useState({ name: '', email: '', password: '', role: hasOwner ? 'SELLER' : 'OWNER' })
  const bind = (k) => ({ value: form[k], onChange: (e) => setForm((f) => ({ ...f, [k]: e.target.value })) })
  return (
    <Modal isOpen onClose={() => !busy && onClose()} title="Adicionar pessoa">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault()
          const body = { ...form, name: form.name.trim(), email: form.email.trim().toLowerCase() }
          if (body.name.length < 2 || !isEmail(body.email) || body.password.length < 6) {
            return toast.error('Preencha nome, e-mail válido e senha com pelo menos 6 caracteres.')
          }
          onSave(body)
        }}
      >
        <Input label="Nome" autoFocus {...bind('name')} />
        <Input label="E-mail (login)" type="email" {...bind('email')} />
        <Input label="Senha inicial" type="password" revealable autoComplete="new-password" {...bind('password')} />
        <SelectField label="Papel" {...bind('role')}>
          <option value="SELLER">Vendedor</option>
          <option value="OWNER" disabled={hasOwner}>
            Dono{hasOwner ? ' (já existe)' : ''}
          </option>
        </SelectField>
        <div className="flex justify-end">
          <Button type="submit" disabled={busy}>
            {busy ? 'Adicionando…' : 'Adicionar pessoa'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
