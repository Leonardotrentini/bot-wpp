/** Do primeiro oi à venda: barra com o corte, parte dos contatos do começo que chegou ali e quantidade. */
const isSale = (s) => s.systemKey === 'purchase' || /^(venda|compra)/i.test(s.label)
const NAMES = { leads: 'Contatos novos', qualified: 'Qualificados', quote: 'Orçamento enviado', purchase: 'Venda' }
const DEFAULTS = ['Leads', 'Lead qualificado', 'Orçamento', 'Compra']

export function FunnelBars({ steps }) {
  const max = Math.max(1, ...steps.map((s) => s.value))
  const first = steps[0]?.systemKey === 'leads' ? 'todos os contatos novos' : 'quem entrou na primeira etapa'
  return (
    <ol>
      {steps.map((s, i) => {
        // Quem compra hoje pode ter chegado antes do período: acima de 100% a conta não diz nada.
        const pass = i && steps[0].value >= s.value && steps[0].value ? Math.round((s.value / steps[0].value) * 100) : null
        const name = s.systemKey && DEFAULTS.includes(s.label) ? NAMES[s.systemKey] : s.label
        return (
          <li key={`${s.label}${i}`} className="flex h-9 items-center gap-4 max-lg:h-10 max-lg:gap-3">
            <span className="w-[140px] shrink-0 truncate text-ink2 max-lg:w-[128px]" title={name}>{name}</span>
            <span className="min-w-0 flex-1 px-1">
              <i className={`block h-3.5 transition-[width] duration-[280ms] ${isSale(s) ? 'bg-gold-fill' : 'bg-go'}`} style={{ width: s.value ? `max(5px, ${(s.value / max) * 100}%)` : 0, transform: 'skewX(-35deg)' }} aria-hidden />
            </span>
            <span className="v-num w-9 shrink-0 text-right text-xs text-ink3" title={pass == null ? undefined : `${pass}% de ${first}`}>{pass == null ? '' : `${pass}%`}</span>
            <span className="v-num w-9 shrink-0 text-right font-semibold">{s.value.toLocaleString('pt-BR')}</span>
          </li>
        )
      })}
    </ol>
  )
}
