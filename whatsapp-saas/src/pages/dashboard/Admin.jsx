import { useCallback, useEffect, useState } from 'react'
import { Eye, LogIn, LogOut, Pencil, Shield, Trash2, UserPlus, Building2, Settings2, Activity } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { Card } from '../../components/common/Card.jsx'
import { Button } from '../../components/common/Button.jsx'
import { Spinner } from '../../components/common/Spinner.jsx'
import { Input } from '../../components/common/Input.jsx'
import { Modal, ConfirmModal } from '../../components/common/Modal.jsx'
import { UserAvatar } from '../../components/common/UserAvatar.jsx'
import { AdminEvoUsageTab } from '../../components/admin/AdminEvoUsageTab.jsx'
import {
  createAdminUser,
  createAdminOrgMember,
  createAdminOrganization,
  backfillAdminOrganizations,
  deleteAdminOrgMember,
  deleteAdminOrganization,
  deleteAdminUser,
  getAdminOrganizations,
  getAdminOrganization,
  getAdminPlans,
  getAdminUsers,
  impersonateAdminUser,
  patchAdminOrgMember,
  patchAdminOrganization,
  patchAdminUser,
  patchAdminUserPlan,
} from '../../services/api.js'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'

export function Admin() {
  const toast = useToast()
  const navigate = useNavigate()
  const { setCurrentUser, refreshImpersonation, user: adminUser } = useAuth()
  const [loading, setLoading] = useState(true)
  const [users, setUsers] = useState([])
  const [plans, setPlans] = useState([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [q, setQ] = useState('')
  const [appliedQ, setAppliedQ] = useState('')
  const [savingId, setSavingId] = useState(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [editUser, setEditUser] = useState(null)
  const [editForm, setEditForm] = useState({ name: '', email: '', role: 'USER', planId: '' })
  const [editSaving, setEditSaving] = useState(false)
  const [deleteUser, setDeleteUser] = useState(null)
  const [deleteSaving, setDeleteSaving] = useState(false)
  const [deleteOrg, setDeleteOrg] = useState(null)
  const [deleteOrgSaving, setDeleteOrgSaving] = useState(false)
  const [removeMember, setRemoveMember] = useState(null)
  const [removeMemberSaving, setRemoveMemberSaving] = useState(false)
  const [viewAsId, setViewAsId] = useState(null)
  const [createForm, setCreateForm] = useState({
    name: '',
    email: '',
    password: '',
    role: 'USER',
  })
  const [tab, setTab] = useState('organizations')
  const [orgs, setOrgs] = useState([])
  const [orgsLoading, setOrgsLoading] = useState(false)
  const [orgQ, setOrgQ] = useState('')
  const [appliedOrgQ, setAppliedOrgQ] = useState('')
  const [manageOrg, setManageOrg] = useState(null)
  const [newOrgName, setNewOrgName] = useState('')
  const [newOrgOwner, setNewOrgOwner] = useState({ name: '', email: '', password: '' })
  const [creatingOrg, setCreatingOrg] = useState(false)
  const [renamingId, setRenamingId] = useState(null)
  const [renameValue, setRenameValue] = useState('')
  const [savingRenameId, setSavingRenameId] = useState(null)
  const [orgNameDraft, setOrgNameDraft] = useState('')
  const [savingOrgName, setSavingOrgName] = useState(false)
  const [memberForm, setMemberForm] = useState({ name: '', email: '', password: '', role: 'SELLER' })
  const [addingMember, setAddingMember] = useState(false)
  const [memberEdits, setMemberEdits] = useState({})
  const [savingMemberId, setSavingMemberId] = useState(null)

  function initMemberEdits(org) {
    setMemberEdits(
      Object.fromEntries(
        (org.members || []).map((m) => [
          m.userId,
          { name: m.name || '', email: m.email || '', password: '', role: m.role },
        ]),
      ),
    )
  }

  async function openManageOrg(org) {
    try {
      const { data } = await getAdminOrganization(org.id)
      const fresh = data.organization
      setManageOrg(fresh)
      setOrgNameDraft(fresh.name || '')
      initMemberEdits(fresh)
    } catch {
      setManageOrg(org)
      initMemberEdits(org)
    }
  }

  function updateMemberEdit(userId, patch) {
    setMemberEdits((prev) => ({
      ...prev,
      [userId]: { ...prev[userId], ...patch },
    }))
  }

  async function refreshManageOrg(orgId) {
      const { data } = await getAdminOrganizations({ q: appliedOrgQ.trim() || undefined, pageSize: 200 })
      const list = (data.organizations || []).slice().sort((a, b) => {
        const aAt = new Date(a.createdAt || 0).getTime()
        const bAt = new Date(b.createdAt || 0).getTime()
        if (bAt !== aAt) return bAt - aAt
        return String(a.name || '').localeCompare(String(b.name || ''), 'pt-BR')
      })
      setOrgs(list)
      const updated = list.find((o) => o.id === orgId)
    if (updated) {
      setManageOrg(updated)
      setOrgNameDraft(updated.name || '')
      initMemberEdits(updated)
    } else {
      setManageOrg(null)
    }
    await load()
  }

  async function onSaveOrgMember(userId) {
    const draft = memberEdits[userId]
    if (!draft || !manageOrg) return

    const name = draft.name.trim()
    const email = draft.email.trim().toLowerCase()
    if (name.length < 2) return toast.error('Nome deve ter pelo menos 2 caracteres.')
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return toast.error('E-mail inválido.')

    const original = manageOrg.members?.find((m) => m.userId === userId)
    const payload = { name, email }
    if (draft.password.trim().length >= 6) payload.password = draft.password.trim()

    setSavingMemberId(userId)
    try {
      await patchAdminUser(userId, payload)
      if (original && original.role !== draft.role) {
        await patchAdminOrgMember(manageOrg.id, userId, { role: draft.role })
      }
      toast.success('Acesso atualizado.')
      await refreshManageOrg(manageOrg.id)
    } catch (e) {
      toast.error(e.response?.data?.message || 'Falha ao salvar.')
    } finally {
      setSavingMemberId(null)
    }
  }

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const { data } = await getAdminUsers({ page, pageSize: 20, q: appliedQ.trim() || undefined })
      setUsers(data.users || [])
      setTotal(data.total ?? 0)
    } catch (e) {
      toast.error(e.response?.data?.message || 'Não foi possível carregar utilizadores.')
      setUsers([])
    } finally {
      setLoading(false)
    }
  }, [page, appliedQ, toast])

  useEffect(() => {
    load()
  }, [load])

  useEffect(() => {
    getAdminPlans()
      .then((r) => setPlans(r.data.plans || []))
      .catch(() => {})
  }, [])

  const loadOrgs = useCallback(async () => {
    setOrgsLoading(true)
    try {
      await backfillAdminOrganizations().catch(() => {})
      const { data } = await getAdminOrganizations({ q: appliedOrgQ.trim() || undefined, pageSize: 200 })
      const list = (data.organizations || []).slice().sort((a, b) => {
        const aAt = new Date(a.createdAt || 0).getTime()
        const bAt = new Date(b.createdAt || 0).getTime()
        if (bAt !== aAt) return bAt - aAt
        return String(a.name || '').localeCompare(String(b.name || ''), 'pt-BR')
      })
      setOrgs(list)
    } catch (e) {
      toast.error(e.response?.data?.message || 'Não foi possível carregar empresas.')
      setOrgs([])
    } finally {
      setOrgsLoading(false)
    }
  }, [appliedOrgQ, toast])

  useEffect(() => {
    if (tab === 'organizations') loadOrgs()
  }, [tab, loadOrgs])

  useEffect(() => {
    if (tab === 'organizations') {
      load()
    }
  }, [tab, load])

  async function onRoleChange(userId, role) {
    setSavingId(userId)
    try {
      await patchAdminUser(userId, { role })
      toast.success('Função atualizada.')
      await load()
    } catch (e) {
      toast.error(e.response?.data?.message || 'Erro ao atualizar.')
    } finally {
      setSavingId(null)
    }
  }

  async function onScannerToggle(u) {
    setSavingId(u.id)
    try {
      await patchAdminUser(u.id, { scannerEnabled: !u.scannerEnabled })
      toast.success(!u.scannerEnabled ? 'Scanner autorizado nesta conta.' : 'Scanner desligado nesta conta.')
      await load()
    } catch (e) {
      toast.error(e.response?.data?.message || 'Erro ao alterar scanner (allowlist).')
    } finally {
      setSavingId(null)
    }
  }

  async function onQuadrosToggle(u) {
    setSavingId(u.id)
    try {
      await patchAdminUser(u.id, { quadrosHabilitado: !u.quadrosHabilitado })
      toast.success(
        !u.quadrosHabilitado
          ? u.organization?.role === 'OWNER'
            ? 'Quadros ligados para a empresa (dono e vendedores).'
            : 'Quadros ligados nesta conta.'
          : 'Quadros desligados nesta conta.',
      )
      await load()
    } catch (e) {
      toast.error(e.response?.data?.message || 'Erro ao alterar Quadros.')
    } finally {
      setSavingId(null)
    }
  }

  async function onPlanChange(userId, planId) {
    if (!planId) return
    setSavingId(userId)
    try {
      await patchAdminUserPlan(userId, planId)
      toast.success('Plano atualizado.')
      await load()
    } catch (e) {
      toast.error(e.response?.data?.message || 'Erro ao atualizar plano.')
    } finally {
      setSavingId(null)
    }
  }

  function openEdit(u) {
    setEditUser(u)
    setEditForm({
      name: u.name || '',
      email: u.email || '',
      role: u.role || 'USER',
      planId: u.plan?.id || plans[0]?.id || '',
    })
  }

  async function saveEdit() {
    if (!editUser) return
    const name = editForm.name.trim()
    const email = editForm.email.trim().toLowerCase()
    if (name.length < 2) return toast.error('Nome deve ter pelo menos 2 caracteres.')
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return toast.error('Informe um e-mail válido.')

    setEditSaving(true)
    try {
      await patchAdminUser(editUser.id, { name, email, role: editForm.role })
      if (editForm.planId && editForm.planId !== editUser.plan?.id) {
        await patchAdminUserPlan(editUser.id, editForm.planId)
      }
      toast.success('Usuário atualizado.')
      setEditUser(null)
      await load()
    } catch (e) {
      toast.error(e.response?.data?.message || 'Falha ao salvar.')
    } finally {
      setEditSaving(false)
    }
  }

  async function confirmDelete() {
    if (!deleteUser) return
    setDeleteSaving(true)
    try {
      await deleteAdminUser(deleteUser.id)
      toast.success('Usuário excluído.')
      setDeleteUser(null)
      await load()
      await loadOrgs()
      if (manageOrg?.id) await refreshManageOrg(manageOrg.id).catch(() => setManageOrg(null))
    } catch (e) {
      toast.error(e.response?.data?.message || 'Falha ao excluir.')
    } finally {
      setDeleteSaving(false)
    }
  }

  async function onEnterAsUser(userId, label) {
    if (!userId) return toast.error('Conta indisponível.')
    setViewAsId(userId)
    try {
      const { user } = await impersonateAdminUser(userId)
      setCurrentUser(user)
      refreshImpersonation()
      toast.success(`Entrando na conta de ${label || user.name}`)
      navigate('/dashboard')
    } catch (e) {
      toast.error(e.response?.data?.message || 'Não foi possível acessar a conta.')
    } finally {
      setViewAsId(null)
    }
  }

  async function onViewAs(u) {
    if (u.role === 'ADMIN') {
      toast.error('Não é possível acessar a conta de outro administrador.')
      return
    }
    await onEnterAsUser(u.id, u.name)
  }

  function resetCreateForm() {
    setCreateForm({ name: '', email: '', password: '', role: 'USER' })
  }

  async function onCreateUser() {
    const name = createForm.name.trim()
    const email = createForm.email.trim().toLowerCase()
    const password = createForm.password
    if (name.length < 2) return toast.error('Nome deve ter pelo menos 2 caracteres.')
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return toast.error('Informe um login (e-mail) válido.')
    if (password.length < 6) return toast.error('Senha deve ter pelo menos 6 caracteres.')

    setCreating(true)
    try {
      await createAdminUser({ name, email, password, role: createForm.role })
      toast.success('Usuário criado com sucesso.')
      setCreateOpen(false)
      resetCreateForm()
      setPage(1)
      await load()
    } catch (e) {
      toast.error(e.response?.data?.message || 'Falha ao criar usuário.')
    } finally {
      setCreating(false)
    }
  }

  async function onCreateOrg() {
    const name = newOrgName.trim()
    const ownerName = newOrgOwner.name.trim()
    const ownerEmail = newOrgOwner.email.trim().toLowerCase()
    const ownerPassword = newOrgOwner.password
    if (name.length < 2) return toast.error('Informe o nome da empresa.')
    if (ownerName.length < 2) return toast.error('Informe o nome do dono.')
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ownerEmail)) return toast.error('Informe um e-mail válido para o dono.')
    if (ownerPassword.length < 6) return toast.error('Senha do dono deve ter pelo menos 6 caracteres.')
    setCreatingOrg(true)
    try {
      const { data } = await createAdminOrganization({
        name,
        owner: { name: ownerName, email: ownerEmail, password: ownerPassword },
      })
      toast.success('Empresa e usuário dono criados.')
      setNewOrgName('')
      setNewOrgOwner({ name: '', email: '', password: '' })
      await loadOrgs()
      const created = data?.organization
      if (created?.id) {
        setOrgs((prev) => {
          const rest = prev.filter((o) => o.id !== created.id)
          return [created, ...rest]
        })
      }
    } catch (e) {
      toast.error(e.response?.data?.message || 'Falha ao criar empresa.')
    } finally {
      setCreatingOrg(false)
    }
  }

  function startRename(org) {
    setRenamingId(org.id)
    setRenameValue(org.name || '')
  }

  async function saveOrgName(orgId, name) {
    const trimmed = String(name || '').trim()
    if (trimmed.length < 2) return toast.error('Nome da empresa deve ter pelo menos 2 caracteres.')
    setSavingRenameId(orgId)
    setSavingOrgName(true)
    try {
      const { data } = await patchAdminOrganization(orgId, { name: trimmed })
      const updated = data.organization
      setOrgs((prev) => prev.map((o) => (o.id === orgId ? { ...o, ...updated } : o)))
      if (manageOrg?.id === orgId) {
        setManageOrg((prev) => (prev ? { ...prev, ...updated } : prev))
        setOrgNameDraft(updated.name)
      }
      setRenamingId(null)
      toast.success('Nome da empresa atualizado.')
    } catch (e) {
      toast.error(e.response?.data?.message || 'Falha ao renomear empresa.')
    } finally {
      setSavingRenameId(null)
      setSavingOrgName(false)
    }
  }

  async function onAddOrgMember() {
    if (!manageOrg) return
    const name = memberForm.name.trim()
    const email = memberForm.email.trim().toLowerCase()
    const password = memberForm.password
    if (name.length < 2 || !email || password.length < 6) {
      return toast.error('Preencha nome, e-mail e senha (mín. 6 caracteres).')
    }
    setAddingMember(true)
    try {
      await createAdminOrgMember(manageOrg.id, {
        name,
        email,
        password,
        role: memberForm.role,
      })
      toast.success('Usuário adicionado à empresa.')
      setMemberForm({ name: '', email: '', password: '', role: 'SELLER' })
      await refreshManageOrg(manageOrg.id)
    } catch (e) {
      toast.error(e.response?.data?.message || 'Falha ao adicionar membro.')
    } finally {
      setAddingMember(false)
    }
  }

  async function onOrgMemberRoleChange(orgId, userId, role) {
    updateMemberEdit(userId, { role })
  }

  async function confirmDeleteOrg() {
    if (!deleteOrg) return
    setDeleteOrgSaving(true)
    try {
      await deleteAdminOrganization(deleteOrg.id)
      toast.success(`Empresa "${deleteOrg.name}" excluída.`)
      if (manageOrg?.id === deleteOrg.id) setManageOrg(null)
      setDeleteOrg(null)
      await loadOrgs()
      await load()
    } catch (e) {
      toast.error(e.response?.data?.message || 'Falha ao excluir a empresa.')
    } finally {
      setDeleteOrgSaving(false)
    }
  }

  async function confirmRemoveMember() {
    if (!removeMember) return
    setRemoveMemberSaving(true)
    try {
      await deleteAdminOrgMember(removeMember.orgId, removeMember.userId)
      toast.success('Membro removido da empresa.')
      const orgId = removeMember.orgId
      setRemoveMember(null)
      await refreshManageOrg(orgId)
    } catch (e) {
      toast.error(e.response?.data?.message || 'Falha ao remover membro.')
    } finally {
      setRemoveMemberSaving(false)
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent-500/15 text-accent-400">
            <Shield className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-semibold text-stone-50">Administração</h1>
            <p className="text-sm text-stone-500">Cada cliente é uma empresa — gerencie acessos dentro dela</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {tab === 'users' && (
            <Button variant="secondary" type="button" onClick={() => setCreateOpen(true)}>
              <UserPlus className="h-4 w-4" />
              Novo usuário
            </Button>
          )}
          {tab === 'users' && (
            <>
              <input
                type="search"
                placeholder="Pesquisar e-mail ou nome…"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                className="min-w-[200px] rounded-xl border border-brand-700 bg-brand-900/80 px-3 py-2 text-sm text-stone-200 placeholder:text-stone-600 focus:border-accent-500/50 focus:outline-none focus:ring-1 focus:ring-accent-500/30"
              />
              <Button
                variant="secondary"
                type="button"
                onClick={() => {
                  setAppliedQ(q)
                  setPage(1)
                }}
              >
                Pesquisar
              </Button>
            </>
          )}
        </div>
      </div>

      <div className="flex gap-2 border-b border-brand-800 pb-1">
        <button
          type="button"
          onClick={() => setTab('organizations')}
          className={`rounded-t-lg px-4 py-2 text-sm font-medium transition flex items-center gap-1.5 ${
            tab === 'organizations' ? 'bg-brand-900 text-accent-400 border border-brand-800 border-b-brand-900' : 'text-stone-500 hover:text-stone-200'
          }`}
        >
          <Building2 className="h-4 w-4" />
          Empresas
        </button>
        <button
          type="button"
          onClick={() => setTab('users')}
          className={`rounded-t-lg px-4 py-2 text-sm font-medium transition ${
            tab === 'users' ? 'bg-brand-900 text-accent-400 border border-brand-800 border-b-brand-900' : 'text-stone-500 hover:text-stone-200'
          }`}
        >
          Usuários
        </button>
        <button
          type="button"
          onClick={() => setTab('uso')}
          className={`rounded-t-lg px-4 py-2 text-sm font-medium transition flex items-center gap-1.5 ${
            tab === 'uso' ? 'bg-brand-900 text-accent-400 border border-brand-800 border-b-brand-900' : 'text-stone-500 hover:text-stone-200'
          }`}
        >
          <Activity className="h-4 w-4" />
          Uso / Performance
        </button>
      </div>

      {tab === 'uso' && <AdminEvoUsageTab />}

      {tab === 'users' && (
      <>
      <Card className="overflow-hidden p-0">
        {loading ? (
          <div className="flex justify-center py-16">
            <Spinner />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-brand-800 bg-brand-900/50 text-stone-400">
                <tr>
                  <th className="px-4 py-3 font-medium">Usuário</th>
                  <th className="px-4 py-3 font-medium">E-mail</th>
                  <th className="px-4 py-3 font-medium">Empresa</th>
                  <th className="px-4 py-3 font-medium">Papel empresa</th>
                  <th className="px-4 py-3 font-medium">Plano</th>
                  <th className="px-4 py-3 font-medium">Função</th>
                  <th className="px-4 py-3 font-medium" title="Opt-in LGPD para MCP Scanner">Scanner</th>
                  <th className="px-4 py-3 font-medium" title="Vários Kanbans por empresa (ligue no dono: vale para os vendedores)">
                    Quadros (beta)
                  </th>
                  <th className="px-4 py-3 font-medium">Registo</th>
                  <th className="px-4 py-3 font-medium text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-brand-800/80">
                {users.map((u) => (
                  <tr key={u.id} className="text-stone-300 hover:bg-white/[0.03]">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2 min-w-0">
                        <UserAvatar name={u.name} src={null} size="sm" className="rounded-lg" />
                        <span className="truncate font-medium text-stone-100">{u.name}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-stone-400">{u.email}</td>
                    <td className="px-4 py-3 text-stone-400">{u.organization?.name || '—'}</td>
                    <td className="px-4 py-3 text-stone-400">
                      {u.organization?.role === 'OWNER' ? 'Dono' : u.organization?.role === 'SELLER' ? 'Vendedor' : '—'}
                    </td>
                    <td className="px-4 py-3">
                      <select
                        value={u.plan?.id || ''}
                        disabled={savingId === u.id || plans.length === 0}
                        onChange={(e) => onPlanChange(u.id, e.target.value)}
                        className="rounded-lg border border-brand-700 bg-brand-950 px-2 py-1.5 text-xs text-stone-200 focus:border-accent-500/50 focus:outline-none"
                      >
                        {!u.plan?.id && <option value="">—</option>}
                        {plans.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-4 py-3">
                      <select
                        value={u.role}
                        disabled={savingId === u.id}
                        onChange={(e) => onRoleChange(u.id, e.target.value)}
                        className="rounded-lg border border-brand-700 bg-brand-950 px-2 py-1.5 text-xs text-stone-200 focus:border-accent-500/50 focus:outline-none"
                      >
                        <option value="USER">USER</option>
                        <option value="ADMIN">ADMIN</option>
                      </select>
                    </td>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        disabled={savingId === u.id}
                        onClick={() => onScannerToggle(u)}
                        className={`rounded-lg px-2 py-1 text-xs font-medium border transition ${
                          u.scannerEnabled
                            ? 'border-emerald-600/50 bg-emerald-500/15 text-emerald-300'
                            : 'border-brand-700 bg-brand-950 text-stone-400'
                        }`}
                        title="Liga/desliga auditoria MCP Scanner (só allowlist)"
                      >
                        {u.scannerEnabled ? 'ON' : 'OFF'}
                      </button>
                    </td>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        disabled={savingId === u.id}
                        onClick={() => onQuadrosToggle(u)}
                        className={`rounded-lg px-2 py-1 text-xs font-medium border transition ${
                          u.quadrosHabilitado
                            ? 'border-emerald-600/50 bg-emerald-500/15 text-emerald-300'
                            : 'border-brand-700 bg-brand-950 text-stone-400'
                        }`}
                        title={
                          u.organization?.role === 'SELLER'
                            ? 'Vendedor: os quadros vêm do dono da empresa. Ligue no dono.'
                            : 'Liga/desliga os Quadros (vários Kanbans) para esta conta e a equipe dela'
                        }
                      >
                        {u.quadrosHabilitado ? 'ON' : 'OFF'}
                      </button>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-stone-500">
                      {u.createdAt ? new Date(u.createdAt).toLocaleString('pt-BR') : '—'}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          className="rounded-lg p-2 text-stone-400 transition hover:bg-accent-500/10 hover:text-accent-300 disabled:opacity-50"
                          title="Ver conta do cliente"
                          aria-label="Ver conta do cliente"
                          disabled={viewAsId === u.id || u.role === 'ADMIN'}
                          onClick={() => onViewAs(u)}
                        >
                          <Eye className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          className="rounded-lg p-2 text-stone-400 transition hover:bg-white/5 hover:text-stone-50"
                          title="Editar usuário"
                          aria-label="Editar usuário"
                          onClick={() => openEdit(u)}
                        >
                          <Pencil className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          className="rounded-lg p-2 text-stone-400 transition hover:bg-red-500/10 hover:text-red-300 disabled:opacity-50"
                          title={u.id === adminUser?.id ? 'Você não pode excluir a própria conta' : 'Excluir usuário'}
                          aria-label="Excluir usuário"
                          disabled={u.id === adminUser?.id}
                          onClick={() => setDeleteUser(u)}
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {users.length === 0 && (
              <p className="py-12 text-center text-stone-500">Nenhum utilizador encontrado.</p>
            )}
          </div>
        )}
      </Card>

      {!loading && total > 20 && (
        <div className="flex justify-center gap-2">
          <Button variant="secondary" disabled={page <= 1} type="button" onClick={() => setPage((p) => p - 1)}>
            Anterior
          </Button>
          <span className="flex items-center px-3 text-sm text-stone-500">
            Página {page} — {total} total
          </span>
          <Button
            variant="secondary"
            disabled={page * 20 >= total}
            type="button"
            onClick={() => setPage((p) => p + 1)}
          >
            Seguinte
          </Button>
        </div>
      )}
      </>
      )}

      {tab === 'organizations' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-brand-800/80 bg-brand-900/40 px-4 py-3 text-sm text-stone-400">
            Cada linha é uma <strong className="text-stone-200">empresa</strong>. Ao criar, informe também o dono (login).
            Use o lápis para <strong className="text-stone-200">renomear</strong> e{' '}
            <strong className="text-stone-200">Gerenciar acessos</strong> para adicionar vendedores.
          </div>
          <Card className="p-4">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Input
                label="Nome da empresa"
                value={newOrgName}
                onChange={(e) => setNewOrgName(e.target.value)}
                placeholder="Ex.: Baseset"
              />
              <Input
                label="Nome do dono"
                value={newOrgOwner.name}
                onChange={(e) => setNewOrgOwner((f) => ({ ...f, name: e.target.value }))}
                placeholder="Ex.: George"
              />
              <Input
                label="E-mail (login)"
                type="email"
                value={newOrgOwner.email}
                onChange={(e) => setNewOrgOwner((f) => ({ ...f, email: e.target.value }))}
                placeholder="george@empresa.com"
              />
              <Input
                label="Senha"
                type="password"
                revealable
                value={newOrgOwner.password}
                onChange={(e) => setNewOrgOwner((f) => ({ ...f, password: e.target.value }))}
                placeholder="Mínimo 6 caracteres"
              />
            </div>
            <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <Button type="button" onClick={onCreateOrg} disabled={creatingOrg}>
                <UserPlus className="h-4 w-4" />
                {creatingOrg ? 'Criando…' : 'Criar empresa e dono'}
              </Button>
              <div className="flex flex-1 flex-col gap-2 sm:flex-row sm:items-center sm:justify-end">
                <input
                  type="search"
                  placeholder="Buscar empresa, dono ou e-mail…"
                  value={orgQ}
                  onChange={(e) => setOrgQ(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') setAppliedOrgQ(orgQ)
                  }}
                  className="min-w-[180px] rounded-xl border border-brand-700 bg-brand-900/80 px-3 py-2 text-sm text-stone-200"
                />
                <Button variant="secondary" type="button" onClick={() => setAppliedOrgQ(orgQ)}>
                  Buscar
                </Button>
              </div>
            </div>
          </Card>

          <Card className="overflow-hidden p-0">
            {orgsLoading ? (
              <div className="flex justify-center py-16">
                <Spinner />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-brand-800 bg-brand-900/50 text-stone-400">
                    <tr>
                      <th className="px-4 py-3 font-medium">Empresa</th>
                      <th className="px-4 py-3 font-medium">Dono</th>
                      <th className="px-4 py-3 font-medium">Membros</th>
                      <th className="px-4 py-3 font-medium text-right">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-brand-800/80">
                    {orgs.map((org) => (
                      <tr key={org.id} className="text-stone-300 hover:bg-white/[0.03]">
                        <td className="px-4 py-3 font-medium text-stone-100">
                          {renamingId === org.id ? (
                            <div className="flex min-w-[220px] items-center gap-2">
                              <input
                                value={renameValue}
                                onChange={(e) => setRenameValue(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') saveOrgName(org.id, renameValue)
                                  if (e.key === 'Escape') setRenamingId(null)
                                }}
                                className="w-full rounded-lg border border-brand-700 bg-brand-950 px-2 py-1.5 text-sm text-stone-100 outline-none focus:border-accent-500/60"
                                autoFocus
                              />
                              <Button
                                size="sm"
                                type="button"
                                disabled={savingRenameId === org.id}
                                onClick={() => saveOrgName(org.id, renameValue)}
                              >
                                {savingRenameId === org.id ? '…' : 'Salvar'}
                              </Button>
                              <Button size="sm" variant="ghost" type="button" onClick={() => setRenamingId(null)}>
                                Cancelar
                              </Button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-2">
                              <span>{org.name}</span>
                              {org.memberCount === 0 && (
                                <span className="text-xs text-amber-500">(vazia)</span>
                              )}
                              <button
                                type="button"
                                className="rounded-lg p-1 text-stone-500 transition hover:bg-white/5 hover:text-stone-100"
                                title="Renomear empresa"
                                aria-label="Renomear empresa"
                                onClick={() => startRename(org)}
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-stone-400">
                          {org.owner ? `${org.owner.name} (${org.owner.email})` : '—'}
                        </td>
                        <td className="px-4 py-3 text-stone-400">{org.memberCount}</td>
                        <td className="whitespace-nowrap px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <Button
                              size="sm"
                              type="button"
                              className="shrink-0"
                              disabled={!org.owner?.id || viewAsId === org.owner?.id}
                              title={org.owner ? `Entrar como ${org.owner.name}` : 'Empresa sem dono'}
                              onClick={() => onEnterAsUser(org.owner.id, org.owner.name)}
                            >
                              <LogIn className="h-4 w-4" />
                              Entrar
                            </Button>
                            <Button
                              size="sm"
                              variant="secondary"
                              type="button"
                              className="shrink-0"
                              title="Gerenciar acessos"
                              onClick={() => openManageOrg(org)}
                            >
                              <Settings2 className="h-4 w-4" />
                              Acessos
                            </Button>
                            <Button
                              size="sm"
                              variant="danger"
                              type="button"
                              className="shrink-0"
                              disabled={org.owner?.id === adminUser?.id}
                              title={
                                org.owner?.id === adminUser?.id
                                  ? 'Você não pode excluir a própria empresa'
                                  : 'Excluir empresa e todos os dados'
                              }
                              onClick={() => setDeleteOrg(org)}
                            >
                              <Trash2 className="h-4 w-4" />
                              Excluir
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!orgs.length && <p className="py-12 text-center text-stone-500">Nenhuma empresa encontrada.</p>}
              </div>
            )}
          </Card>
        </div>
      )}

      <Modal
        isOpen={!!manageOrg}
        onClose={() => !addingMember && !savingMemberId && setManageOrg(null)}
        title={manageOrg ? `Acessos — ${manageOrg.name}` : 'Empresa'}
        footer={
          <div className="flex w-full items-center justify-between gap-2">
            <Button
              variant="danger"
              type="button"
              disabled={addingMember || savingMemberId || manageOrg?.owner?.id === adminUser?.id}
              onClick={() => manageOrg && setDeleteOrg(manageOrg)}
            >
              <Trash2 className="h-4 w-4" />
              Excluir empresa
            </Button>
            <Button
              variant="ghost"
              type="button"
              disabled={addingMember || savingMemberId}
              onClick={() => setManageOrg(null)}
            >
              Fechar
            </Button>
          </div>
        }
      >
        {manageOrg && (
          <div className="space-y-6 max-h-[70vh] overflow-y-auto pr-1 vg-scrollbar">
            <div className="space-y-2">
              <h4 className="text-sm font-medium text-stone-300">Nome da empresa</h4>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                <div className="flex-1">
                  <Input
                    value={orgNameDraft}
                    onChange={(e) => setOrgNameDraft(e.target.value)}
                    placeholder="Nome da empresa"
                  />
                </div>
                <Button
                  type="button"
                  size="sm"
                  disabled={savingOrgName || orgNameDraft.trim() === (manageOrg.name || '')}
                  onClick={() => saveOrgName(manageOrg.id, orgNameDraft)}
                >
                  {savingOrgName ? 'Salvando…' : 'Salvar nome'}
                </Button>
              </div>
            </div>
            <div>
              <h4 className="mb-3 text-sm font-medium text-stone-300">Membros com acesso</h4>
              <div className="space-y-3">
                {manageOrg.members?.map((m) => {
                  const draft = memberEdits[m.userId] || {
                    name: m.name,
                    email: m.email,
                    password: '',
                    role: m.role,
                  }
                  return (
                    <div
                      key={m.userId}
                      className="rounded-xl border border-brand-800 bg-brand-950/40 p-3 space-y-3"
                    >
                      <div className="grid gap-3 sm:grid-cols-2">
                        <Input
                          label="Nome"
                          value={draft.name}
                          onChange={(e) => updateMemberEdit(m.userId, { name: e.target.value })}
                        />
                        <div>
                          <label className="mb-1.5 block text-sm font-medium text-stone-300">Papel</label>
                          <select
                            value={draft.role}
                            onChange={(e) => onOrgMemberRoleChange(manageOrg.id, m.userId, e.target.value)}
                            className="w-full rounded-xl border border-brand-700 bg-brand-900/50 px-4 py-2.5 text-sm text-stone-50 outline-none focus:border-accent-500/60"
                          >
                            <option value="OWNER">Dono</option>
                            <option value="SELLER">Vendedor</option>
                          </select>
                        </div>
                        <Input
                          label="E-mail (login)"
                          type="email"
                          value={draft.email}
                          onChange={(e) => updateMemberEdit(m.userId, { email: e.target.value })}
                        />
                        <Input
                          label="Senha"
                          type="password"
                          revealable
                          autoComplete="off"
                          value={draft.password}
                          placeholder="Digite nova senha ou deixe vazio"
                          onChange={(e) => updateMemberEdit(m.userId, { password: e.target.value })}
                        />
                      </div>
                      <p className="text-xs text-stone-500">
                        A senha atual não pode ser exibida (segurança). Preencha o campo acima apenas para definir uma
                        nova senha.
                      </p>
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          disabled={viewAsId === m.userId}
                          onClick={() => onEnterAsUser(m.userId, draft.name)}
                        >
                          <LogIn className="h-4 w-4" />
                          Entrar na conta
                        </Button>
                        {draft.role === 'SELLER' && (
                          <>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="text-red-400 hover:text-red-300"
                              onClick={() =>
                                setRemoveMember({
                                  orgId: manageOrg.id,
                                  userId: m.userId,
                                  name: draft.name,
                                })
                              }
                            >
                              <Trash2 className="h-4 w-4" />
                              Remover da empresa
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="danger"
                              disabled={m.userId === adminUser?.id}
                              onClick={() =>
                                setDeleteUser({
                                  id: m.userId,
                                  name: draft.name,
                                  email: draft.email,
                                })
                              }
                            >
                              Excluir conta
                            </Button>
                          </>
                        )}
                        <Button
                          type="button"
                          size="sm"
                          disabled={savingMemberId === m.userId}
                          onClick={() => onSaveOrgMember(m.userId)}
                        >
                          {savingMemberId === m.userId ? 'Salvando…' : 'Salvar'}
                        </Button>
                      </div>
                    </div>
                  )
                })}
                {!manageOrg.members?.length && (
                  <p className="py-4 text-center text-sm text-stone-500">Nenhum membro.</p>
                )}
              </div>
            </div>
            <div className="border-t border-brand-800 pt-4">
              <h4 className="mb-3 text-sm font-medium text-stone-300">Adicionar usuário na empresa</h4>
              <div className="space-y-3">
                <Input
                  label="Nome"
                  value={memberForm.name}
                  onChange={(e) => setMemberForm((f) => ({ ...f, name: e.target.value }))}
                />
                <Input
                  label="E-mail (login)"
                  type="email"
                  value={memberForm.email}
                  onChange={(e) => setMemberForm((f) => ({ ...f, email: e.target.value }))}
                />
                <Input
                  label="Senha"
                  type="password"
                  revealable
                  autoComplete="off"
                  value={memberForm.password}
                  onChange={(e) => setMemberForm((f) => ({ ...f, password: e.target.value }))}
                />
                <label className="block">
                  <span className="mb-1.5 block text-sm font-medium text-stone-300">Papel</span>
                  <select
                    value={memberForm.role}
                    onChange={(e) => setMemberForm((f) => ({ ...f, role: e.target.value }))}
                    className="w-full rounded-xl border border-brand-700 bg-brand-900/50 px-4 py-2.5 text-sm text-stone-50 outline-none focus:border-accent-500/60"
                  >
                    <option value="SELLER">Vendedor</option>
                    <option value="OWNER" disabled={Boolean(manageOrg.owner)}>
                      Dono{manageOrg.owner ? ' (já existe)' : ''}
                    </option>
                  </select>
                </label>
                <Button type="button" disabled={addingMember} onClick={onAddOrgMember}>
                  {addingMember ? 'Adicionando…' : 'Criar usuário na empresa'}
                </Button>
              </div>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        isOpen={!!editUser}
        onClose={() => !editSaving && setEditUser(null)}
        title="Editar usuário"
        footer={
          <>
            <Button variant="ghost" type="button" disabled={editSaving} onClick={() => setEditUser(null)}>
              Cancelar
            </Button>
            <Button type="button" disabled={editSaving} onClick={saveEdit}>
              {editSaving ? 'Salvando…' : 'Salvar'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Input label="Nome" value={editForm.name} onChange={(e) => setEditForm((f) => ({ ...f, name: e.target.value }))} />
          <Input label="E-mail" type="email" value={editForm.email} onChange={(e) => setEditForm((f) => ({ ...f, email: e.target.value }))} />
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium text-stone-300">Plano</span>
            <select
              value={editForm.planId}
              onChange={(e) => setEditForm((f) => ({ ...f, planId: e.target.value }))}
              className="w-full rounded-xl border border-brand-700 bg-brand-900/50 px-4 py-2.5 text-sm text-stone-50 outline-none focus:border-accent-500/60"
            >
              {plans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium text-stone-300">Função</span>
            <select
              value={editForm.role}
              onChange={(e) => setEditForm((f) => ({ ...f, role: e.target.value }))}
              className="w-full rounded-xl border border-brand-700 bg-brand-900/50 px-4 py-2.5 text-sm text-stone-50 outline-none focus:border-accent-500/60"
            >
              <option value="USER">USER</option>
              <option value="ADMIN">ADMIN</option>
            </select>
          </label>
        </div>
      </Modal>

      <ConfirmModal
        isOpen={!!deleteUser}
        onClose={() => !deleteSaving && setDeleteUser(null)}
        onConfirm={confirmDelete}
        loading={deleteSaving}
        title="Excluir usuário"
        message={
          deleteUser
            ? `Excluir "${deleteUser.name}" (${deleteUser.email})? Grupos, CRM, automações, WhatsApp e todos os dados desta conta serão removidos permanentemente.`
            : ''
        }
      />

      <ConfirmModal
        isOpen={!!deleteOrg}
        onClose={() => !deleteOrgSaving && setDeleteOrg(null)}
        onConfirm={confirmDeleteOrg}
        loading={deleteOrgSaving}
        title="Excluir empresa"
        message={
          deleteOrg
            ? `Excluir a empresa "${deleteOrg.name}" e ${deleteOrg.memberCount || deleteOrg.members?.length || 0} conta(s)? Donos, vendedores, WhatsApp, grupos, CRM e automações serão apagados de forma permanente. Esta ação não tem volta.`
            : ''
        }
      />

      <ConfirmModal
        isOpen={!!removeMember}
        onClose={() => !removeMemberSaving && setRemoveMember(null)}
        onConfirm={confirmRemoveMember}
        loading={removeMemberSaving}
        title="Remover vendedor"
        message={
          removeMember
            ? `Remover "${removeMember.name}" desta empresa? A conta de login não será apagada — só o acesso a esta empresa.`
            : ''
        }
      />

      <Modal
        isOpen={createOpen}
        onClose={() => {
          if (creating) return
          setCreateOpen(false)
        }}
        title="Adicionar novo usuário"
        footer={
          <>
            <Button
              variant="ghost"
              type="button"
              disabled={creating}
              onClick={() => {
                setCreateOpen(false)
                resetCreateForm()
              }}
            >
              Cancelar
            </Button>
            <Button type="button" disabled={creating} onClick={onCreateUser}>
              {creating ? 'Criando...' : 'Criar usuário'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Input
            label="Nome"
            value={createForm.name}
            onChange={(e) => setCreateForm((prev) => ({ ...prev, name: e.target.value }))}
            placeholder="Nome completo"
          />
          <Input
            label="Login (e-mail)"
            type="email"
            value={createForm.email}
            onChange={(e) => setCreateForm((prev) => ({ ...prev, email: e.target.value }))}
            placeholder="usuario@empresa.com"
          />
          <Input
            label="Senha"
            type="password"
            revealable
            value={createForm.password}
            onChange={(e) => setCreateForm((prev) => ({ ...prev, password: e.target.value }))}
            placeholder="Mínimo 6 caracteres"
          />
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium text-stone-300">Função</span>
            <select
              value={createForm.role}
              onChange={(e) => setCreateForm((prev) => ({ ...prev, role: e.target.value }))}
              className="w-full rounded-xl border border-brand-700 bg-brand-900/50 px-4 py-2.5 text-sm text-stone-50 outline-none focus:border-accent-500/60"
            >
              <option value="USER">USER</option>
              <option value="ADMIN">ADMIN</option>
            </select>
          </label>
        </div>
      </Modal>
    </div>
  )
}
