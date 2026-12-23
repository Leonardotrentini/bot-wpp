import { useCallback, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'
import { Button } from '../../components/common/Button.jsx'
import { Spinner } from '../../components/common/Spinner.jsx'
import { AdminAuditTab } from '../../components/admin/AdminAuditTab.jsx'
import { AdminCompaniesTab } from '../../components/admin/AdminCompaniesTab.jsx'
import { AdminEvoUsageTab } from '../../components/admin/AdminEvoUsageTab.jsx'
import { AdminOverviewTab } from '../../components/admin/AdminOverviewTab.jsx'
import { AdminTeamTab } from '../../components/admin/AdminTeamTab.jsx'
import { AdminUsersTab } from '../../components/admin/AdminUsersTab.jsx'
import { Tabs } from '../../components/common/Tabs.jsx'
import { Page } from '../../components/layout/Page.jsx'
import { useAuth } from '../../contexts/AuthContext.jsx'

const TABS = [
  { id: 'geral', label: 'Visão geral', permission: 'overview.view' },
  { id: 'empresas', label: 'Empresas', permission: 'companies.view' },
  { id: 'usuarios', label: 'Usuários', permission: 'users.view' },
  { id: 'equipe', label: 'Equipe', permission: 'team.manage' },
  { id: 'auditoria', label: 'Auditoria', permission: 'audit.view' },
  { id: 'servidores', label: 'Servidores', permission: 'infra.view' },
]

function ServersTab() {
  const usage = useRef(null)
  const [canProvision, setCanProvision] = useState(false)
  return (
    <>
      <div className="mb-4 flex justify-end gap-2">
        <Button variant="secondary" onClick={() => usage.current?.refresh()}>
          <RefreshCw size={18} strokeWidth={1.6} aria-hidden /> Atualizar
        </Button>
        {canProvision ? <Button onClick={() => usage.current?.create()}>Criar servidor</Button> : null}
      </div>
      <AdminEvoUsageTab ref={usage} onProvision={setCanProvision} />
    </>
  )
}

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
      <Page title="Administração">
        <div className="flex justify-center py-20">
          <Spinner />
        </div>
      </Page>
    )
  }
  if (!tab) {
    return (
      <Page title="Administração">
        <p className="py-20 text-center text-sm text-ink2">Seu usuário está sem nível de acesso. Peça ao dono da plataforma.</p>
      </Page>
    )
  }

  return (
    <Page
      title="Administração"
      actions={<span className="text-sm text-ink2 max-lg:pr-2.5">{user.staffLabel}</span>}
      tabs={<Tabs label="Partes da administração" tabs={tabs} active={tab} onChange={(id) => update({ aba: id, empresa: null, situacao: null })} />}
      contentClassName="!pt-5"
    >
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
      {tab === 'servidores' && <ServersTab />}
    </Page>
  )
}
