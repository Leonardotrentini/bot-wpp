import { useEffect, useState } from 'react'
import { Card } from '../common/Card.jsx'
import { ListSkeleton } from '../common/Skeleton.jsx'
import { ErrorState } from '../common/States.jsx'
import { Barra } from '../metas/Pecas.jsx'
import { checklistApi } from '../../services/checklistApi.js'
import { numero } from '../../lib/metas.js'

const MEDALHAS = { 1: '🥇', 2: '🥈', 3: '🥉' }

/** Ranking de pontos do mês: checklist e resultados somados. */
export function RankingPontos({ mes }) {
  const [estado, setEstado] = useState({ mes: null })
  const [tentativa, setTentativa] = useState(0)

  useEffect(() => {
    let vivo = true
    const carregar = () =>
      checklistApi
        .ranking(mes)
        .then(({ data }) => vivo && setEstado({ mes, linhas: data.ranking }))
        .catch(() => vivo && setEstado((a) => (a.mes === mes && a.linhas ? a : { mes, erro: true })))
    carregar()
    window.addEventListener('vesto:meta-mudou', carregar)
    return () => {
      vivo = false
      window.removeEventListener('vesto:meta-mudou', carregar)
    }
  }, [mes, tentativa])

  const atual = estado.mes === mes ? estado : {}
  const topo = atual.linhas?.[0]?.pontos || 0
  return (
    <Card className="max-w-3xl space-y-4">
      <div>
        <h3 className="font-semibold text-ink">Ranking de pontos do mês</h3>
        <p className="text-xs text-ink3">Soma as tarefas do checklist, as listas fechadas, as vendas, os orçamentos e os contatos qualificados.</p>
      </div>
      {atual.erro ? <ErrorState title="Não foi possível carregar os pontos." onRetry={() => setTentativa((n) => n + 1)} /> : null}
      {!atual.linhas && !atual.erro ? <ListSkeleton rows={3} avatar={false} /> : null}
      {atual.linhas && !atual.linhas.length ? <p className="text-sm text-ink2">Ninguém no ranking deste mês ainda.</p> : null}
      {atual.linhas?.length ? (
        <ol className="space-y-2">
          {atual.linhas.map((l, i) => (
            <li key={`${l.nome}-${i}`} className={`rounded-xl border px-4 py-3 ${l.voce ? 'border-go bg-sel' : 'border-line bg-s1'}`}>
              <div className="mb-2 flex items-center gap-3">
                <span className="w-8 shrink-0 text-center text-lg font-semibold tabular-nums text-ink2">{(l.pontos > 0 && MEDALHAS[l.posicao]) || `${l.posicao}º`}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-ink">
                    {l.nome}
                    {l.voce && <span className="ml-2 text-xs text-go">você</span>}
                  </span>
                  <span className="block text-xs text-ink3">
                    Checklist {numero(l.tarefas + l.listas)} · Resultados {numero(l.resultados)}
                  </span>
                </span>
                <span className="whitespace-nowrap text-right font-semibold tabular-nums text-ink">{numero(l.pontos)} pts</span>
              </div>
              <Barra valor={topo ? (l.pontos / topo) * 100 : 0} />
            </li>
          ))}
        </ol>
      ) : null}
    </Card>
  )
}
