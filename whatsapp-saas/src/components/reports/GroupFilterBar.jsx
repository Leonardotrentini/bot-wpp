import { useMemo } from 'react'
import { Link } from 'react-router-dom'

/** Lista de grupos ligados, com Todos. */
export function GroupFilterBar({ groups, selectedIds, onChange }) {
  const connected = useMemo(() => groups.filter((g) => g.status === 'ativo' && g.monitoringEnabled), [groups])
  if (!connected.length) {
    return <p className="text-ink2">Nenhum grupo ligado. <Link to="/dashboard/groups" className="font-semibold text-go hover:underline">Ver grupos</Link></p>
  }
  const toggle = (id) => onChange(selectedIds.includes(id) ? selectedIds.filter((x) => x !== id) : [...selectedIds, id])
  const row = 'flex min-h-10 cursor-pointer items-center gap-3 border-t border-line first:border-t-0 max-lg:min-h-12 max-lg:text-base'
  return (
    <div>
      <label className={row}><input type="checkbox" className="vg-checkbox" checked={!selectedIds.length} onChange={() => onChange([])} />Todos</label>
      {connected.map((g) => (
        <label key={g.id} className={row}>
          <input type="checkbox" className="vg-checkbox" checked={selectedIds.includes(g.id)} onChange={() => toggle(g.id)} />
          <span className="min-w-0 flex-1 truncate">{g.name}</span>
        </label>
      ))}
    </div>
  )
}
