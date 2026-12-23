import { useEffect, useMemo, useState } from 'react'
import { Search } from 'lucide-react'
import { Input } from '../common/Input.jsx'
import { Modal } from '../common/Modal.jsx'
import { ListSkeleton } from '../common/Skeleton.jsx'
import { UserAvatar } from '../common/UserAvatar.jsx'
import { getCrmConversations } from '../../services/api.js'
import { contactSubtitle, contactTitle } from '../../lib/contactDisplay.js'

/** Lista de conversas com busca. Busca no servidor, então acha também quem não está carregado. */
export function ContactPickerList({ conversations, selected, onPick }) {
  const [q, setQ] = useState('')
  const [found, setFound] = useState({ term: '', rows: [], failed: false })
  const term = q.trim()

  useEffect(() => {
    if (!term) return undefined
    let cancelled = false
    const t = setTimeout(() => {
      getCrmConversations({ q: term, limit: 40, offset: 0, includeTotal: 0 })
        .then(({ data }) => !cancelled && setFound({ term, rows: data.conversations || [], failed: false }))
        .catch(() => !cancelled && setFound({ term, rows: [], failed: true }))
    }, 300)
    return () => {
      cancelled = true
      clearTimeout(t)
    }
  }, [term])

  const local = useMemo(() => {
    const t = term.toLowerCase()
    return conversations.filter((c) => !t || contactTitle(c.contact).toLowerCase().includes(t) || String(c.contact?.phone || '').includes(t))
  }, [conversations, term])
  const ready = !term || found.term === term
  const rows = useMemo(() => {
    const extra = term && found.term === term ? found.rows : []
    const ids = new Set(local.map((c) => c.id))
    return [...local, ...extra.filter((c) => !ids.has(c.id))].slice(0, 40)
  }, [local, found, term])

  return (
    <>
      <Input icon={Search} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar nome ou telefone" aria-label="Buscar contato" data-autofocus />
      <div className="vg-scrollbar -mx-2 mt-2 h-[min(46dvh,380px)] overflow-y-auto">
        {rows.map((c) => {
          const on = selected?.has(c.id)
          return (
            <button
              key={c.id}
              type="button"
              aria-pressed={selected ? on : undefined}
              onClick={() => onPick(c)}
              className={`flex min-h-12 w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left hover:bg-s2 ${on ? 'bg-sel' : ''}`}
            >
              {selected ? <input type="checkbox" className="vg-checkbox pointer-events-none" checked={on} readOnly tabIndex={-1} aria-hidden /> : null}
              <UserAvatar name={contactTitle(c.contact)} src={c.contact?.avatarUrl} size="sm" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-ink">{contactTitle(c.contact)}</span>
                {contactSubtitle(c.contact) ? <span className="block truncate text-xs text-ink3">{contactSubtitle(c.contact)}</span> : null}
              </span>
            </button>
          )
        })}
        {!rows.length ? ready ? <p className="px-2 py-8 text-center text-sm text-ink2">{found.failed && term ? 'Não deu para buscar agora.' : term ? `Ninguém com "${term}".` : 'Nenhuma conversa ainda.'}</p> : <ListSkeleton rows={4} className="px-2" /> : null}
      </div>
    </>
  )
}

/** Pede o contato antes de abrir uma ação (Ctrl K, "Criar lembrete"). */
export function ContactPicker({ open, title, conversations, onClose, onPick }) {
  return (
    <Modal isOpen={open} onClose={onClose} title={title} size="sm">
      <ContactPickerList conversations={conversations} onPick={onPick} />
    </Modal>
  )
}
