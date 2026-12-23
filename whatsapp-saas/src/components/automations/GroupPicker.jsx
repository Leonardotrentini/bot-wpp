import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Search } from 'lucide-react'
import { Button } from '../common/Button.jsx'
import { Input } from '../common/Input.jsx'
import { EmptyState, ErrorState } from '../common/States.jsx'
import { ListSkeleton } from '../common/Skeleton.jsx'
import { UserAvatar } from '../common/UserAvatar.jsx'
import { groupsText, plural } from './sendForm.js'

export const matches = (text, q) => {
  const plain = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  return plain(text).includes(plain(q).trim())
}

/** Escolha dos grupos que recebem. `source` é { data, loading, error, reload }. */
export function GroupPicker({ source, value, onChange, error }) {
  const navigate = useNavigate()
  const [q, setQ] = useState('')
  const groups = source.data || []
  if (source.error && !source.data) return <ErrorState title="Não deu para carregar os grupos" onRetry={source.reload} className="!py-8" />
  if (!source.data) return <ListSkeleton rows={4} />
  if (!groups.length) {
    return (
      <EmptyState title="Você ainda não acompanha nenhum grupo" className="!py-8" action={<Button variant="secondary" onClick={() => navigate('/dashboard/groups')}>Escolher grupos</Button>}>
        Só dá para enviar aos grupos que você acompanha.
      </EmptyState>
    )
  }
  const shown = groups.filter((g) => matches(g.name, q))
  const on = new Set(value)
  const count = groups.filter((g) => on.has(g.id)).length
  const lost = value.length - count
  const allShown = shown.length > 0 && shown.every((g) => on.has(g.id))
  const toggle = (id) => onChange(on.has(id) ? value.filter((x) => x !== id) : [...value, id])
  return (
    <div>
      {groups.length > 6 ? <div className="mb-2"><Input icon={Search} type="search" aria-label="Buscar grupo" placeholder="Buscar grupo" value={q} onChange={(e) => setQ(e.target.value)} /></div> : null}
      <div className="flex min-h-9 items-center gap-2 max-lg:min-h-11">
        <p className="flex-1 text-sm text-ink2" aria-live="polite">{count ? `${groupsText(count)} ${count === 1 ? 'marcado' : 'marcados'}` : 'Nenhum grupo marcado'}</p>
        {shown.length > 1 || allShown ? (
          <Button
            variant="ghost"
            size="sm"
            className="-mr-3"
            onClick={() => onChange(allShown ? value.filter((id) => !shown.some((g) => g.id === id)) : [...new Set([...value, ...shown.map((g) => g.id)])])}
          >
            {allShown ? 'Desmarcar todos' : 'Marcar todos'}
          </Button>
        ) : null}
      </div>
      <ul className={`max-h-[352px] overflow-y-auto rounded-xl border bg-s1 vg-scrollbar max-lg:max-h-none ${error ? 'border-err' : 'border-line'}`}>
        {shown.map((g, i) => (
          <li key={g.id} className={i ? 'border-t border-line' : ''}>
            <label className="flex min-h-14 cursor-pointer items-center gap-3 px-3.5 py-2 transition-colors duration-[120ms] hover:bg-s2">
              <input type="checkbox" className="vg-checkbox" checked={on.has(g.id)} onChange={() => toggle(g.id)} />
              <UserAvatar name={g.name} src={g.image} size="sm" autoFetch={false} />
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 text-sm font-medium max-lg:text-[15px]">{g.name}</span>
                <span className="block text-xs text-ink3">{plural(g.memberCount || 0, 'participante', 'participantes')}</span>
              </span>
            </label>
          </li>
        ))}
        {shown.length ? null : <li className="px-3.5 py-5 text-sm text-ink2">Nenhum grupo com "{q}".</li>}
      </ul>
      {lost > 0 ? <p className="mt-2 text-sm text-ink2">{plural(lost, 'grupo deste envio não é mais acompanhado e não vai receber', 'grupos deste envio não são mais acompanhados e não vão receber')}.</p> : null}
      {error ? <p role="alert" className="mt-1.5 text-xs text-err">{error}</p> : null}
    </div>
  )
}
