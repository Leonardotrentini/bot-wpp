import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { Badge } from '../../components/common/Badge.jsx'
import { Button } from '../../components/common/Button.jsx'
import { Card } from '../../components/common/Card.jsx'
import { ListSkeleton } from '../../components/common/Skeleton.jsx'
import { ErrorState } from '../../components/common/States.jsx'
import { Tabs } from '../../components/common/Tabs.jsx'
import { Page } from '../../components/layout/Page.jsx'
import { ListaDoDia } from '../../components/checklist/ListaDoDia.jsx'
import { RankingPontos } from '../../components/checklist/RankingPontos.jsx'
import { TabelaPontos } from '../../components/checklist/TabelaPontos.jsx'
import { Barra } from '../../components/metas/Pecas.jsx'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { checklistApi } from '../../services/checklistApi.js'
import { mesAtual, numero } from '../../lib/metas.js'
import { resolveUseRealApi } from '../../lib/runtimeEnv.js'

/** Carrega e atualiza sozinho a cada minuto, só com a aba visível. */
function useAtualizado(buscar) {
  const [estado, setEstado] = useState({ dados: null, erro: false })
  const pedido = useRef(0)
  const carregar = useCallback(async () => {
    const n = ++pedido.current
    try {
      const { data } = await buscar()
      if (n === pedido.current) setEstado({ dados: data, erro: false })
    } catch {
      if (n === pedido.current) setEstado((a) => ({ ...a, erro: true }))
    }
  }, [buscar])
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
  const definir = (dados) => {
    pedido.current += 1
    setEstado({ dados, erro: false })
  }
  return { ...estado, carregar, definir }
}

function Lista({ usuario }) {
  const toast = useToast()
  const buscar = useCallback(() => checklistApi.lista(usuario), [usuario])
  const { dados, erro, carregar, definir } = useAtualizado(buscar)
  useEffect(() => {
    if (!dados?.preparando) return undefined
    const t = setTimeout(carregar, 5000)
    return () => clearTimeout(t)
  }, [dados, carregar])
  const mudar = async (item, acao) => {
    try {
      const { data } = await checklistApi.mudar(item.id, acao)
      definir(data)
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Não foi possível salvar.')
      carregar()
    }
  }
  if (!dados) return erro ? <ErrorState title="Não foi possível carregar a lista." onRetry={carregar} /> : <ListSkeleton avatar={false} />
  return (
    <>
      {erro ? <p className="mb-3 text-sm text-warn" role="status">Sem atualizar agora. Mostrando a última versão.</p> : null}
      <ListaDoDia dados={dados} leitura={Boolean(usuario)} aoMudar={mudar} />
    </>
  )
}

const buscarEquipe = () => checklistApi.equipe()

function Equipe({ aoAbrir }) {
  const { dados, erro, carregar } = useAtualizado(buscarEquipe)
  if (!dados) return erro ? <ErrorState title="Não foi possível carregar a equipe." onRetry={carregar} /> : <ListSkeleton />
  return (
    <ul className="max-w-3xl space-y-2">
      {dados.equipe.map((m) => {
        const resolvidas = m.feitas + m.dispensadas
        return (
          <li key={m.userId}>
            <button type="button" onClick={() => aoAbrir(m)} className="flex w-full items-center gap-3 rounded-xl border border-line bg-s1 px-4 py-3 text-left transition-colors hover:bg-s2">
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="min-w-0 flex-1 truncate font-medium text-ink">{m.nome}</span>
                  {m.urgentesAbertas ? <Badge variant="warning">{m.urgentesAbertas} {m.urgentesAbertas === 1 ? 'urgente aberta' : 'urgentes abertas'}</Badge> : null}
                  <span className="v-num text-sm font-semibold text-ink">{numero(m.pontos)} pts</span>
                </span>
                {m.total ? <Barra valor={(resolvidas / m.total) * 100} className="my-2" /> : null}
                <span className="block text-xs text-ink3">
                  {m.total
                    ? [`${m.feitas} de ${m.total} feitas`, m.manuais && `${m.manuais} à mão`, m.dispensadas && `${m.dispensadas} ${m.dispensadas === 1 ? 'dispensada' : 'dispensadas'}`, m.sequencia > 0 && `${m.sequencia} ${m.sequencia === 1 ? 'dia fechado' : 'dias seguidos'}`].filter(Boolean).join(' · ')
                    : m.temLista ? 'Nada pendente hoje' : 'Ainda sem lista hoje'}
                </span>
              </span>
              <ChevronRight size={18} strokeWidth={1.6} className="shrink-0 text-ink3" aria-hidden />
            </button>
          </li>
        )
      })}
    </ul>
  )
}

export function Checklist() {
  const { isOrgOwner } = useAuth()
  const [aba, setAba] = useState(null)
  const [vendedor, setVendedor] = useState(null)
  if (!resolveUseRealApi()) return <Page title="Checklist"><Card>O checklist usa os dados reais do CRM e não aparece no modo demonstração.</Card></Page>

  const abas = [isOrgOwner && { id: 'equipe', label: 'Equipe' }, { id: 'lista', label: 'Minha lista' }, { id: 'ranking', label: 'Ranking' }, { id: 'pontos', label: 'Pontos' }].filter(Boolean)
  const ativa = aba || abas[0].id
  const hoje = new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'long', day: 'numeric', month: 'long' })

  return (
    <Page
      title="Checklist"
      actions={<span className="text-sm text-ink3 max-lg:pr-2.5 max-lg:text-xs">{hoje}</span>}
      tabs={<Tabs label="Partes do checklist" tabs={abas} active={ativa} onChange={(id) => { setAba(id); setVendedor(null) }} />}
      contentClassName="!pt-5"
    >
      {ativa === 'lista' && <Lista />}
      {ativa === 'equipe' && !vendedor && <Equipe aoAbrir={setVendedor} />}
      {ativa === 'equipe' && vendedor && (
        <>
          <div className="mb-4 flex items-center gap-3">
            <Button size="sm" variant="secondary" onClick={() => setVendedor(null)}>Voltar para a equipe</Button>
            <h2 className="min-w-0 truncate font-semibold text-ink">{vendedor.nome}</h2>
          </div>
          <Lista key={vendedor.userId} usuario={vendedor.userId} />
        </>
      )}
      {ativa === 'ranking' && <RankingPontos mes={mesAtual()} />}
      {ativa === 'pontos' && <TabelaPontos dono={isOrgOwner} />}
    </Page>
  )
}
