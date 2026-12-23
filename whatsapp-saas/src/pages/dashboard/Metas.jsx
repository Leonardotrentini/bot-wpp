import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Card } from '../../components/common/Card.jsx'
import { Button, IconButton } from '../../components/common/Button.jsx'
import { ListSkeleton } from '../../components/common/Skeleton.jsx'
import { ErrorState } from '../../components/common/States.jsx'
import { Tabs } from '../../components/common/Tabs.jsx'
import { Page } from '../../components/layout/Page.jsx'
import { Avisos } from '../../components/metas/Avisos.jsx'
import { ConfigurarMeta } from '../../components/metas/ConfigurarMeta.jsx'
import { PainelEmpresa } from '../../components/metas/PainelEmpresa.jsx'
import { Progresso, Ranking, Semanas } from '../../components/metas/Pecas.jsx'
import { RankingPontos } from '../../components/checklist/RankingPontos.jsx'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { metasApi } from '../../services/metasApi.js'
import { resolveUseRealApi } from '../../lib/runtimeEnv.js'
import { mesAtual, mudarMes, nomeDoMes } from '../../lib/metas.js'

const CHAVES_VENDEDOR = ['faturamento', 'vendas', 'orcamentos', 'qualificados', 'leads']

function MetaVendedor({ vendedor }) {
  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {CHAVES_VENDEDOR.map((c) => (
          <Progresso key={c} chave={c} realizado={vendedor.realizado[c]} meta={vendedor.alvos[c]} />
        ))}
      </div>
      <Semanas semanas={vendedor.semanas} />
    </div>
  )
}

function Vendedores({ vendedores }) {
  const [id, setId] = useState(null)
  const atual = vendedores.find((v) => v.userId === id) || vendedores[0]
  if (!atual) return <Card>Nenhum vendedor com meta neste mês. Inclua em Configurar meta.</Card>
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-2">
        {vendedores.map((v) => (
          <Button key={v.userId} size="sm" variant={v === atual ? 'primary' : 'secondary'} aria-pressed={v === atual} onClick={() => setId(v.userId)}>
            {v.nome}
          </Button>
        ))}
      </div>
      <MetaVendedor vendedor={atual} />
    </div>
  )
}

export function Metas() {
  const { temChecklist } = useAuth()
  const [mes, setMes] = useState(mesAtual)
  const [aba, setAba] = useState(null)
  const [dados, setDados] = useState(null)
  const [erro, setErro] = useState('')
  const pedido = useRef(0)
  const real = resolveUseRealApi()

  const carregar = useCallback(async () => {
    if (!real) return
    const n = ++pedido.current
    try {
      const { data } = await metasApi.painel(mes)
      if (n !== pedido.current) return
      setDados(data)
      setErro('')
    } catch (err) {
      if (n === pedido.current) setErro(err?.response?.data?.message || 'Não foi possível carregar as metas.')
    }
  }, [mes, real])

  useEffect(() => {
    const inicio = setTimeout(carregar, 0)
    const visivel = () => document.visibilityState === 'visible' && carregar()
    const t = setInterval(visivel, 60_000)
    window.addEventListener('vesto:meta-mudou', carregar)
    document.addEventListener('visibilitychange', visivel)
    return () => {
      clearTimeout(inicio)
      clearInterval(t)
      window.removeEventListener('vesto:meta-mudou', carregar)
      document.removeEventListener('visibilitychange', visivel)
    }
  }, [carregar])

  const trocarMes = (delta) => {
    setMes((m) => mudarMes(m, delta))
    setDados(null)
    setErro('')
  }

  if (!real) return <Page title="Metas"><Card>As metas usam os dados reais do CRM e não aparecem no modo demonstração.</Card></Page>

  const dono = dados?.dono
  const temMeta = Boolean(dados?.meta)
  const abas = dono
    ? [
        temMeta && ['empresa', 'Empresa'],
        temMeta && ['vendedores', 'Vendedores'],
        temMeta && ['ranking', 'Ranking'],
        ['configurar', 'Configurar meta'],
        !temMeta && temChecklist && ['ranking', 'Ranking'],
        ['avisos', 'Avisos'],
      ].filter(Boolean)
    : [['eu', 'Minha meta'], ['ranking', 'Ranking'], ['avisos', 'Avisos']]
  const ativa = abas.some(([id]) => id === aba) ? aba : abas[0][0]

  return (
    <Page
      title="Metas"
      actions={
        <div className="flex items-center gap-0.5">
          <IconButton icon={ChevronLeft} label="Mês anterior" onClick={() => trocarMes(-1)} />
          <span className="min-w-[118px] text-center text-sm font-semibold text-ink max-lg:min-w-[104px]" aria-live="polite">{nomeDoMes(mes)}</span>
          <IconButton icon={ChevronRight} label="Próximo mês" onClick={() => trocarMes(1)} />
        </div>
      }
      tabs={dados ? <Tabs label="Partes das metas" tabs={abas.map(([id, label]) => ({ id, label }))} active={ativa} onChange={setAba} /> : null}
      contentClassName="!pt-5"
    >
      {erro ? <ErrorState title={erro} onRetry={carregar}>{dados ? 'Mostrando os últimos números carregados.' : undefined}</ErrorState> : null}
      {!dados && !erro && <ListSkeleton />}

      {dados && ativa === 'empresa' && <PainelEmpresa dados={dados} />}
      {dados && ativa === 'vendedores' && <Vendedores vendedores={dados.vendedores} />}
      {dados && ativa === 'eu' && (dados.eu ? <MetaVendedor vendedor={dados.eu} /> : <Card>Sua meta deste mês ainda não foi definida.</Card>)}
      {dados && ativa === 'ranking' && (
        <div className="space-y-5">
          <Card className="max-w-3xl space-y-4">
            <div>
              <h3 className="font-semibold text-ink">Ranking do mês</h3>
              <p className="text-xs text-ink3">Conta a % da meta de cada um, então metas diferentes competem de igual para igual.</p>
            </div>
            <Ranking linhas={dados.ranking} />
          </Card>
          {temChecklist ? <RankingPontos mes={mes} /> : null}
        </div>
      )}
      {dados && ativa === 'configurar' && (
        <ConfigurarMeta
          key={mes}
          mes={mes}
          dados={dados}
          aoSalvar={(novos) => {
            pedido.current += 1
            setDados(novos)
            setAba('empresa')
          }}
        />
      )}
      {dados && ativa === 'avisos' && <Avisos dados={dados} aoMudar={(novo) => setDados((a) => ({ ...a, ...novo }))} />}
    </Page>
  )
}
