import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Loader2 } from 'lucide-react'
import { Card } from '../../components/common/Card.jsx'
import { Button } from '../../components/common/Button.jsx'
import { Avisos } from '../../components/metas/Avisos.jsx'
import { ConfigurarMeta } from '../../components/metas/ConfigurarMeta.jsx'
import { PainelEmpresa } from '../../components/metas/PainelEmpresa.jsx'
import { Progresso, Ranking, Semanas } from '../../components/metas/Pecas.jsx'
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

  if (!real) return <Card>As metas usam os dados reais do CRM e não aparecem no modo demonstração.</Card>

  const dono = dados?.dono
  const temMeta = Boolean(dados?.meta)
  const abas = dono
    ? [
        temMeta && ['empresa', 'Empresa'],
        temMeta && ['vendedores', 'Vendedores'],
        temMeta && ['ranking', 'Ranking'],
        ['configurar', 'Configurar meta'],
        ['avisos', 'Avisos'],
      ].filter(Boolean)
    : [['eu', 'Minha meta'], ['ranking', 'Ranking'], ['avisos', 'Avisos']]
  const ativa = abas.some(([id]) => id === aba) ? aba : abas[0][0]

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="sm" aria-label="Mês anterior" onClick={() => trocarMes(-1)}>
            <ChevronLeft className="h-5 w-5" />
          </Button>
          <h2 className="min-w-44 text-center text-lg font-semibold text-stone-50">{nomeDoMes(mes)}</h2>
          <Button variant="ghost" size="sm" aria-label="Próximo mês" onClick={() => trocarMes(1)}>
            <ChevronRight className="h-5 w-5" />
          </Button>
        </div>
        {dados && (
          <div className="flex flex-wrap gap-1" role="tablist">
            {abas.map(([id, nome]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={id === ativa}
                onClick={() => setAba(id)}
                className={`rounded-lg px-3 py-2 text-sm font-medium transition ${id === ativa ? 'bg-accent-500/15 text-accent-400' : 'text-stone-400 hover:bg-white/5 hover:text-stone-100'}`}
              >
                {nome}
              </button>
            ))}
          </div>
        )}
      </div>

      {erro && (
        <Card className="flex flex-wrap items-center justify-between gap-3 text-sm text-amber-200">
          {erro}
          <Button size="sm" variant="secondary" onClick={carregar}>Tentar de novo</Button>
        </Card>
      )}
      {!dados && !erro && (
        <div className="flex justify-center py-16 text-stone-400">
          <Loader2 className="h-6 w-6 animate-spin" aria-label="Carregando" />
        </div>
      )}

      {dados && ativa === 'empresa' && <PainelEmpresa dados={dados} />}
      {dados && ativa === 'vendedores' && <Vendedores vendedores={dados.vendedores} />}
      {dados && ativa === 'eu' && (dados.eu ? <MetaVendedor vendedor={dados.eu} /> : <Card>Sua meta deste mês ainda não foi definida.</Card>)}
      {dados && ativa === 'ranking' && (
        <Card className="max-w-3xl space-y-4">
          <div>
            <h3 className="font-semibold text-stone-50">Ranking do mês</h3>
            <p className="text-xs text-stone-500">Conta a % da meta de cada um, então metas diferentes competem de igual para igual.</p>
          </div>
          <Ranking linhas={dados.ranking} />
        </Card>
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
    </div>
  )
}
