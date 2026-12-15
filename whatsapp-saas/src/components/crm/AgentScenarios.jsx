// Cenários salvos: conversa + resultado esperado, rodados no rascunho antes de publicar. Nada é enviado.
import { useCallback, useEffect, useState } from 'react'
import { Pencil, Play, Plus, Trash2 } from 'lucide-react'
import { Button } from '../common/Button.jsx'
import { Spinner } from '../common/Spinner.jsx'
import { scenarioError } from '../../services/scenariosApi.js'

const VAZIO = { name: '', messages: [], stage: '', tags: [], expected: { responde: true, avisou: null, tag: '', etapa: '', proibidos: [] } }
const campo = 'w-full rounded-xl border border-brand-700 bg-brand-950/60 px-3 py-2 text-sm text-stone-100 outline-none focus:border-accent-500/60'
const usd = (v) => `US$ ${Number(v || 0).toFixed(4)}`
const ROTULO = { passou: ['Passou', 'text-emerald-300'], falhou: ['Falhou', 'text-red-300'], nao_rodado: ['Não rodado nesta configuração', 'text-amber-300'] }

const paraTexto = (msgs) => (msgs || []).map((m) => `${m.from === 'lead' ? 'lead' : 'agente'}: ${m.text.replace(/\n/g, '\\n')}`).join('\n')
const deTexto = (t) =>
  t.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
    const m = l.match(/^(lead|agente|sdr)\s*:\s*(.*)$/i)
    return { from: !m || m[1].toLowerCase() === 'lead' ? 'lead' : 'agente', text: (m ? m[2] : l).replace(/\\n/g, '\n') }
  })
const porVirgula = (t) => t.split(',').map((x) => x.trim()).filter(Boolean)

function Campo({ label, children }) {
  return (
    <label className="block min-w-0 space-y-1">
      <span className="text-xs text-stone-400">{label}</span>
      {children}
    </label>
  )
}

function Editor({ inicial, revisar, onSave, onCancel }) {
  const e = inicial.expected
  const [f, setF] = useState({
    name: inicial.name,
    conversa: paraTexto(inicial.messages),
    stage: inicial.stage || '',
    tags: (inicial.tags || []).join(', '),
    responde: e.responde !== false,
    avisou: e.avisou == null ? '' : e.avisou ? 'sim' : 'nao',
    tag: e.tag || '',
    etapa: e.etapa || '',
    proibidos: (e.proibidos || []).join('\n'),
  })
  const [busy, setBusy] = useState(false)
  const [erro, setErro] = useState(null)
  const set = (k) => (ev) => setF((p) => ({ ...p, [k]: ev.target.value }))
  const salvar = async () => {
    setBusy(true)
    setErro(null)
    try {
      await onSave({
        id: inicial.id,
        name: f.name,
        messages: deTexto(f.conversa),
        stage: f.stage,
        tags: porVirgula(f.tags),
        expected: {
          responde: f.responde,
          avisou: f.avisou === '' ? null : f.avisou === 'sim',
          tag: f.tag,
          etapa: f.etapa,
          proibidos: f.proibidos.split('\n').map((x) => x.trim()).filter(Boolean),
        },
      })
    } catch (err) {
      setErro(scenarioError(err, 'Não foi possível salvar o cenário.'))
      setBusy(false)
    }
  }
  return (
    <div className="space-y-3 rounded-xl border border-brand-700 p-3">
      {revisar && <p className="text-xs text-amber-200">Telefones, e-mails, links, perfis e o nome do contato foram trocados. Confira se sobrou algum dado pessoal antes de salvar.</p>}
      <Campo label="Nome do cenário">
        <input className={campo} value={f.name} onChange={set('name')} maxLength={120} placeholder="Ex.: pediu o link depois do preço" />
      </Campo>
      <Campo label="Conversa (uma mensagem por linha, com “lead:” ou “agente:”). Termina com o lead.">
        <textarea className={`${campo} font-mono text-xs leading-5`} rows={8} value={f.conversa} onChange={set('conversa')} />
      </Campo>
      <div className="grid gap-3 sm:grid-cols-2">
        <Campo label="Etapa em que o lead está (opcional)"><input className={campo} value={f.stage} onChange={set('stage')} /></Campo>
        <Campo label="Tags que o lead já tem (separe por vírgula)"><input className={campo} value={f.tags} onChange={set('tags')} /></Campo>
      </div>
      <p className="text-xs font-medium text-stone-300">Resultado esperado</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Campo label="O agente">
          <select className={campo} value={f.responde ? 'sim' : 'nao'} onChange={(ev) => setF((p) => ({ ...p, responde: ev.target.value === 'sim' }))}>
            <option value="sim">responde ao lead</option>
            <option value="nao">fica em silêncio</option>
          </select>
        </Campo>
        <Campo label="Aviso ao responsável">
          <select className={campo} value={f.avisou} onChange={set('avisou')}>
            <option value="">tanto faz</option>
            <option value="sim">avisa</option>
            <option value="nao">não avisa</option>
          </select>
        </Campo>
        <Campo label="Aplica a tag (opcional)"><input className={campo} value={f.tag} onChange={set('tag')} /></Campo>
        <Campo label="Termina na etapa (opcional)"><input className={campo} value={f.etapa} onChange={set('etapa')} /></Campo>
      </div>
      <Campo label="Textos proibidos na resposta (um por linha)">
        <textarea className={campo} rows={2} value={f.proibidos} onChange={set('proibidos')} />
      </Campo>
      {erro && <p className="text-sm text-red-300">{erro}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onCancel} disabled={busy}>Cancelar</Button>
        <Button onClick={salvar} disabled={busy}>{busy ? <Spinner /> : 'Salvar cenário'}</Button>
      </div>
    </div>
  )
}

/** compact = só o resultado e "Rodar todos" (tela de publicar). */
export function AgentScenarios({ api, compact = false }) {
  const [itens, setItens] = useState(null)
  const [erro, setErro] = useState(null)
  const [rodando, setRodando] = useState(null)
  const [gasto, setGasto] = useState(null)
  const [editando, setEditando] = useState(null)
  const [convs, setConvs] = useState(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      setItens((await api.list()).data.itens)
    } catch (err) {
      setErro(scenarioError(err, 'Não foi possível carregar os cenários.'))
    }
  }, [api])
  useEffect(() => {
    load()
  }, [load])

  const rodar = async (lista) => {
    setErro(null)
    let total = 0
    let feitos = 0
    const erros = []
    const fila = [...lista]
    setRodando({ feitos, de: lista.length })
    const trabalhar = async () => {
      for (let c = fila.shift(); c; c = fila.shift()) {
        try {
          const { data } = await api.run(c.id)
          total += data.lastRun.custoUsd || 0
          setItens((p) => p.map((x) => (x.id === data.id ? { ...x, lastRun: data.lastRun, resultado: data.resultado } : x)))
        } catch (err) {
          erros.push(`${c.name}: ${scenarioError(err, 'a simulação falhou.')}`)
        }
        feitos += 1
        setRodando({ feitos, de: lista.length })
      }
    }
    await Promise.all([trabalhar(), trabalhar()])
    setRodando(null)
    setGasto(total)
    if (erros.length) setErro(erros.slice(0, 3).join(' · '))
  }

  const acao = async (fn, falha) => {
    setBusy(true)
    setErro(null)
    try {
      await fn()
    } catch (err) {
      setErro(scenarioError(err, falha))
    } finally {
      setBusy(false)
    }
  }
  const abrirConversas = () => acao(async () => setConvs((await api.conversations()).data.itens), 'Não foi possível listar as conversas.')
  const daConversa = (id) =>
    acao(async () => {
      const { data } = await api.fromConversation(id)
      setConvs(null)
      setEditando({ ...data, revisar: true })
    }, 'Não foi possível montar o cenário.')
  const excluir = (c) => {
    if (window.confirm(`Excluir o cenário "${c.name}"?`)) acao(async () => { await api.remove(c.id); await load() }, 'Não foi possível excluir.')
  }

  if (!itens) return erro ? <p className="text-sm text-red-300">{erro}</p> : <Spinner />
  const conta = (r) => itens.filter((i) => i.resultado === r).length
  const ultimo = itens.reduce((s, i) => s + (i.lastRun?.custoUsd || 0), 0)
  const resumo = !itens.length
    ? 'Nenhum cenário salvo para testar esta configuração.'
    : `${itens.length} cenário(s): ${conta('passou')} passou, ${conta('falhou')} falhou, ${conta('nao_rodado')} não rodado nesta configuração.`
  const alerta = itens.length > 0 && conta('passou') < itens.length
  const barra = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className={`text-xs ${alerta ? 'text-amber-200' : 'text-stone-400'}`}>
        {compact && alerta ? 'Confira antes de publicar. ' : ''}{resumo}
        {gasto != null ? ` Custo desta rodada: ${usd(gasto)}.` : ultimo > 0 ? ` Da última vez custou ${usd(ultimo)}.` : ''}
      </p>
      {itens.length > 0 && (
        <Button variant="outline" onClick={() => rodar(itens)} disabled={Boolean(rodando)}>
          {rodando ? <Spinner /> : <Play className="h-4 w-4" />} {rodando ? `Rodando ${rodando.feitos}/${rodando.de}` : 'Rodar todos'}
        </Button>
      )}
    </div>
  )
  const falhas = (c) => c.resultado === 'falhou' && (c.lastRun.falhas || []).map((f) => <p key={f} className="text-xs text-red-300">{f}</p>)

  if (compact) {
    return (
      <div className={`space-y-2 rounded-xl border px-3 py-2 ${alerta ? 'border-amber-500/30 bg-amber-500/10' : 'border-brand-700'}`}>
        {barra}
        {erro && <p className="text-xs text-red-300">{erro}</p>}
        {itens.filter((c) => c.resultado === 'falhou').map((c) => (
          <div key={c.id}><p className="text-xs text-stone-200">{c.name}</p>{falhas(c)}</div>
        ))}
      </div>
    )
  }

  return (
    <div className="space-y-3">
      <p className="text-xs text-stone-500">Os cenários rodam no rascunho salvo (ou na versão no ar, se não houver rascunho). Nada é enviado; a IA cobra por rodada. Se o agente avisa ou não pode variar um pouco de uma rodada para outra.</p>
      {barra}
      {erro && <p className="text-sm text-red-300">{erro}</p>}
      {editando ? (
        <Editor
          key={editando.id || 'novo'}
          inicial={editando}
          revisar={editando.revisar}
          onCancel={() => setEditando(null)}
          onSave={async (body) => { await api.save(body); setEditando(null); await load() }}
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setEditando(VAZIO)}><Plus className="h-4 w-4" /> Novo cenário</Button>
          <Button variant="ghost" onClick={() => (convs ? setConvs(null) : abrirConversas())} disabled={busy}>{convs ? 'Fechar conversas' : 'Criar de uma conversa real'}</Button>
        </div>
      )}
      {convs && !editando && (
        <div className="max-h-60 overflow-y-auto rounded-xl border border-brand-700 p-2">
          {!convs.length && <p className="text-xs text-stone-500">Este agente ainda não atendeu ninguém.</p>}
          {convs.map((c) => (
            <button key={c.id} type="button" disabled={busy} onClick={() => daConversa(c.id)} className="block w-full truncate rounded-lg px-2 py-1.5 text-left text-sm text-stone-200 hover:bg-brand-800">
              {c.nome}
            </button>
          ))}
        </div>
      )}
      {itens.map((c) => (
        <div key={c.id} className="space-y-1 rounded-xl border border-brand-800 bg-brand-950/40 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="min-w-0 break-words text-sm text-stone-100">{c.name} <span className={`text-xs ${ROTULO[c.resultado][1]}`}>· {ROTULO[c.resultado][0]}</span></p>
            <div className="flex gap-1">
              <Button variant="ghost" onClick={() => rodar([c])} disabled={Boolean(rodando)} aria-label={`Rodar ${c.name}`}><Play className="h-4 w-4" /></Button>
              <Button variant="ghost" onClick={() => setEditando(c)} disabled={Boolean(rodando)} aria-label={`Editar ${c.name}`}><Pencil className="h-4 w-4" /></Button>
              <Button variant="ghost" onClick={() => excluir(c)} disabled={Boolean(rodando) || busy} aria-label={`Excluir ${c.name}`}><Trash2 className="h-4 w-4" /></Button>
            </div>
          </div>
          {falhas(c)}
          {c.lastRun && (
            <details className="text-xs text-stone-400">
              <summary className="cursor-pointer">Ver a última resposta</summary>
              <p className="mt-1 whitespace-pre-wrap text-stone-200">{c.lastRun.baloes?.join('\n\n') || 'Sem mensagem ao lead.'}</p>
              <p className="mt-1">{c.lastRun.avisou ? 'Avisou o responsável' : 'Não avisou'}{c.lastRun.tags?.length ? ` · tags: ${c.lastRun.tags.join(', ')}` : ''}{c.lastRun.etapa ? ` · etapa: ${c.lastRun.etapa}` : ''} · {usd(c.lastRun.custoUsd)}</p>
            </details>
          )}
        </div>
      ))}
    </div>
  )
}

const COLUNAS = [['responderam', 'Responderam'], ['chegaramAoPreco', 'Chegaram ao preço'], ['aceitaram', 'Aceitaram'], ['passaramParaHumano', 'Passaram para humano'], ['pendenciasVencidas', 'Pendências vencidas'], ['vendas', 'Vendas']]

export function VersionMetrics({ api }) {
  const [data, setData] = useState(null)
  const [erro, setErro] = useState(null)
  useEffect(() => {
    let vivo = true
    api.metrics().then((r) => vivo && setData(r.data)).catch((err) => vivo && setErro(scenarioError(err, 'Não foi possível carregar as métricas.')))
    return () => {
      vivo = false
    }
  }, [api])
  if (erro) return <p className="text-sm text-red-300">{erro}</p>
  if (!data) return <Spinner />
  if (!data.versoes.length) return null
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium text-stone-100">Resultado por versão</p>
      <div className="overflow-x-auto rounded-xl border border-brand-800">
        <table className="w-full text-left text-xs text-stone-300">
          <thead className="text-stone-400">
            <tr>
              <th className="px-2 py-2 font-medium">Versão</th>
              <th className="px-2 py-2 font-medium">Conversas</th>
              {COLUNAS.map(([k, l]) => <th key={k} className="px-2 py-2 font-medium">{l}</th>)}
            </tr>
          </thead>
          <tbody>
            {data.versoes.map((v) => (
              <tr key={v.versao} className="border-t border-brand-800">
                <td className="whitespace-nowrap px-2 py-2">{v.versao ? `v${v.versao}` : 'padrão'}{v.parcial ? ' *' : ''}</td>
                <td className="px-2 py-2">{v.conversas}{v.conversas < 30 && <span className="text-amber-300"> (amostra pequena)</span>}</td>
                {COLUNAS.map(([k]) => (
                  <td key={k} className="whitespace-nowrap px-2 py-2">{v[k]}{v.conversas ? ` (${Math.round((v[k] / v.conversas) * 100)}%)` : ''}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-stone-500">
        Últimos {data.dias} dias. Cada conversa conta para a versão que fez o primeiro atendimento. “Chegaram ao preço” procura um valor em R$ nas nossas mensagens; “Aceitaram” conta regra acionada depois do preço e, no SDR, consultoria ou call aceita.
        {data.versoes.some((v) => v.parcial) ? ' * Tem conversas de antes de 15/12/2026, quando passagens e pendências ainda não eram registradas: aceites, passagens e pendências aparecem a menos.' : ''}
      </p>
    </div>
  )
}
