// Cenários salvos: conversa + resultado esperado, rodados no rascunho antes de publicar. Nada é enviado.
import { useCallback, useEffect, useState } from 'react'
import { CircleCheck, CircleDashed, CircleX, Pencil, Play, Plus, Trash2 } from 'lucide-react'
import { Button, IconButton } from '../common/Button.jsx'
import { ConfirmModal } from '../common/Modal.jsx'
import { ListSkeleton } from '../common/Skeleton.jsx'
import { scenarioError } from '../../services/scenariosApi.js'
import { Callout, Field, Grid, SelectInput, TextArea, TextInput, plural, usd } from './agentsV2/ui.jsx'

const VAZIO = { name: '', messages: [], stage: '', tags: [], expected: { responde: true, avisou: null, tag: '', etapa: '', proibidos: [] } }
const ROTULO = {
  passou: ['Passou', 'text-go', CircleCheck],
  falhou: ['Falhou', 'text-err', CircleX],
  nao_rodado: ['Não rodado com esta configuração', 'text-ink3', CircleDashed],
}

const paraTexto = (msgs) => (msgs || []).map((m) => `${m.from === 'lead' ? 'cliente' : 'agente'}: ${m.text.replace(/\n/g, '\\n')}`).join('\n')
const deTexto = (t) =>
  t.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
    const m = l.match(/^(cliente|lead|agente|sdr)\s*:\s*(.*)$/i)
    return { from: !m || /^(cliente|lead)$/i.test(m[1]) ? 'lead' : 'agente', text: (m ? m[2] : l).replace(/\\n/g, '\n') }
  })
const porVirgula = (t) => t.split(',').map((x) => x.trim()).filter(Boolean)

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
  const set = (k) => (v) => setF((p) => ({ ...p, [k]: v }))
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
      setErro(scenarioError(err, 'Não deu para salvar o cenário.'))
      setBusy(false)
    }
  }
  return (
    <div className="space-y-5 border-t border-line pt-5">
      <h3 className="text-base font-semibold text-ink">{inicial.id ? 'Editar cenário' : 'Novo cenário'}</h3>
      {revisar && <Callout tone="warn">Telefones, e-mails, links, perfis e o nome do contato foram trocados. Confira se sobrou algum dado pessoal antes de salvar.</Callout>}
      <Field label="Nome do cenário">
        <TextInput value={f.name} onChange={set('name')} maxLength={120} placeholder="Ex.: pediu o link depois do preço" />
      </Field>
      <Field label="Conversa" hint="Uma mensagem por linha, começando com cliente: ou agente:. Termina com o cliente.">
        <TextArea rows={7} value={f.conversa} onChange={set('conversa')} />
      </Field>
      <Grid>
        <Field label="Etapa do cliente (opcional)">
          <TextInput value={f.stage} onChange={set('stage')} />
        </Field>
        <Field label="Tags que ele já tem" hint="Separe por vírgula.">
          <TextInput value={f.tags} onChange={set('tags')} />
        </Field>
      </Grid>
      <h3 className="border-t border-line pt-5 text-sm font-semibold text-ink">Resultado esperado</h3>
      <Grid>
        <Field label="O agente">
          <SelectInput value={f.responde ? 'sim' : 'nao'} onChange={(v) => setF((p) => ({ ...p, responde: v === 'sim' }))} options={[{ value: 'sim', label: 'Responde ao cliente' }, { value: 'nao', label: 'Fica em silêncio' }]} />
        </Field>
        <Field label="Aviso ao responsável">
          <SelectInput value={f.avisou} onChange={(v) => set('avisou')(v || '')} placeholder="Tanto faz" options={[{ value: 'sim', label: 'Avisa' }, { value: 'nao', label: 'Não avisa' }]} />
        </Field>
        <Field label="Põe a tag (opcional)">
          <TextInput value={f.tag} onChange={set('tag')} />
        </Field>
        <Field label="Termina na etapa (opcional)">
          <TextInput value={f.etapa} onChange={set('etapa')} />
        </Field>
      </Grid>
      <Field label="Textos que não podem aparecer" hint="Um por linha.">
        <TextArea rows={2} value={f.proibidos} onChange={set('proibidos')} />
      </Field>
      {erro && <Callout tone="error">{erro}</Callout>}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onCancel} disabled={busy}>
          Cancelar
        </Button>
        <Button onClick={salvar} loading={busy}>
          {busy ? 'Salvando' : 'Salvar cenário'}
        </Button>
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
  const [apagar, setApagar] = useState(null)

  const load = useCallback(async () => {
    try {
      setItens((await api.list()).data.itens)
    } catch (err) {
      setErro(scenarioError(err, 'Não deu para carregar os cenários.'))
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
          erros.push(`${c.name}: ${scenarioError(err, 'o teste falhou.')}`)
        }
        feitos += 1
        setRodando({ feitos, de: lista.length })
      }
    }
    await Promise.all([trabalhar(), trabalhar()])
    setRodando(null)
    setGasto(total)
    if (erros.length) setErro(erros.slice(0, 3).join(' '))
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
  const abrirConversas = () => acao(async () => setConvs((await api.conversations()).data.itens), 'Não deu para listar as conversas.')
  const daConversa = (id) =>
    acao(async () => {
      const { data } = await api.fromConversation(id)
      setConvs(null)
      setEditando({ ...data, revisar: true })
    }, 'Não deu para montar o cenário.')
  const excluir = async () => {
    await acao(async () => {
      await api.remove(apagar.id)
      await load()
    }, 'Não deu para excluir.')
    setApagar(null)
  }

  if (!itens) {
    return erro ? (
      <div className="space-y-3">
        <Callout tone="error">{erro}</Callout>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            setErro(null)
            load()
          }}
        >
          Tentar de novo
        </Button>
      </div>
    ) : (
      <ListSkeleton rows={compact ? 1 : 3} avatar={false} />
    )
  }
  const conta = (r) => itens.filter((i) => i.resultado === r).length
  const ultimo = itens.reduce((s, i) => s + (i.lastRun?.custoUsd || 0), 0)
  const partes = [
    conta('passou') && plural(conta('passou'), 'passou', 'passaram'),
    conta('falhou') && plural(conta('falhou'), 'falhou', 'falharam'),
    conta('nao_rodado') && plural(conta('nao_rodado'), 'não rodado com esta configuração', 'não rodados com esta configuração'),
  ].filter(Boolean)
  const resumo = itens.length ? `${plural(itens.length, 'cenário', 'cenários')}: ${partes.join(', ')}.` : compact ? 'Nenhum cenário salvo para testar antes de publicar.' : 'Nenhum cenário salvo ainda.'
  const alerta = itens.length > 0 && conta('passou') < itens.length
  const custo = gasto != null ? ` Esta rodada custou ${usd(gasto)}.` : ultimo > 0 ? ` A última rodada custou ${usd(ultimo)}.` : ''
  const barra = (
    <div className="flex flex-wrap items-center gap-3">
      <p className="min-w-0 flex-1 basis-56 text-sm text-ink2">
        {resumo}
        {custo}
      </p>
      {itens.length > 0 && (
        <Button size="sm" variant="secondary" onClick={() => rodar(itens)} loading={Boolean(rodando)}>
          {rodando ? `Rodando ${rodando.feitos} de ${rodando.de}` : <><Play size={16} strokeWidth={1.6} aria-hidden /> Rodar todos</>}
        </Button>
      )}
    </div>
  )
  const falhas = (c) =>
    c.resultado === 'falhou' &&
    (c.lastRun?.falhas || []).map((f) => (
      <p key={f} className="text-sm text-err">
        {f}
      </p>
    ))

  if (compact) {
    return (
      <div className="space-y-2">
        {alerta ? <Callout tone="warn">{barra}</Callout> : barra}
        {erro && <Callout tone="error">{erro}</Callout>}
        {itens
          .filter((c) => c.resultado === 'falhou')
          .map((c) => (
            <div key={c.id}>
              <p className="text-sm font-semibold text-ink">{c.name}</p>
              {falhas(c)}
            </div>
          ))}
      </div>
    )
  }

  return (
    <div className="space-y-5">
      <p className="max-w-[68ch] text-sm text-ink2">Conversas prontas para conferir se o agente continua respondendo certo. Rodam no rascunho salvo, nada é enviado, e cada rodada gasta IA. Uma resposta pode variar um pouco de uma vez para outra.</p>
      {barra}
      {erro && <Callout tone="error">{erro}</Callout>}
      {itens.length > 0 && !editando && (
        <ul className="divide-y divide-line border-y border-line">
          {itens.map((c) => {
            const [label, tone, Icon] = ROTULO[c.resultado] || ROTULO.nao_rodado
            return (
              <li key={c.id} className="space-y-1 py-2.5">
                <div className="flex items-center gap-1">
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-sm font-semibold text-ink">{c.name}</p>
                    <p className="flex items-center gap-1 text-xs text-ink2">
                      <Icon size={14} className={`shrink-0 ${tone}`} aria-hidden /> {label}
                    </p>
                  </div>
                  <IconButton icon={Play} size={18} label={`Rodar ${c.name}`} onClick={() => rodar([c])} disabled={Boolean(rodando)} />
                  <IconButton icon={Pencil} size={18} label={`Editar ${c.name}`} onClick={() => setEditando(c)} disabled={Boolean(rodando)} />
                  <IconButton icon={Trash2} size={18} label={`Excluir ${c.name}`} onClick={() => setApagar(c)} disabled={Boolean(rodando) || busy} />
                </div>
                {falhas(c)}
                {c.lastRun && (
                  <details className="text-sm text-ink2">
                    <summary className="inline-flex min-h-7 cursor-pointer items-center text-xs underline decoration-line underline-offset-4 hover:text-ink max-lg:min-h-10">Ver a última resposta</summary>
                    <p className="mt-1 whitespace-pre-wrap text-ink">{c.lastRun.baloes?.join('\n\n') || 'Sem mensagem ao cliente.'}</p>
                    <p className="mt-1 text-xs">
                      {[c.lastRun.avisou ? 'Avisou o responsável' : 'Não avisou', c.lastRun.tags?.length && `tags ${c.lastRun.tags.join(', ')}`, c.lastRun.etapa && `etapa ${c.lastRun.etapa}`, usd(c.lastRun.custoUsd)].filter(Boolean).join(', ')}
                    </p>
                  </details>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {editando ? (
        <Editor
          key={editando.id || 'novo'}
          inicial={editando}
          revisar={editando.revisar}
          onCancel={() => setEditando(null)}
          onSave={async (body) => {
            await api.save(body)
            setEditando(null)
            await load()
          }}
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={() => setEditando(VAZIO)}>
            <Plus size={16} strokeWidth={1.6} aria-hidden /> Cenário
          </Button>
          <Button size="sm" variant="ghost" onClick={() => (convs ? setConvs(null) : abrirConversas())} disabled={busy}>
            {convs ? 'Fechar conversas' : 'Criar de uma conversa real'}
          </Button>
        </div>
      )}
      {convs && !editando && (
        <ul className="vg-scrollbar max-h-60 divide-y divide-line overflow-y-auto border-y border-line">
          {!convs.length && <li className="py-3 text-sm text-ink2">Este agente ainda não atendeu ninguém.</li>}
          {convs.map((c) => (
            <li key={c.id}>
              <button type="button" disabled={busy} onClick={() => daConversa(c.id)} className="block min-h-11 w-full truncate text-left text-sm text-ink hover:bg-s2 focus-visible:-outline-offset-2 disabled:opacity-45">
                {c.nome}
              </button>
            </li>
          ))}
        </ul>
      )}
      <ConfirmModal isOpen={Boolean(apagar)} onClose={() => setApagar(null)} onConfirm={excluir} loading={busy} loadingLabel="Excluindo" title="Excluir cenário" message={`"${apagar?.name}" sai da lista e não volta.`} confirmLabel="Excluir cenário" />
    </div>
  )
}

const COLUNAS = [
  ['responderam', 'Responderam'],
  ['chegaramAoPreco', 'Chegaram ao preço'],
  ['aceitaram', 'Aceitaram'],
  ['passaramParaHumano', 'Foram para uma pessoa'],
  ['pendenciasVencidas', 'Passaram do prazo'],
  ['vendas', 'Vendas'],
]

export function VersionMetrics({ api }) {
  const [data, setData] = useState(null)
  const [erro, setErro] = useState(null)
  useEffect(() => {
    let vivo = true
    api
      .metrics()
      .then((r) => vivo && setData(r.data))
      .catch((err) => vivo && setErro(scenarioError(err, 'Não deu para carregar o resultado por versão.')))
    return () => {
      vivo = false
    }
  }, [api])
  if (erro) return <Callout tone="error">{erro}</Callout>
  if (!data) return <ListSkeleton rows={2} avatar={false} />
  if (!data.versoes.length) return null
  return (
    <section>
      <h2 className="text-base font-semibold text-ink">Resultado por versão</h2>
      <p className="mt-1 max-w-[68ch] text-sm text-ink2">Últimos {data.dias} dias. Cada conversa conta para a versão que fez o primeiro atendimento.</p>
      <div className="vg-scrollbar mt-3 overflow-x-auto border-y border-line">
        <table className="v-num w-full text-left text-sm text-ink">
          <thead className="text-xs text-ink3">
            <tr>
              <th className="py-2.5 pr-4 font-medium">Versão</th>
              <th className="py-2.5 pr-4 font-medium">Conversas</th>
              {COLUNAS.map(([k, l]) => (
                <th key={k} className="py-2.5 pr-4 font-medium">
                  {l}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.versoes.map((v) => (
              <tr key={v.versao} className="border-t border-line">
                <td className="whitespace-nowrap py-2.5 pr-4 font-semibold">
                  {v.versao || 'Padrão'}
                  {v.parcial ? '*' : ''}
                </td>
                <td className="whitespace-nowrap py-2.5 pr-4">
                  {v.conversas}
                  {v.conversas < 30 && <span className="text-xs text-ink3"> poucas ainda</span>}
                </td>
                {COLUNAS.map(([k]) => (
                  <td key={k} className="whitespace-nowrap py-2.5 pr-4">
                    {v[k]}
                    {v.conversas ? <span className="text-xs text-ink3"> {Math.round((v[k] / v.conversas) * 100)}%</span> : null}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 max-w-[68ch] text-xs text-ink3">
        Chegaram ao preço: procura um valor em R$ nas nossas mensagens. Aceitaram: conta a regra que valeu depois do preço e, no atendimento do sistema, consultoria ou reunião aceita.
        {data.versoes.some((v) => v.parcial) ? ' * Tem conversas de antes de 15/12/2026, quando passagens e prazos ainda não eram registrados: esses números aparecem a menos.' : ''}
      </p>
    </section>
  )
}
