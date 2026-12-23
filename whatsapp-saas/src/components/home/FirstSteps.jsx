import { ArrowRight, Check } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAttention } from '../../contexts/AttentionContext.jsx'
import { getCrmSales } from '../../services/api.js'
import { Button } from '../common/Button.jsx'

/** Primeiros passos, marcados com dados reais. Some quando termina ou quando a pessoa dispensa. */
export function FirstSteps({ userId, waiting }) {
  const key = `vesto_passos_${userId}`
  const { whatsapp } = useAttention()
  const [hidden, setHidden] = useState(() => localStorage.getItem(key) === '1')
  const [sold, setSold] = useState(null)
  useEffect(() => {
    if (hidden) return undefined
    let alive = true
    getCrmSales({ limit: 1, page: 1 }).then(({ data }) => alive && setSold((data?.summary?.count || 0) > 0)).catch(() => {})
    return () => {
      alive = false
    }
  }, [hidden])
  if (hidden || sold == null || !waiting || waiting.failed || whatsapp.state === 'unknown') return null
  const steps = [
    { done: !['off', 'needs_qr'].includes(whatsapp.state), label: 'Conecte seu WhatsApp', to: '/dashboard/connect' },
    { done: waiting.any, label: 'Importe suas conversas', to: '/dashboard/chat' },
    { done: waiting.replied, label: 'Responda a primeira', to: '/dashboard/chat' },
    { done: sold, label: 'Registre uma venda', to: '/dashboard/sales?nova=1' },
  ]
  const missing = steps.filter((s) => !s.done).length
  // Quem já usa o CRM e só está com o WhatsApp fora do ar já vê a faixa do topo.
  if (!missing || (waiting.any && waiting.replied && sold)) return null
  return (
    <section aria-label="Primeiros passos">
      <div className="mb-2 flex items-center">
        <h2 className="flex-1 text-base font-semibold">Primeiros passos</h2>
        <Button size="sm" variant="ghost" onClick={() => { localStorage.setItem(key, '1'); setHidden(true) }}>Dispensar</Button>
      </div>
      <ol className="rounded-xl border border-line bg-s1">
        {steps.map((s, i) => (
          <li key={s.label} className="border-t border-line first:border-t-0">
            {s.done ? (
              <span className="flex min-h-[52px] items-center gap-3 px-4 text-ink3"><Check size={20} strokeWidth={1.8} className="text-go" aria-label="Feito" />{s.label}</span>
            ) : (
              <Link to={s.to} className="flex min-h-[52px] items-center gap-3 px-4 font-semibold hover:bg-s2">
                <span className="v-num w-5 text-center text-ink3">{i + 1}</span><span className="flex-1">{s.label}</span><ArrowRight size={18} strokeWidth={1.6} className="text-ink3" aria-hidden />
              </Link>
            )}
          </li>
        ))}
      </ol>
    </section>
  )
}
