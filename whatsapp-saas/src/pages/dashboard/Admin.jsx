import { useCallback } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Activity, Building2, History, LayoutDashboard, ShieldCheck, Users } from 'lucide-react'
import { Spinner } from '../../components/common/Spinner.jsx'
import { AdminAuditTab } from '../../components/admin/AdminAuditTab.jsx'
import { AdminCompaniesTab } from '../../components/admin/AdminCompaniesTab.jsx'
import { AdminEvoUsageTab } from '../../components/admin/AdminEvoUsageTab.jsx'
import { AdminOverviewTab } from '../../components/admin/AdminOverviewTab.jsx'
import { AdminTeamTab } from '../../components/admin/AdminTeamTab.jsx'
import { AdminUsersTab } from '../../components/admin/AdminUsersTab.jsx'
import { useAuth } from '../../contexts/AuthContext.jsx'

const TABS = [
  { id: 'geral', label: 'Visão geral', icon: LayoutDashboard, permission: 'overview.view' },
  { id: 'empresas', label: 'Empresas', icon: Building2, permission: 'companies.view' },
  { id: 'usuarios', label: 'Usuários', icon: Users, permission: 'users.view' },
  { id: 'equipe', label: 'Equipe', icon: ShieldCheck, permission: 'team.manage' },
  { id: 'auditoria', label: 'Auditoria', icon: History, permission: 'audit.view' },
  { id: 'servidores', label: 'Servidores', icon: Activity, permission: 'infra.view' },
]

/** No celular as abas rolam: traz a ativa para a vista. */
const showActiveTab = (el) => el?.scrollIntoView({ block: 'nearest', inline: 'center' })

/** Aba, período, filtro e empresa aberta ficam no endereço: dá para voltar, recarregar e mandar o link. */
export function Admin() {
  const { user, can } = useAuth()
  const [params, setParams] = useSearchParams()
  const tabs = TABS.filter((t) => can(t.permission))
  const tab = tabs.find((t) => t.id === params.get('aba'))?.id || tabs[0]?.id
  const days = [7, 14, 30].includes(Number(params.get('dias'))) ? Number(params.get('dias')) : 7

  const update = useCallback(
    (patch) =>
      setParams((prev) => {
        const next = new URLSearchParams(prev)
        for (const [k, v] of Object.entries(patch)) {
          if (v) next.set(k, v)
          else next.delete(k)
        }
        return next
      }),
    [setParams],
  )
  const closeCompany = useCallback(() => update({ empresa: null }), [update])
  const setDays = (d) => update({ dias: String(d) })

  // Sessão aberta antes desta versão ainda não tem permissões: chegam em instantes com /auth/me.
  if (!user?.permissions) {
    return (
      <div className="flex justify-center py-20">
        <Spinner />
      </div>
    )
  }
  if (!tab) return <p className="py-20 text-center text-sm text-stone-400">Seu usuário está sem nível de acesso. Peça ao dono da plataforma.</p>

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-2 border-b border-brand-800">
        <nav className="-mb-px flex max-w-full gap-1 overflow-x-auto [scrollbar-width:none]" aria-label="Administração">
          {tabs.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              ref={tab === id ? showActiveTab : null}
              type="button"
              aria-current={tab === id ? 'page' : undefined}
              onClick={() => update({ aba: id, empresa: null, situacao: null })}
              className={`flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-3 text-sm font-medium transition ${
                tab === id ? 'border-accent-500 text-accent-300' : 'border-transparent text-stone-400 hover:text-stone-100'
              }`}
            >
              <Icon className="h-4 w-4" /> {label}
            </button>
          ))}
        </nav>
        <p className="pb-3 text-sm text-stone-400">Seu nível: {user.staffLabel}</p>
      </div>

      {tab === 'geral' && (
        <AdminOverviewTab
          days={days}
          onDays={setDays}
          onOpenCompany={(id) => update({ aba: 'empresas', empresa: id })}
          onFilterSituation={(key) => update({ aba: 'empresas', situacao: key })}
        />
      )}
      {tab === 'empresas' && (
        <AdminCompaniesTab
          days={days}
          onDays={setDays}
          situation={params.get('situacao') || ''}
          onSituation={(key) => update({ situacao: key })}
          companyId={params.get('empresa')}
          onOpenCompany={(id) => update({ empresa: id })}
          onCloseCompany={closeCompany}
        />
      )}
      {tab === 'usuarios' && <AdminUsersTab />}
      {tab === 'equipe' && <AdminTeamTab />}
      {tab === 'auditoria' && <AdminAuditTab />}
      {tab === 'servidores' && <AdminEvoUsageTab />}
    </div>
  )
}
