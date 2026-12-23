import { useState } from 'react'
import { Copy, Pencil, Search, Send, Trash2 } from 'lucide-react'
import { Button } from '../common/Button.jsx'
import { Input } from '../common/Input.jsx'
import { Menu } from '../common/Menu.jsx'
import { EmptyState, ErrorState, NoResults, Notice } from '../common/States.jsx'
import { Skeleton } from '../common/Skeleton.jsx'
import { Segmented } from '../common/Tabs.jsx'
import { matches } from './GroupPicker.jsx'
import { MediaChip, MessageText } from './MessagePreview.jsx'
import { plural } from './sendForm.js'

const TYPES = [
  { value: 'all', label: 'Todas' },
  { value: 'none', label: 'Texto' },
  { value: 'image', label: 'Imagem' },
  { value: 'video', label: 'Vídeo' },
  { value: 'document', label: 'PDF' },
]

function TemplateCard({ t, uses, busy, onEdit, onDuplicate, onDelete, onUse }) {
  return (
    <li className="flex flex-col rounded-xl border border-line bg-s1">
      <div className="flex items-center gap-1 pl-4 pr-1.5 pt-1.5">
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold max-lg:text-[15px]">{t.name}</h2>
        <Menu
          label={`Opções de ${t.name}`}
          title={t.name}
          disabled={busy}
          items={[
            { label: 'Editar', icon: Pencil, onSelect: () => onEdit(t) },
            { label: 'Duplicar', icon: Copy, onSelect: () => onDuplicate(t) },
            { label: 'Excluir', icon: Trash2, danger: true, onSelect: () => onDelete(t) },
          ]}
        />
      </div>
      <button type="button" onClick={() => onEdit(t)} disabled={busy} aria-label={`Editar ${t.name}`} className="flex w-full min-w-0 flex-1 flex-col items-stretch justify-start px-4 pb-3 pt-1 text-left focus-visible:-outline-offset-2">
        <MediaChip content={t} className="mb-1.5" />
        <div className="line-clamp-4 text-ink2 [&_span]:!font-normal [&_span]:!text-ink2 [&_span]:!no-underline">
          {t.body?.trim() ? <MessageText text={t.body} mentionsJson={t.mentionsJson} /> : <p className="text-sm">Sem legenda</p>}
        </div>
      </button>
      <div className="flex min-h-12 items-center gap-2 border-t border-line px-1.5 py-1">
        <Button variant="ghost" size="sm" onClick={() => onUse(t)}><Send size={18} strokeWidth={1.6} aria-hidden /> Usar em envio</Button>
        {uses ? <span className="ml-auto pr-2.5 text-xs text-ink3">{plural(uses, 'envio usa', 'envios usam')}</span> : null}
      </div>
    </li>
  )
}

export function TemplatesTab({ templates, uses, busyId, onNew, ...actions }) {
  const [q, setQ] = useState('')
  const [type, setType] = useState('all')
  if (templates.error && !templates.data) return <ErrorState title="Não deu para carregar as mensagens" onRetry={templates.reload} />
  const grid = 'grid grid-cols-2 gap-4 max-md:grid-cols-1 xl:grid-cols-3'
  if (!templates.data) return <div className={`${grid} pt-3`} role="status" aria-label="Carregando">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-44 !rounded-xl" />)}</div>
  const all = templates.data
  if (!all.length) return <EmptyState title="Nenhuma mensagem pronta" action={<Button onClick={onNew}>Nova mensagem</Button>}>Guarde aqui textos que você repete.</EmptyState>
  const list = all.filter((t) => (type === 'all' || (t.mediaType || 'none') === type) && (!q.trim() || matches(t.name, q) || matches(t.body, q)))
  return (
    <div className="pt-3">
      {templates.error ? <Notice className="mb-3" action={<Button size="sm" variant="secondary" onClick={templates.reload}>Tentar de novo</Button>}>Não deu para atualizar a lista.</Notice> : null}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="w-72 max-lg:w-full"><Input icon={Search} type="search" aria-label="Buscar mensagem" placeholder="Buscar mensagem" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <Segmented label="Tipo" options={TYPES} value={type} onChange={setType} />
      </div>
      {list.length ? (
        <ul className={grid}>{list.map((t) => <TemplateCard key={t.id} t={t} uses={uses[t.id]} busy={busyId === t.id} {...actions} />)}</ul>
      ) : (
        <NoResults
          title={q.trim() ? `Nenhuma mensagem com "${q.trim()}".` : 'Nenhuma mensagem desse tipo.'}
          onClear={() => {
            setQ('')
            setType('all')
          }}
        />
      )}
    </div>
  )
}
