import { useCallback, useState } from 'react'
import { Card } from '../common/Card.jsx'
import { getAdminAudit } from '../../services/api.js'
import { DataState, Pager, SearchBox, selectClass, useDebounced } from './AdminUi.jsx'
import { AUDIT_ACTIONS, describeDetail, fmtDateTime } from './adminFormat.js'
import { useAdminData } from './useAdminData.js'

export function AdminAuditTab() {
  const [q, setQ] = useState('')
  const [area, setArea] = useState('')
  const [page, setPage] = useState(1)
  const search = useDebounced(q.trim())
  const state = useAdminData(useCallback(() => getAdminAudit({ page, q: search || undefined, area: area || undefined }), [page, search, area]))

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <SearchBox
          value={q}
          onChange={(v) => {
            setQ(v)
            setPage(1)
          }}
          placeholder="Buscar quem fez ou quem recebeu"
        />
        <select
          aria-label="Tipo de ação"
          className={selectClass}
          value={area}
          onChange={(e) => {
            setArea(e.target.value)
            setPage(1)
          }}
        >
          <option value="">Todas as ações</option>
          <option value="conta">Entradas em contas</option>
          <option value="empresa">Empresas</option>
          <option value="usuario">Usuários</option>
          <option value="equipe">Equipe e níveis</option>
          <option value="infra">Infraestrutura</option>
        </select>
      </div>
      <DataState state={state}>
        {(d) => (
          <>
            <Card padding={false} className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-brand-800 text-stone-400">
                  <tr>
                    {['Quando', 'Quem', 'O que fez', 'Alvo', 'Detalhes'].map((h) => (
                      <th key={h} className="px-4 py-3 font-medium">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-brand-800/80 text-stone-300">
                  {d.entries.map((e) => (
                    <tr key={e.id} className="align-top">
                      <td className="whitespace-nowrap px-4 py-3 text-stone-400" title={e.ip ? `IP ${e.ip}` : undefined}>
                        {fmtDateTime(e.createdAt)}
                      </td>
                      <td className="px-4 py-3 text-stone-100" title={e.actor.email}>
                        {e.actor.name}
                      </td>
                      <td className="px-4 py-3">{AUDIT_ACTIONS[e.action] || e.action}</td>
                      <td className="px-4 py-3">{e.targetLabel || '—'}</td>
                      <td className="px-4 py-3 text-stone-400">{describeDetail(e.detail) || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!d.entries.length && (
                <p className="py-12 text-center text-sm text-stone-400">
                  {search || area ? 'Nenhuma ação com esses filtros.' : 'Nenhuma ação registrada ainda. A partir de agora, tudo o que a equipe fizer aparece aqui.'}
                </p>
              )}
            </Card>
            <Pager page={d.page} pageSize={d.pageSize} total={d.total} onChange={setPage} />
          </>
        )}
      </DataState>
    </div>
  )
}
