import { useState } from 'react'
import { ListFilter, Search, X } from 'lucide-react'
import { IconButton } from '../common/Button.jsx'
import { fieldClass } from '../common/Field.jsx'
import { FiltersModal } from '../common/FiltersModal.jsx'
import { Select } from '../common/Select.jsx'
import { Toggle } from '../common/Toggle.jsx'
import { useMobileLayout } from '../../hooks/useMediaQuery.js'

export const EMPTY_FILTERS = { tagId: '', stageId: '', sellerUserId: '', noNumber: false }
export const countFilters = (f) => Object.values(f).filter(Boolean).length

/** Filtros de uma escolha: vendedor, tag, etapa e sem número visível. */
export function ChatFiltersButton({ filters, onChange, members, showSeller, tags, stages, className = '' }) {
  const [draft, setDraft] = useState(null)
  const active = countFilters(filters)
  const set = (patch) => setDraft((d) => ({ ...d, ...patch }))
  return (
    <>
      <span className="relative">
        <IconButton icon={ListFilter} label={active ? `Filtros, ${active} em uso` : 'Filtros'} active={active > 0} aria-haspopup="dialog" onClick={() => setDraft(filters)} className={className} />
        {active ? <span className="v-num pointer-events-none absolute -right-0.5 -top-0.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-primary px-1 text-xs font-semibold leading-none text-on-primary">{active}</span> : null}
      </span>
      {draft ? (
        <FiltersModal isOpen onClose={() => setDraft(null)} active={countFilters(draft) > 0} onClear={() => setDraft(EMPTY_FILTERS)} onApply={() => onChange(draft)} applyLabel="Ver conversas">
          {showSeller ? (
            <Select label="Vendedor" value={draft.sellerUserId} onChange={(e) => set({ sellerUserId: e.target.value })}>
              <option value="">Toda a equipe</option>
              {members.map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.name || m.email}
                  {m.role === 'OWNER' ? ' (dono)' : ''}
                </option>
              ))}
            </Select>
          ) : null}
          <Select label="Tag" value={draft.tagId} onChange={(e) => set({ tagId: e.target.value })}>
            <option value="">Qualquer tag</option>
            {tags.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
          <Select label="Etapa" value={draft.stageId} onChange={(e) => set({ stageId: e.target.value })}>
            <option value="">Qualquer etapa</option>
            <option value="none">Sem etapa</option>
            {stages.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
          <Toggle checked={draft.noNumber} onChange={(v) => set({ noNumber: v })} label="Sem número visível" />
        </FiltersModal>
      ) : null}
    </>
  )
}

/** Filtros ligados, à vista e removíveis um a um. */
export function ActiveFilters({ filters, onChange, members, tags, stages }) {
  const nameOf = (list, id, key = 'id') => list.find((x) => x[key] === id)
  const seller = filters.sellerUserId && nameOf(members, filters.sellerUserId, 'userId')
  const chips = [
    filters.sellerUserId && ['sellerUserId', `Vendedor: ${seller?.name || seller?.email || 'escolhido'}`],
    filters.tagId && ['tagId', `Tag: ${nameOf(tags, filters.tagId)?.name || 'escolhida'}`],
    filters.stageId && ['stageId', filters.stageId === 'none' ? 'Sem etapa' : nameOf(stages, filters.stageId)?.name || 'Etapa escolhida'],
    filters.noNumber && ['noNumber', 'Sem número visível'],
  ].filter(Boolean)
  if (!chips.length) return null
  return (
    <ul aria-label="Filtros ligados" className="flex flex-wrap gap-1.5 pb-1">
      {chips.map(([key, label]) => (
        <li key={key} className="min-w-0 max-w-full">
          <button type="button" aria-label={`Tirar filtro ${label}`} onClick={() => onChange({ ...filters, [key]: EMPTY_FILTERS[key] })} className="flex min-h-8 max-w-full items-center gap-1.5 rounded-lg border border-line bg-s1 pl-2.5 pr-2 text-sm text-ink hover:bg-s2 max-lg:min-h-11">
            <span className="truncate">{label}</span>
            <X size={14} strokeWidth={1.8} className="shrink-0 text-ink3" aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  )
}

/** Busca da lista. */
export function ChatSearch({ value, onChange }) {
  const phone = useMobileLayout()
  return (
    <div className="relative min-w-0 flex-1">
      <Search size={18} strokeWidth={1.6} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink3" aria-hidden />
      <input
        type="text"
        inputMode="search"
        enterKeyHint="search"
        autoComplete="off"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label="Buscar conversa por nome, telefone ou mensagem"
        placeholder={phone ? 'Buscar' : 'Buscar nome, telefone ou mensagem'}
        className={`${fieldClass} h-9 border-field pl-[37px] pr-9 max-lg:h-11`}
      />
      {value ? (
        <button type="button" aria-label="Limpar busca" onClick={() => onChange('')} className="absolute inset-y-0 right-0 grid w-9 place-items-center rounded-lg text-ink3 hover:text-ink max-lg:w-11">
          <X size={18} strokeWidth={1.6} aria-hidden />
        </button>
      ) : null}
    </div>
  )
}
