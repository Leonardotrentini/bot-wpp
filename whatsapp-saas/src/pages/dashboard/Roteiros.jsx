import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ChevronRight, LoaderCircle, RotateCcw } from 'lucide-react'
import { Button } from '../../components/common/Button.jsx'
import { Select } from '../../components/common/Select.jsx'
import { ListSkeleton } from '../../components/common/Skeleton.jsx'
import { EmptyState, ErrorState, Notice } from '../../components/common/States.jsx'
import { Segmented, Tabs } from '../../components/common/Tabs.jsx'
import { Page } from '../../components/layout/Page.jsx'
import { Chip } from '../../components/roteiros/Chip.jsx'
import { RoteiroForm } from '../../components/roteiros/RoteiroForm.jsx'
import { Estrelas } from '../../components/roteiros/Estrelas.jsx'
import { MensagemView } from '../../components/roteiros/MensagemView.jsx'
import { RoteiroView } from '../../components/roteiros/RoteiroView.jsx'
import { MOMENTOS, mensagensDe } from '../../components/roteiros/mensagensProntas.js'
import { FORMATO, pedidoHint, pedidoTitle } from '../../components/roteiros/roteiroText.js'
import { serverMessage } from '../../components/crm/funnel/funnelHelpers.js'
import { useToast } from '../../contexts/ToastContext.jsx'
import { roteirosApi } from '../../services/roteirosApi.js'

const PRODUTO = { nome: '', preco: '', tecido: '', tamanhos: '', cores: '', detalhes: '', paraQuem: '' }
const BLANK = { formato: 'video', destino: 'anuncio', estilo: 'variado', etapa: 'chegada', tipos: ['oferta'], referencia: null, nichos: [], venda: 'atacado', oferta: '', diferenciais: '', prova: '', produto: PRODUTO }
const TABS = [{ id: 'gerar', label: 'Gerar' }, { id: 'prontos', label: 'Prontos' }, { id: 'meus', label: 'Gerados' }]
const POLL_MS = 2000
const clean = ({ produto, referencia, ...p }) => ({ ...p, ...(p.destino === 'produto' ? { produto } : {}), ...(p.formato === 'video' && referencia ? { referencia } : {}) })

/** Busca que nunca mostra a resposta de um pedido antigo. */
function useLoad(load) {
  const [state, setState] = useState({ load: null, data: null, failed: false })
  const [turn, setTurn] = useState(0)
  useEffect(() => {
    let live = true
    load()
      .then(({ data }) => live && setState({ load, data, failed: false }))
      .catch(() => live && setState({ load, data: null, failed: true }))
    return () => {
      live = false
    }
  }, [load, turn])
  const retry = () => {
    setState({ load: null, data: null, failed: false })
    setTurn((n) => n + 1)
  }
  return { ...(state.load === load ? state : { data: null, failed: false }), retry }
}

export function Roteiros() {
  const [params, setParams] = useSearchParams()
  const [pedido, setPedido] = useState(BLANK)
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const opcoes = useLoad(roteirosApi.opcoes)
  const tab = TABS.some((t) => t.id === params.get('aba')) ? params.get('aba') : 'gerar'
  const id = params.get('id')
  const [fresh, setFresh] = useState(null)
  const goTab = (aba) => setParams(aba === 'gerar' ? {} : { aba })

  const gerar = async (body) => {
    setBusy(true)
    try {
      const { data } = await roteirosApi.gerar(body)
      setFresh(data.geracao)
      setParams({ id: data.geracao.id })
      window.scrollTo(0, 0)
    } catch (err) {
      toast.error(serverMessage(err, 'Não deu para começar. Tente de novo.'))
    } finally {
      setBusy(false)
    }
  }

  if (id) return <Geracao key={id} id={id} first={fresh?.id === id ? fresh : null} motivos={opcoes.data?.motivos} onBack={() => goTab(fresh?.id === id ? 'gerar' : 'meus')} onRedo={gerar} busy={busy} />
  const off = opcoes.data && !opcoes.data.iaPronta
  return (
    <Page title="Gerador de Roteiro" tabs={<Tabs label="Roteiros" tabs={TABS} active={tab} onChange={goTab} />} contentClassName="lg:max-w-[860px]">
      <div className="pt-4">
        {tab === 'meus' ? (
          <Meus onOpen={(x) => setParams({ id: x })} onNew={() => goTab('gerar')} />
        ) : opcoes.failed ? (
          <ErrorState onRetry={opcoes.retry} />
        ) : !opcoes.data ? (
          <ListSkeleton rows={5} avatar={false} />
        ) : tab === 'prontos' ? (
          <Prontos nichos={opcoes.data.nichos} params={params} setParams={setParams} />
        ) : (
          <>
            {off ? (
              <Notice title="A geração com IA ainda não está ligada" className="mb-6" action={<Button variant="secondary" onClick={() => goTab('prontos')}>Ver prontos</Button>}>
                Os roteiros prontos já podem ser usados.
              </Notice>
            ) : null}
            <RoteiroForm opcoes={opcoes.data} pedido={pedido} onChange={setPedido} onSubmit={() => gerar(clean(pedido))} busy={busy} disabled={off} />
          </>
        )}
      </div>
    </Page>
  )
}

/** Biblioteca: um segmento por vez, com várias versões de cada ângulo (vídeo) ou momento (mensagem). */
function Prontos({ nichos, params, setParams }) {
  const nicho = nichos.some((n) => n.id === params.get('nicho')) ? params.get('nicho') : nichos[0].id
  const formato = params.get('formato') === 'mensagem' ? 'mensagem' : 'video'
  const go = (patch) => setParams({ aba: 'prontos', nicho, formato, ...patch }, { replace: true })
  const ordenados = [...nichos].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))
  return (
    <>
      <div className="flex flex-wrap items-end gap-x-5 gap-y-4">
        <Select label="Segmento" value={nicho} onChange={(e) => go({ nicho: e.target.value })} className="w-full lg:w-[300px]">
          {ordenados.map((n) => (
            <option key={n.id} value={n.id}>{n.nome}</option>
          ))}
        </Select>
        <Segmented label="O que você quer ver" value={formato} onChange={(x) => go({ formato: x })} options={Object.entries(FORMATO).map(([value, label]) => ({ value, label }))} />
      </div>
      {formato === 'mensagem' ? <MensagensProntas nicho={nicho} /> : <VideosProntos nicho={nicho} />}
    </>
  )
}

function Versoes({ list, current, onChange }) {
  if (list.length < 2) return null
  return (
    <fieldset className="mb-7 min-w-0">
      <legend className="mb-1.5 text-sm font-semibold">Versões</legend>
      <div className="flex flex-wrap gap-2">
        {list.map((r) => <Chip key={r.id} type="radio" name="versao" on={r.id === current.id} onChange={() => onChange(r.id)}>{r.titulo}</Chip>)}
      </div>
    </fieldset>
  )
}

function MensagensProntas({ nicho }) {
  const [momento, setMomento] = useState(MOMENTOS[0].id)
  const [titulo, setTitulo] = useState(null)
  const list = mensagensDe(nicho).filter((m) => m.momento === momento)
  const current = list.find((m) => m.titulo === titulo) || list[0]
  return (
    <>
      <Select label="Momento" value={momento} onChange={(e) => setMomento(e.target.value)} className="mb-6 mt-5 w-full lg:w-[300px]">
        {MOMENTOS.map((x) => <option key={x.id} value={x.id}>{x.nome}</option>)}
      </Select>
      <Versoes list={list} current={current} onChange={(id) => setTitulo(list.find((m) => m.id === id).titulo)} />
      <MensagemView key={current.id} mensagem={current} />
    </>
  )
}

function VideosProntos({ nicho }) {
  const load = useCallback(() => roteirosApi.prontos(nicho), [nicho])
  const { data, failed, retry } = useLoad(load)
  const [tipo, setTipo] = useState('oferta')
  const [id, setId] = useState(null)
  if (failed) return <ErrorState onRetry={retry} />
  if (!data) return <ListSkeleton rows={5} avatar={false} className="mt-6" />
  const todos = data.roteiros
  if (!todos.length) return <EmptyState title="Ainda não há roteiro pronto deste segmento" />
  const tipos = [...new Map(todos.map((r) => [r.tipo, r.nome]))]
  const atual = tipos.some(([t]) => t === tipo) ? tipo : tipos[0][0]
  const list = todos.filter((r) => r.tipo === atual)
  const current = list.find((r) => r.id === id) || list[0]
  return (
    <>
      <Tabs label="Tipo de vídeo" active={atual} onChange={setTipo} tabs={tipos.map(([t, label]) => ({ id: t, label }))} className="mb-6 mt-5" />
      <Versoes list={list} current={current} onChange={setId} />
      <RoteiroView key={current.id} roteiro={current} />
      <p className="mt-6 text-sm text-ink2">Antes de gravar, confira se tudo o que é dito vale para a sua loja.</p>
    </>
  )
}

const STATUS = { rodando: 'Gerando', erro: 'Não saiu' }
function Meus({ onOpen, onNew }) {
  const { data, failed, retry } = useLoad(roteirosApi.lista)
  if (failed) return <ErrorState onRetry={retry} />
  if (!data) return <ListSkeleton rows={5} avatar={false} />
  if (!data.geracoes.length) return <EmptyState title="Você ainda não gerou nada" action={<Button onClick={onNew}>Gerar os primeiros</Button>} />
  return (
    <ul className="overflow-hidden rounded-xl border border-line bg-s1">
      {data.geracoes.map((g) => (
        <li key={g.id} className="border-t border-line first:border-t-0">
          <button type="button" onClick={() => onOpen(g.id)} className="flex w-full items-center gap-4 px-4 py-3 text-left hover:bg-s2 focus-visible:-outline-offset-2 max-lg:min-h-[59px]">
            <span className="min-w-0 flex-1 text-sm leading-5">
              <span className="block truncate font-semibold">{pedidoTitle(g)}</span>
              <span className="block text-ink2">
                {pedidoHint(g.pedido)} ·{' '}
                {new Date(g.createdAt).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
              </span>
            </span>
            {STATUS[g.status] ? <span className={`text-sm ${g.status === 'erro' ? 'text-err' : 'text-ink2'}`}>{STATUS[g.status]}</span> : null}
            <ChevronRight size={18} strokeWidth={1.6} className="shrink-0 text-ink3" aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  )
}

const progress = (r) => (r?.situacao === 'julgando' ? 'O juiz está conferindo' : r?.rodada > 1 ? 'Melhorando com a crítica do juiz' : 'Escrevendo o seu texto')

function Geracao({ id, first, motivos, onBack, onRedo, busy }) {
  const [g, setG] = useState(first)
  const [failed, setFailed] = useState(false)
  const [turn, setTurn] = useState(0)
  const [tipo, setTipo] = useState(null)
  useEffect(() => {
    let live = true
    let timer
    const tick = async () => {
      try {
        const { data } = await roteirosApi.ver(id)
        if (!live) return
        setG(data.geracao)
        setFailed(false)
        if (data.geracao.status === 'rodando') timer = setTimeout(tick, POLL_MS)
      } catch {
        if (live) setFailed(true)
      }
    }
    tick()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [id, turn])
  const list = g?.roteiros || []
  const current = list.find((r) => r.tipo === tipo) || list.find((r) => r.situacao === 'pronto') || list[0]
  const rated = (t, nota) => setG((old) => ({ ...old, avaliacoes: { ...old.avaliacoes, [t]: nota } }))
  const done = current?.situacao === 'pronto'
  const text = done ? current : g?.status === 'rodando' && current?.rascunho ? { ...current.rascunho, tipo: current.tipo, nome: current.nome } : null
  const redo = current ? (
    <Button variant="secondary" loading={busy} disabled={g.status === 'rodando'} onClick={() => onRedo({ ...g.pedido, tipos: [current.tipo] })}>
      <RotateCcw size={16} strokeWidth={1.8} aria-hidden /> Gerar outro
    </Button>
  ) : null
  return (
    <Page title={g ? pedidoTitle(g) : 'Roteiros'} back={onBack} contentClassName="lg:max-w-[860px]">
      {failed ? (
        <ErrorState title="Perdi o contato com o servidor" onRetry={() => { setFailed(false); setTurn((n) => n + 1) }}>
          A geração continua mesmo com esta tela fechada.
        </ErrorState>
      ) : !g ? (
        <ListSkeleton rows={5} avatar={false} />
      ) : g.status === 'erro' && !list.some((r) => r.situacao === 'pronto') ? (
        <ErrorState title="A geração não saiu" onRetry={busy ? undefined : () => onRedo({ ...g.pedido, tipos: (g.pedido.tipos || []).slice(0, 1) })}>{g.erro}</ErrorState>
      ) : current ? (
        <>
          {list.length > 1 ? <Tabs label="Versões" active={current.tipo} onChange={setTipo} tabs={list.map((r) => ({ id: r.tipo, label: r.nome }))} className="mb-6" /> : null}
          {text ? (
            // Mesmo lugar para o rascunho e o final: o que a pessoa preencheu continua.
            <div key={current.tipo}>
              {done ? null : <Andamento>{progress(current)}. O texto ainda pode mudar.</Andamento>}
              {text.mensagens ? <MensagemView mensagem={text} action={redo} /> : <RoteiroView roteiro={text} action={redo} />}
              {done ? <Estrelas id={id} item={current} value={g.avaliacoes?.[current.tipo]} motivos={motivos} onSaved={rated} /> : null}
              {current.aprendeu ? <p className="mt-3 text-xs text-ink3">Escrito levando em conta {current.aprendeu === 1 ? 'a nota que você deu' : `as ${current.aprendeu} notas que você já deu`}.</p> : null}
            </div>
          ) : current.situacao === 'erro' ? (
            <EmptyState title="Este não saiu" action={redo}>{current.erro}</EmptyState>
          ) : g.status === 'erro' ? (
            <EmptyState title="Este ficou pela metade" action={redo}>{g.erro}</EmptyState>
          ) : (
            <Escrevendo text={progress(current)} />
          )}
        </>
      ) : (
        <Escrevendo text={progress()} />
      )}
    </Page>
  )
}

function Andamento({ children }) {
  return (
    <p role="status" className="mb-5 flex items-center gap-2.5 rounded-xl border border-line bg-s1 px-4 py-3 text-sm">
      <LoaderCircle size={16} strokeWidth={2} className="shrink-0 animate-spin text-go motion-reduce:animate-none" aria-hidden />
      {children}
    </p>
  )
}
function Escrevendo({ text }) {
  return (
    <>
      <Andamento>{text}. Ele aparece aqui; se sair desta tela, fica em Gerados.</Andamento>
      <ListSkeleton rows={5} avatar={false} />
    </>
  )
}
