import { Fragment, useCallback, useState } from 'react'
import { Check, Minus, UserPlus } from 'lucide-react'
import { Button } from '../common/Button.jsx'
import { Card } from '../common/Card.jsx'
import { Input } from '../common/Input.jsx'
import { ConfirmModal, Modal } from '../common/Modal.jsx'
import { addAdminTeamMember, getAdminTeam, removeAdminTeamMember, setAdminTeamLevel } from '../../services/api.js'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { DataState, SelectField, selectClass } from './AdminUi.jsx'
import { errorMessage, fmtAgo, isEmail } from './adminFormat.js'
import { useAdminData } from './useAdminData.js'

export function AdminTeamTab() {
  const { user: me } = useAuth()
  const toast = useToast()
  const state = useAdminData(useCallback(() => getAdminTeam(), []))
  const [adding, setAdding] = useState(false)
  const [change, setChange] = useState(null)
  const [busy, setBusy] = useState(false)

  async function confirmChange() {
    setBusy(true)
    try {
      if (change.level) await setAdminTeamLevel(change.member.id, change.level.key)
      else await removeAdminTeamMember(change.member.id)
      toast.success(change.level ? 'Nível atualizado.' : 'Pessoa removida da equipe.')
      setChange(null)
      state.reload()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <DataState state={state}>
      {({ team, levels, permissions }) => {
        const groups = [...new Set(permissions.map((p) => p.group))]
        return (
          <>
            <Card>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-base font-semibold text-stone-100">Quem tem acesso à administração</h2>
                <Button onClick={() => setAdding(true)}>
                  <UserPlus className="h-4 w-4" /> Adicionar à equipe
                </Button>
              </div>
              <ul className="mt-3 divide-y divide-brand-800">
                {team.map((m) => (
                  <li key={m.id} className="flex flex-wrap items-center gap-3 py-3">
                    <div className="min-w-48 flex-1">
                      <p className="font-medium text-stone-100">
                        {m.name} {m.id === me.id && <span className="text-sm font-normal text-stone-400">(você)</span>}
                      </p>
                      <p className="text-sm text-stone-400">
                        {m.email} · Último acesso: {m.lastSeenAt ? fmtAgo(m.lastSeenAt) : 'ainda não registrado'}
                      </p>
                    </div>
                    {m.id === me.id ? (
                      <span className="text-sm text-stone-300">{m.levelLabel}</span>
                    ) : (
                      <>
                        <select
                          aria-label={`Nível de ${m.name}`}
                          className={selectClass}
                          value={m.level || ''}
                          onChange={(e) => setChange({ member: m, level: levels.find((l) => l.key === e.target.value) })}
                        >
                          {!m.level && <option value="">Sem nível</option>}
                          {levels.map((l) => (
                            <option key={l.key} value={l.key}>
                              {l.label}
                            </option>
                          ))}
                        </select>
                        <Button size="sm" variant="ghost" onClick={() => setChange({ member: m, level: null })}>
                          Remover
                        </Button>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </Card>

            <Card padding={false} className="overflow-x-auto">
              <h2 className="px-5 pt-5 text-base font-semibold text-stone-100">O que cada nível pode fazer</h2>
              <table className="mt-3 w-full text-left text-sm">
                <thead className="border-b border-brand-800 text-stone-300">
                  <tr>
                    <th className="px-5 py-3 font-medium">Permissão</th>
                    {levels.map((l) => (
                      <th key={l.key} className="px-3 py-3 text-center font-medium" title={l.description}>
                        {l.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {groups.map((g) => (
                    <Fragment key={g}>
                      <tr>
                        <th colSpan={levels.length + 1} className="px-5 pb-1 pt-4 text-left text-xs font-semibold text-stone-400">
                          {g}
                        </th>
                      </tr>
                      {permissions
                        .filter((p) => p.group === g)
                        .map((p) => (
                          <tr key={p.key} className="border-b border-brand-800/60 text-stone-300">
                            <td className="px-5 py-2">{p.label}</td>
                            {levels.map((l) => (
                              <td key={l.key} className="px-3 py-2 text-center">
                                {l.permissions.includes(p.key) ? (
                                  <Check className="mx-auto h-4 w-4 text-emerald-300" aria-label="Pode" />
                                ) : (
                                  <Minus className="mx-auto h-4 w-4 text-stone-600" aria-label="Não pode" />
                                )}
                              </td>
                            ))}
                          </tr>
                        ))}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </Card>

            {adding && (
              <AddTeamModal
                levels={levels}
                onClose={() => setAdding(false)}
                onDone={() => {
                  setAdding(false)
                  state.reload()
                }}
              />
            )}
            <ConfirmModal
              isOpen={Boolean(change)}
              onClose={() => setChange(null)}
              onConfirm={confirmChange}
              loading={busy}
              title={change?.level ? 'Mudar nível de acesso' : 'Remover da equipe'}
              confirmLabel={change?.level ? 'Mudar nível' : 'Remover'}
              message={
                change?.level
                  ? `${change.member.name} passa de ${change.member.levelLabel} para ${change.level.label}. ${change.level.description} Vale na hora.`
                  : `${change?.member.name} perde o acesso à administração na hora. A conta continua existindo como cliente comum.`
              }
            />
          </>
        )
      }}
    </DataState>
  )
}

function AddTeamModal({ levels, onClose, onDone }) {
  const toast = useToast()
  const [form, setForm] = useState({ email: '', level: 'SUPORTE', name: '', password: '' })
  const [needsAccount, setNeedsAccount] = useState(false)
  const [saving, setSaving] = useState(false)
  const bind = (k) => ({ value: form[k], onChange: (e) => setForm((f) => ({ ...f, [k]: e.target.value })) })
  const level = levels.find((l) => l.key === form.level)

  async function submit(e) {
    e.preventDefault()
    const email = form.email.trim().toLowerCase()
    if (!isEmail(email)) return toast.error('Informe um e-mail válido.')
    if (needsAccount && (form.name.trim().length < 2 || form.password.length < 8)) {
      return toast.error('Informe o nome e uma senha com pelo menos 8 caracteres.')
    }
    setSaving(true)
    try {
      const { data } = await addAdminTeamMember({
        email,
        level: form.level,
        ...(needsAccount ? { name: form.name.trim(), password: form.password } : {}),
      })
      toast.success(data.created ? 'Conta criada e colocada na equipe.' : 'Pessoa colocada na equipe.')
      onDone()
    } catch (err) {
      if (err?.response?.data?.error === 'NEEDS_ACCOUNT') setNeedsAccount(true)
      else toast.error(errorMessage(err))
      setSaving(false)
    }
  }

  return (
    <Modal isOpen onClose={() => !saving && onClose()} title="Adicionar à equipe">
      <form onSubmit={submit} className="space-y-4">
        <Input
          label="E-mail"
          type="email"
          autoFocus
          value={form.email}
          onChange={(e) => {
            setForm((f) => ({ ...f, email: e.target.value }))
            setNeedsAccount(false)
          }}
        />
        <div>
          <SelectField label="Nível de acesso" {...bind('level')}>
            {levels.map((l) => (
              <option key={l.key} value={l.key}>
                {l.label}
              </option>
            ))}
          </SelectField>
          <p className="mt-1.5 text-sm text-stone-400">{level?.description}</p>
        </div>
        {needsAccount && (
          <>
            <p className="text-sm text-stone-300">Este e-mail ainda não tem conta. Preencha os dados para criar uma.</p>
            <Input label="Nome" {...bind('name')} />
            <Input label="Senha inicial (mínimo 8 caracteres)" type="password" revealable autoComplete="new-password" {...bind('password')} />
          </>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" disabled={saving} onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? 'Salvando…' : needsAccount ? 'Criar conta e adicionar' : 'Adicionar à equipe'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
