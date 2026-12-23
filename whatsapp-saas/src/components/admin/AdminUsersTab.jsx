import { useCallback, useEffect, useState } from 'react'
import { Plus } from 'lucide-react'
import { Badge } from '../common/Badge.jsx'
import { Button } from '../common/Button.jsx'
import { Card } from '../common/Card.jsx'
import { Input } from '../common/Input.jsx'
import { ConfirmModal, Modal } from '../common/Modal.jsx'
import { Toggle } from '../common/Toggle.jsx'
import {
  createAdminUser,
  deleteAdminUser,
  getAdminPlans,
  getAdminUsers,
  patchAdminUser,
  patchAdminUserPlan,
  setAdminUserSuspension,
} from '../../services/api.js'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { DataState, EnterButtons, Pager, SearchBox, SuspendModal, actionCellClass, selectClass, tableCardClass, useDebounced } from './AdminUi.jsx'
import { EditUserModal } from './EditUserModal.jsx'
import { errorMessage, fmtAgo, fmtDate, isEmail } from './adminFormat.js'
import { useAdminData } from './useAdminData.js'
import { useEnterAccount } from './useEnterAccount.js'

export function AdminUsersTab() {
  const { can } = useAuth()
  const toast = useToast()
  const { enter, entering } = useEnterAccount()
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState('')
  const [page, setPage] = useState(1)
  const [modal, setModal] = useState(null)
  const [busy, setBusy] = useState(false)
  const [plans, setPlans] = useState([])
  const search = useDebounced(q.trim())
  const state = useAdminData(
    useCallback(() => getAdminUsers({ page, pageSize: 20, q: search || undefined, filter: filter || undefined }), [page, search, filter]),
  )
  const closeModal = () => setModal(null)

  useEffect(() => {
    if (!can('plans.manage')) return
    getAdminPlans()
      .then((r) => setPlans(r.data.plans || []))
      .catch((e) => toast.error(errorMessage(e, 'Não foi possível carregar os planos.')))
  }, [can, toast])

  function changed() {
    setModal(null)
    state.reload()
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

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <SearchBox
          value={q}
          onChange={(v) => {
            setQ(v)
            setPage(1)
          }}
          placeholder="Buscar nome, e-mail ou empresa"
        />
        <select
          aria-label="Filtro"
          className={selectClass}
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value)
            setPage(1)
          }}
        >
          <option value="">Todos os usuários</option>
          <option value="dormant">Sem acesso há 14 dias</option>
          <option value="no_whatsapp">Sem WhatsApp conectado</option>
          <option value="suspended">Suspensos</option>
          <option value="staff">Equipe da plataforma</option>
        </select>
        {can('users.manage') && (
          <Button className="ml-auto" onClick={() => setModal({ type: 'create' })}>
            <Plus className="h-4 w-4" /> Novo usuário
          </Button>
        )}
      </div>

      <DataState state={state}>
        {(d) => (
          <>
            <Card padding={false} className={tableCardClass}>
              <table className="w-full text-left text-sm">
                <thead className="border-b border-brand-800 text-stone-400">
                  <tr>
                    {['Usuário', 'Empresa', 'Plano', 'WhatsApp', 'Último acesso', 'Criado em'].map((h) => (
                      <th key={h} className={`whitespace-nowrap px-3 py-3 font-medium ${h === 'Criado em' ? 'hidden 2xl:table-cell' : ''}`}>
                        {h}
                      </th>
                    ))}
                    <th className={actionCellClass}>
                      <span className="sr-only">Ações</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-brand-800/80 text-stone-300">
                  {d.users.map((u) => {
                    const staff = u.role === 'ADMIN'
                    return (
                      <tr key={u.id} className="hover:bg-white/[0.03]">
                        <td className="px-3 py-3">
                          <p className="flex items-center gap-2 font-medium text-stone-100">
                            <span className="max-w-48 truncate" title={u.name}>{u.name}</span>
                            {staff && <Badge variant="warning" className="whitespace-nowrap">{u.staffLabel || 'Equipe'}</Badge>}
                            {(u.suspendedAt || u.organization?.suspended) && <Badge variant="muted" className="whitespace-nowrap">{u.suspendedAt ? 'Suspenso' : 'Empresa suspensa'}</Badge>}
                          </p>
                          <p className="text-xs text-stone-400">{u.email}</p>
                        </td>
                        <td className="px-3 py-3">
                          <span className="block max-w-44 truncate" title={u.organization?.name}>{u.organization?.name || '—'}</span>
                          {u.organization && <span className="block text-xs text-stone-400">{u.organization.role === 'OWNER' ? 'Dono' : 'Vendedor'}</span>}
                        </td>
                        <td className="px-3 py-3">
                          {can('plans.manage') && plans.length ? (
                            <select
                              aria-label={`Plano de ${u.name}`}
                              className={selectClass}
                              value={u.plan?.id || ''}
                              disabled={busy}
                              onChange={(e) => act(() => patchAdminUserPlan(u.id, e.target.value), 'Plano atualizado.')}
                            >
                              {!u.plan && <option value="">Sem plano</option>}
                              {plans.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.name}
                                </option>
                              ))}
                            </select>
                          ) : (
                            u.plan?.name || '—'
                          )}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3">{u.whatsappConnected == null ? 'Nunca conectou' : u.whatsappConnected ? 'Conectado' : 'Desconectado'}</td>
                        <td className="whitespace-nowrap px-3 py-3">{u.lastSeenAt ? fmtAgo(u.lastSeenAt) : '—'}</td>
                        <td className="hidden whitespace-nowrap px-3 py-3 2xl:table-cell">{fmtDate(u.createdAt)}</td>
                        <td className={actionCellClass}>
                          <div className="flex justify-end gap-2">
                            {!staff && <EnterButtons userId={u.id} onEnter={enter} disabled={entering} compact />}
                            {(can('users.manage') || can('features.manage') || can('accounts.suspend') || can('accounts.delete')) && (!staff || can('team.manage')) && (
                              <Button size="sm" variant="ghost" onClick={() => setModal({ type: 'manage', user: u })}>
                                Gerenciar
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              {!d.users.length && <p className="py-12 text-center text-sm text-stone-400">Nenhum usuário com esses filtros.</p>}
            </Card>
            <Pager page={d.page} pageSize={d.pageSize} total={d.total} onChange={setPage} />
          </>
        )}
      </DataState>

      {modal?.type === 'manage' && (
        <ManageUserModal
          user={modal.user}
          busy={busy}
          onClose={closeModal}
          onEdit={() => setModal({ type: 'edit', user: modal.user })}
          onSuspend={() => setModal({ type: 'suspend', user: modal.user })}
          onDelete={() => setModal({ type: 'delete', user: modal.user })}
          onFeature={(patch) => act(() => patchAdminUser(modal.user.id, patch), 'Recurso atualizado.')}
        />
      )}
      {modal?.type === 'edit' && <EditUserModal user={modal.user} onClose={closeModal} onSaved={changed} />}
      {modal?.type === 'suspend' && (
        <SuspendModal
          target={{ kind: 'usuario', name: modal.user.name, suspended: Boolean(modal.user.suspendedAt), submit: (b) => setAdminUserSuspension(modal.user.id, b) }}
          onClose={closeModal}
          onDone={changed}
        />
      )}
      {modal?.type === 'create' && <CreateUserModal busy={busy} onClose={closeModal} onSave={(b) => act(() => createAdminUser(b), 'Usuário criado.')} />}
      <ConfirmModal
        isOpen={modal?.type === 'delete'}
        onClose={closeModal}
        loading={busy}
        title="Excluir usuário"
        confirmLabel="Excluir para sempre"
        requireTypedPhrase="EXCLUIR"
        message={`Apaga "${modal?.user?.name}" (${modal?.user?.email}) com WhatsApp, CRM, grupos e automações. Não dá para desfazer. Para só bloquear o acesso, use Suspender.`}
        onConfirm={() => act(() => deleteAdminUser(modal.user.id), 'Usuário excluído.')}
      />
    </div>
  )
}

function ManageUserModal({ user, busy, onClose, onEdit, onSuspend, onDelete, onFeature }) {
  const { can } = useAuth()
  const staff = user.role === 'ADMIN'
  return (
    <Modal isOpen onClose={() => !busy && onClose()} title={user.name}>
      <div className="space-y-5">
        <p className="text-sm text-stone-400">{user.email}</p>
        {can('features.manage') && (
          <div className="space-y-4">
            <Feature
              title="Quadros"
              description={user.organization?.role === 'SELLER' ? 'Vem do dono da empresa. Ligue na conta do dono.' : 'Vários Kanbans para a empresa e os vendedores.'}
              checked={Boolean(user.quadrosHabilitado)}
              disabled={busy}
              onChange={(v) => onFeature({ quadrosHabilitado: v })}
            />
            <Feature
              title="Scanner"
              description="Autoriza a auditoria desta conta pelo Claude. Só e-mails autorizados no servidor podem mudar."
              checked={user.scannerEnabled}
              disabled={busy}
              onChange={(v) => onFeature({ scannerEnabled: v })}
            />
          </div>
        )}
        {staff && <p className="text-sm text-stone-400">Pessoa da equipe: para suspender ou excluir, tire da equipe antes.</p>}
        <div className="flex flex-wrap gap-2">
          {can('users.manage') && (
            <Button variant="secondary" size="sm" disabled={busy} onClick={onEdit}>
              Editar dados e senha
            </Button>
          )}
          {!staff && can('accounts.suspend') && (
            <Button variant="secondary" size="sm" disabled={busy} onClick={onSuspend}>
              {user.suspendedAt ? 'Reativar' : 'Suspender'}
            </Button>
          )}
          {!staff && can('accounts.delete') && (
            <Button variant="danger" size="sm" disabled={busy} onClick={onDelete}>
              Excluir
            </Button>
          )}
        </div>
      </div>
    </Modal>
  )
}

function Feature({ title, description, ...toggle }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div>
        <p className="text-sm font-medium text-stone-200">{title}</p>
        <p className="text-sm text-stone-400">{description}</p>
      </div>
      <Toggle {...toggle} />
    </div>
  )
}

function CreateUserModal({ busy, onClose, onSave }) {
  const toast = useToast()
  const [form, setForm] = useState({ name: '', email: '', password: '' })
  const bind = (k) => ({ value: form[k], onChange: (e) => setForm((f) => ({ ...f, [k]: e.target.value })) })
  return (
    <Modal isOpen onClose={() => !busy && onClose()} title="Novo usuário">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault()
          const body = { name: form.name.trim(), email: form.email.trim().toLowerCase(), password: form.password }
          if (body.name.length < 2 || !isEmail(body.email) || body.password.length < 6) {
            return toast.error('Preencha nome, e-mail válido e senha com pelo menos 6 caracteres.')
          }
          onSave(body)
        }}
      >
        <p className="text-sm text-stone-400">A pessoa vira dona de uma empresa nova com o nome dela. Para um vendedor, abra a empresa e use Adicionar.</p>
        <Input label="Nome" autoFocus {...bind('name')} />
        <Input label="E-mail (login)" type="email" {...bind('email')} />
        <Input label="Senha inicial" type="password" revealable autoComplete="new-password" {...bind('password')} />
        <div className="flex justify-end">
          <Button type="submit" disabled={busy}>
            {busy ? 'Criando…' : 'Criar usuário'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
