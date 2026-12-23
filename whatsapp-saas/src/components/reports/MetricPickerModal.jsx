import { Check, Plus, Search } from 'lucide-react'
import { useMemo, useState } from 'react'
import { getMetricsByCategory } from '../../lib/reportMetricCatalog.js'
import { Input } from '../common/Input.jsx'
import { Modal } from '../common/Modal.jsx'

const NAMES = { groups: 'Grupos', crm: 'Conversas e vendas', meta: 'Anúncios', attr: 'Origem e custo' }

export function MetricPickerModal({ open, onClose, onSelect, existingMetricIds = [] }) {
  const [query, setQuery] = useState('')
  const grouped = useMemo(() => getMetricsByCategory(), [])
  const q = query.trim().toLowerCase()
  const list = Object.entries(grouped)
    .map(([cat, metrics]) => [cat, metrics.filter((m) => !q || `${m.label} ${m.description}`.toLowerCase().includes(q))])
    .filter(([, metrics]) => metrics.length)
  return (
    <Modal isOpen={open} onClose={onClose} title="Adicionar indicador">
      <div className="sticky -top-2 z-10 -mt-2 bg-s3 pb-3 pt-2">
        <Input icon={Search} type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar indicador" aria-label="Buscar indicador" />
      </div>
      {list.map(([cat, metrics]) => (
        <section key={cat} className="mb-3">
          <h3 className="pb-1 text-xs text-ink3">{NAMES[cat] || cat}</h3>
          {metrics.map((m) => {
            const added = existingMetricIds.includes(m.id)
            return (
              <button key={m.id} type="button" disabled={added} onClick={() => { onSelect(m.id); onClose() }} className="flex min-h-12 w-full items-center gap-3 border-t border-line py-2 text-left enabled:hover:bg-s2">
                <span className="min-w-0 flex-1"><span className={`block font-semibold ${added ? 'text-ink3' : ''}`}>{m.label}</span><span className="block text-xs text-ink2">{m.description}</span></span>
                {added ? <span className="flex items-center gap-1 text-xs text-ink3"><Check size={14} />Já está</span> : <Plus size={18} strokeWidth={1.6} className="text-go" aria-hidden />}
              </button>
            )
          })}
        </section>
      ))}
      {!list.length ? <p className="py-6 text-center text-ink2">Nenhum indicador com esse nome.</p> : null}
    </Modal>
  )
}
