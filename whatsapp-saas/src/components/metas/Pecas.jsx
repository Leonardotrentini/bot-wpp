import { diaCurto, numero, reais } from '../../lib/metas.js'

export function Barra({ valor, className = '' }) {
  const pct = Math.max(0, Math.min(100, valor || 0))
  return (
    <div
      className={`h-2 overflow-hidden rounded-full bg-track ${className}`}
      role="progressbar"
      aria-valuenow={Math.round(pct)}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div
        className={`h-full rounded-full transition-[width] duration-700 ${valor >= 100 ? 'bg-go' : 'bg-go'}`}
        style={{ width: `${pct}%` }}
      />
    </div>
  )
}

export const ITENS = {
  leads: { nome: 'Mensagens de novos leads', formato: numero },
  qualificados: { nome: 'Leads qualificados', formato: numero },
  orcamentos: { nome: 'Orçamentos', formato: numero },
  vendasNovas: { nome: 'Vendas para clientes novos', formato: numero },
  vendas: { nome: 'Vendas no total', formato: numero },
  faturamento: { nome: 'Faturamento', formato: reais },
  investimento: { nome: 'Investimento', formato: reais },
}

const SITUACAO = {
  fechada: { texto: 'Encerrada', classe: 'text-ink3' },
  atual: { texto: 'Esta semana', classe: 'text-go' },
  futura: { texto: 'A seguir', classe: 'text-ink3' },
}

export function Semanas({ semanas }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {semanas.map((s) => (
        <div
          key={s.numero}
          className={`rounded-xl border p-4 ${s.situacao === 'atual' ? 'border-go bg-sel' : 'border-line bg-s1'}`}
        >
          <div className="mb-3 flex items-baseline justify-between gap-2">
            <p className="font-semibold text-ink">Semana {s.numero}</p>
            <p className="text-xs text-ink3">
              {diaCurto(s.inicio)} a {diaCurto(s.fim)}
            </p>
          </div>
          <p className={`-mt-2 mb-3 text-xs ${SITUACAO[s.situacao].classe}`}>{SITUACAO[s.situacao].texto}</p>
          <ul className="space-y-3">
            {Object.entries(s.itens).map(([chave, item]) => {
              const { nome, formato } = ITENS[chave]
              const atraso = chave !== 'investimento' && item.ajustada > item.meta
              return (
                <li key={chave}>
                  <div className="flex items-baseline justify-between gap-2 text-sm">
                    <span className="text-ink2">{nome}</span>
                    <span className="whitespace-nowrap font-medium tabular-nums text-ink">
                      {formato(item.realizado)} <span className="text-ink3">/ {formato(item.meta)}</span>
                    </span>
                  </div>
                  <Barra valor={item.meta ? (item.realizado / item.meta) * 100 : 0} className="mt-1 !h-1.5" />
                  {atraso && (
                    <p className="mt-1 text-xs text-warn">
                      Para recuperar o mês: {formato(item.ajustada)}
                    </p>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      ))}
    </div>
  )
}

const MEDALHAS = { 1: '🥇', 2: '🥈', 3: '🥉' }

export function Ranking({ linhas }) {
  if (!linhas?.length) return <p className="text-sm text-ink2">Ninguém no ranking deste mês ainda.</p>
  return (
    <ol className="space-y-2">
      {linhas.map((l, i) => (
        <li
          key={`${l.nome}-${i}`}
          className={`rounded-xl border px-4 py-3 ${l.voce ? 'border-go bg-sel' : 'border-line bg-s1'}`}
        >
          <div className="mb-2 flex items-center gap-3">
            <span className="w-8 shrink-0 text-center text-lg font-semibold tabular-nums text-ink2">
              {(l.pct > 0 && MEDALHAS[l.posicao]) || `${l.posicao}º`}
            </span>
            <span className="min-w-0 flex-1 truncate font-medium text-ink">
              {l.nome}
              {l.voce && <span className="ml-2 text-xs text-go">você</span>}
            </span>
            <span className="text-xs text-ink3">
              {l.vendas} {l.vendas === 1 ? 'venda' : 'vendas'}
            </span>
            <span className="w-16 text-right font-semibold tabular-nums text-ink">{numero(l.pct)}%</span>
          </div>
          <Barra valor={l.pct} />
        </li>
      ))}
    </ol>
  )
}

/** Cartão com valor feito, alvo e barra. */
export function Progresso({ chave, realizado, meta }) {
  if (meta == null) return null
  const { nome, formato } = ITENS[chave]
  const pct = meta ? (realizado / meta) * 100 : 0
  return (
    <div className="rounded-xl border border-line bg-s1 p-4">
      <p className="text-sm text-ink2">{nome}</p>
      <p className="mt-1 text-xl font-semibold tabular-nums text-ink">{formato(realizado)}</p>
      <div className="mb-2 mt-1 flex justify-between text-xs text-ink3">
        <span>Meta: {formato(meta)}</span>
        <span className="tabular-nums">{Math.floor(pct)}%</span>
      </div>
      <Barra valor={pct} />
    </div>
  )
}
