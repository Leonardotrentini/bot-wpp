import { CalendarPlus, ReceiptText, Search, Settings2, Smartphone, SunMoon } from 'lucide-react'
import { createPortal } from 'react-dom'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { useOverlay } from '../../hooks/useOverlay.js'
import { getCrmConversations } from '../../services/api.js'
import { contactTitle, formatPhoneBr, resolveContactPhone } from '../../lib/contactDisplay.js'
import { isLight, setTheme } from '../../lib/theme.js'
import { UserAvatar } from '../common/UserAvatar.jsx'
import { visibleNav } from './navItems.js'

const plain = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/** Ctrl K: contatos, ações e telas no mesmo lugar. */
export function CommandMenu({ open, onClose }) {
  return open ? <Panel onClose={onClose} /> : null
}

function Panel({ onClose }) {
  const ref = useOverlay(true, onClose)
  const navigate = useNavigate()
  const auth = useAuth()
  const listId = useId()
  const [query, setQuery] = useState('')
  const [found, setFound] = useState({ q: '', rows: [], failed: false })
  const [cursor, setCursor] = useState(0)
  const listRef = useRef(null)
  const q = query.trim()
  const searching = q.length >= 2 && found.q !== q

  useEffect(() => {
    if (q.length < 2) return undefined
    let alive = true
    const timer = setTimeout(() => {
      getCrmConversations({ q, limit: 6, includeTotal: 0 })
        .then(({ data }) => alive && setFound({ q, rows: data?.conversations || [], failed: false }))
        .catch(() => alive && setFound({ q, rows: [], failed: true }))
    }, 220)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [q])

  const groups = useMemo(() => {
    const go = (to) => () => navigate(to)
    const contacts = (q.length >= 2 ? found.rows : []).slice(0, 6).map((c) => ({
      id: `c-${c.id}`,
      name: contactTitle(c.contact),
      sub: [c.stage?.name, formatPhoneBr(resolveContactPhone(c.contact))].filter(Boolean).join(', '),
      avatar: c.contact?.avatarUrl,
      contact: true,
      hint: 'Abrir conversa',
      run: go(`/dashboard/chat?c=${encodeURIComponent(c.id)}`),
    }))
    const actions = [
      { id: 'a-venda', name: 'Registrar venda', icon: ReceiptText, run: go('/dashboard/sales?nova=1') },
      { id: 'a-lembrete', name: 'Criar lembrete', icon: CalendarPlus, words: 'agenda aviso', run: go('/dashboard/chat?acao=lembrete') },
      { id: 'a-tema', name: isLight() ? 'Usar tema escuro' : 'Usar tema claro', icon: SunMoon, words: 'tema aparencia', run: () => setTheme(isLight() ? 'dark' : 'light') },
    ]
    const screens = [
      ...visibleNav(auth).map((n) => ({ id: `n-${n.id}`, name: n.label, icon: n.icon, run: go(n.to) })),
      { id: 'n-wa', name: 'WhatsApp', icon: Smartphone, words: 'conectar qr', run: go('/dashboard/connect') },
      { id: 'n-aj', name: 'Ajustes', icon: Settings2, words: 'perfil senha equipe configuracoes', run: go('/dashboard/settings') },
    ]
    const hit = (i) => !q || plain(`${i.name} ${i.words || ''}`).includes(plain(q))
    return [
      { title: 'Contatos', items: contacts },
      { title: 'Fazer', items: actions.filter(hit) },
      { title: 'Ir para', items: screens.filter(hit) },
    ].filter((g) => g.items.length)
  }, [q, found, navigate, auth])

  const flat = groups.flatMap((g) => g.items)
  const at = Math.min(cursor, Math.max(0, flat.length - 1))
  const run = (item) => {
    if (!item) return
    onClose()
    item.run()
  }
  const onKeyDown = (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
    if (step && flat.length) {
      e.preventDefault()
      const next = (at + step + flat.length) % flat.length
      setCursor(next)
      listRef.current?.querySelector(`[data-i="${next}"]`)?.scrollIntoView({ block: 'nearest' })
    } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault()
      run(flat[at])
    }
  }
  let i = -1
  return createPortal(
    <div className="fixed inset-0 z-[200] flex justify-center lg:pt-[min(130px,14dvh)]">
      <div className="v-fade absolute inset-0 bg-[var(--v-scrim)]" onClick={onClose} aria-hidden />
      <div ref={ref} role="dialog" aria-modal="true" aria-label="Buscar" className="v-in relative flex h-fit max-h-[min(560px,80dvh)] w-full max-w-[600px] flex-col border border-line bg-s3 text-ink shadow-2xl max-lg:h-full max-lg:max-h-none max-lg:border-0 max-lg:pt-[env(safe-area-inset-top)] lg:rounded-xl">
        <div className="flex shrink-0 items-center gap-3 border-b border-line px-[18px]">
          <Search size={20} strokeWidth={1.6} className="shrink-0 text-ink2" aria-hidden />
          <input
            data-autofocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setCursor(0)
            }}
            onKeyDown={onKeyDown}
            placeholder="Contato, ação ou tela"
            role="combobox"
            aria-expanded
            aria-controls={listId}
            aria-activedescendant={flat[at] ? `${listId}-${at}` : undefined}
            autoComplete="off"
            className="h-[52px] min-w-0 flex-1 bg-transparent text-base text-ink outline-none placeholder:text-ink3"
          />
          <button type="button" onClick={onClose} className="rounded-[5px] border border-line px-1.5 py-px text-xs font-medium text-ink3 max-lg:border-0 max-lg:p-2 max-lg:text-sm">
            <span className="max-lg:hidden">Esc</span>
            <span className="lg:hidden">Cancelar</span>
          </button>
        </div>
        <div ref={listRef} id={listId} role="listbox" aria-label="Resultados" className="vg-scrollbar min-h-0 overflow-y-auto pb-2">
          {found.failed && found.q === q ? <p className="px-[18px] pt-3 text-sm text-warn">Não deu para buscar os contatos agora.</p> : null}
          {groups.map((g) => (
            <div key={g.title} role="group" aria-label={g.title}>
              <p className="px-[18px] pb-1 pt-3 text-xs text-ink3">{g.title}</p>
              {g.items.map((item) => {
                i += 1
                const n = i
                const on = n === at
                return (
                  <div
                    key={item.id}
                    id={`${listId}-${n}`}
                    data-i={n}
                    role="option"
                    aria-selected={on}
                    onMouseMove={() => n !== at && setCursor(n)}
                    onClick={() => run(item)}
                    className={`mx-2 flex min-h-[42px] cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 max-lg:min-h-12 ${on ? 'bg-sel shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--v-go)_45%,transparent)]' : ''}`}
                  >
                    {item.contact ? <UserAvatar name={item.name} src={item.avatar} size="sm" autoFetch={false} /> : <item.icon size={20} strokeWidth={1.6} className="shrink-0 text-ink2" aria-hidden />}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">{item.name}</span>
                      {item.sub ? <span className="block truncate text-xs text-ink2">{item.sub}</span> : null}
                    </span>
                    {on ? <span className="hidden shrink-0 text-xs text-ink2 lg:inline">{item.hint ? `${item.hint} ` : ''}<kbd className="ml-1.5 rounded-[5px] border border-line px-1.5 py-px font-sans text-ink3">Enter</kbd></span> : null}
                  </div>
                )
              })}
            </div>
          ))}
          {!flat.length && !searching ? <p className="px-[18px] py-8 text-center text-ink2">Nada com “{q}”.</p> : null}
        </div>
      </div>
    </div>,
    document.body,
  )
}
