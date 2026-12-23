import { useState } from 'react'
import { ListFilter } from 'lucide-react'
import { Button, IconButton } from '../../common/Button.jsx'
import { FiltersModal } from '../../common/FiltersModal.jsx'
import { Select } from '../../common/Select.jsx'

export function FilterButton({ phone, members, tags, seller, tag, onSeller, onTag }) {
  const [draft, setDraft] = useState(null)
  const count = (seller ? 1 : 0) + (tag ? 1 : 0)
  const open = () => setDraft({ seller: seller || '', tag: tag || '' })
  const label = count ? `Filtros, ${count} em uso` : 'Filtros'
  return (
    <>
      {phone ? (
        <IconButton icon={ListFilter} label={label} size={24} active={count > 0} onClick={open} />
      ) : (
        <Button variant="secondary" onClick={open} aria-label={label} aria-haspopup="dialog">
          <ListFilter size={18} strokeWidth={1.6} aria-hidden /> Filtros
          {count ? <span className="v-num text-go">{count}</span> : null}
        </Button>
      )}
      {draft ? (
        <FiltersModal
          isOpen
          onClose={() => setDraft(null)}
          active={Boolean(draft.seller || draft.tag)}
          onClear={() => setDraft({ seller: '', tag: '' })}
          onApply={() => {
            onSeller(draft.seller)
            onTag(draft.tag)
          }}
          applyLabel="Ver funil"
        >
          {members.length > 1 ? (
            <Select label="Vendedor" value={draft.seller} onChange={(e) => setDraft((d) => ({ ...d, seller: e.target.value }))}>
              <option value="">Toda a equipe</option>
              {members.map((m) => <option key={m.userId} value={m.userId}>{m.name || m.email}</option>)}
            </Select>
          ) : null}
          <Select label="Tag" value={draft.tag} onChange={(e) => setDraft((d) => ({ ...d, tag: e.target.value }))}>
            <option value="">Qualquer tag</option>
            {tags.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
        </FiltersModal>
      ) : null}
    </>
  )
}
