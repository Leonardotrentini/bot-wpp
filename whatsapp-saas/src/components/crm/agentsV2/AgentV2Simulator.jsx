// Conversa de teste: usa o rascunho salvo. Nada é enviado ao WhatsApp nem gravado no Funil.
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowUp, Clock, ListChecks, MessagesSquare, RotateCcw, SlidersHorizontal } from 'lucide-react'
import { Button, ButtonProgress, IconButton } from '../../common/Button.jsx'
import { Modal } from '../../common/Modal.jsx'
import { Menu } from '../../common/Menu.jsx'
import { ListSkeleton } from '../../common/Skeleton.jsx'
import { useToast } from '../../../contexts/ToastContext.jsx'
import { agentsV2, apiError } from '../../../services/agentsV2Api.js'
import { agentScenarios } from '../../../services/scenariosApi.js'
import { dayTime } from '../../../lib/relativeTime.js'
import { AgentScenarios } from '../AgentScenarios.jsx'
import { friendly, friendlyText } from './groups.js'
import { Callout, Field, NumberInput, SelectInput, Switch, TextArea, TextInput, plural, usd } from './ui.jsx'
import { TOOL_INFO } from './tools.js'

const EXAMPLES = ['Oi, vi o anúncio e queria saber mais', 'Quanto custa?', 'Como funciona a entrega?']
const QUEM = { humano: 'uma pessoa atende', encerrado: 'encerrada' }
const plain = (msgs) => msgs.map(({ de, texto }) => ({ de, texto }))

function effects(r) {
  const e = r.efeitos || {}
  const out = []
  if (e.estagio) out.push(`Etapa: ${e.estagio.nome}${QUEM[e.estagio.quemAtua] ? ` (${QUEM[e.estagio.quemAtua]})` : ''}`)
  if (e.tagsAdicionadas?.length) out.push(`Pôs as tags: ${e.tagsAdicionadas.join(', ')}`)
  if (e.tagsRemovidas?.length) out.push(`Tirou as tags: ${e.tagsRemovidas.join(', ')}`)
  if (e.passouParaHumano) {
    const p = e.passouParaHumano
    out.push(`Passou para uma pessoa: ${p.motivo || p.gatilho}`)
    if (p.coleta) out.push(p.coleta.valor ? `${p.coleta.dado}: ${p.coleta.valor}` : `Esperaria só: ${p.coleta.dado}`)
    if (p.lembretes) out.push(`Lembretes: ${p.lembretes.join(' e ')}`)
    if (p.aviso) out.push(`Aviso ao responsável (não enviado no teste):\n${p.aviso}`)
  }
  if (e.ficha && Object.keys(e.ficha).length) out.push(`Ficha: ${Object.entries(e.ficha).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`).join(', ')}`)
  if (e.marcos?.length) out.push(`Combinado: ${e.marcos.map((m) => `${m.data} (${m.motivo})`).join(', ')}`)
  if (e.alertas?.length) out.push(`${plural(e.alertas.length, 'aviso', 'avisos')} (não enviado no teste)`)
  if (e.atalho) out.push('Enviaria um atalho')
  return out
}

/** O que ele faria além de responder. */
function Did({ r, model }) {
  const items = effects(r)
  const acoes = r.acoes || []
  if (!items.length && !acoes.length && !model) return null
  return (
    <details className="mt-1.5 text-xs text-ink2">
      <summary className="inline-flex min-h-7 cursor-pointer items-center underline decoration-line underline-offset-4 hover:text-ink max-lg:min-h-10">O que ele fez</summary>
      <ul className="space-y-1 pb-1">
        {items.map((x) => (
          <li key={x} className="whitespace-pre-wrap break-words">{x}</li>
        ))}
        {acoes.map((a, i) => (
          <li key={i} className="break-words">
            {TOOL_INFO[a.ferramenta]?.[0] || a.ferramenta}: {Object.values(a.entrada || {}).map((v) => (typeof v === 'object' ? JSON.stringify(v) : String(v))).join(', ') || 'sem dados'}
            {a.resultado?.ok === false ? <span className="text-err"> (não deu: {friendly(a.resultado.error)})</span> : null}
          </li>
        ))}
        {model && <li className="text-ink3">{model}</li>}
      </ul>
    </details>
  )
}

function modelLine(m) {
  return [
    m.modo === 'abertura' ? `Primeira mensagem pronta, versão ${m.variante}` : m.modelo,
    usd(m.custoUsd),
    m.usouReserva && 'mensagem de reserva',
    m.usouModeloReserva && 'modelo de reserva',
    m.modo === 'fu' && `retomou às ${m.quandoTexto}`,
  ]
    .filter(Boolean)
    .join(', ')
}

/** Guarda a conversa de teste fora do painel, para não sumir ao trocar de grupo. */
export function useTestChat(agentId) {
  const toast = useToast()
  const [msgs, setMsgs] = useState([])
  const [busy, setBusy] = useState(false)
  const [last, setLast] = useState(null)
  const [usePublished, setUsePublished] = useState(false)
  const [stage, setStage] = useState(null)
  const [total, setTotal] = useState(0)
  const turn = useRef(0)

  const run = useCallback(
    async (mensagens, extra = {}) => {
      const mine = ++turn.current
      setBusy(true)
      const t0 = performance.now()
      try {
        const { data } = await agentsV2.simulate(agentId, { mensagens, usarPublicada: usePublished, estado: stage ? { stageKey: stage } : undefined, ...extra })
        setTotal((t) => t + (data.custoUsd || 0))
        if (mine !== turn.current) return
        setLast(data)
        if (data.nadaAEnviar) {
          toast.info(friendly(data.motivo))
          return
        }
        const secs = Math.max(1, Math.round((performance.now() - t0) / 1000))
        const baloes = data.baloes || []
        setMsgs((cur) => [...cur, ...baloes.map((b, i) => ({ de: 'agente', texto: b, ...(i === baloes.length - 1 ? { meta: data, secs } : {}) }))])
        if (data.efeitos?.estagio?.key) setStage(data.efeitos.estagio.key)
      } catch (err) {
        if (mine === turn.current) toast.error(friendlyText(apiError(err, 'Não deu para testar. Tente de novo.')))
      } finally {
        if (mine === turn.current) setBusy(false)
      }
    },
    [agentId, usePublished, stage, toast],
  )
  const send = (texto) => {
    const next = [...msgs, { de: 'lead', texto }]
    setMsgs(next)
    run(plain(next))
  }
  const reset = () => {
    turn.current += 1
    setMsgs([])
    setLast(null)
    setStage(null)
    setBusy(false)
  }
  return { msgs, busy, last, usePublished, setUsePublished, stage, setStage, total, addCost: (v) => setTotal((t) => t + (v || 0)), run, send, reset }
}

export function AgentV2Simulator({ agent, config, chat, dirty, onSave, saving, hideTitle = false }) {
  const [text, setText] = useState('')
  const [win, setWin] = useState(null)
  const [hours, setHours] = useState(4)
  const boxRef = useRef(null)
  const { msgs, busy, last } = chat
  const stages = config?.funil?.estagios || []
  const persona = config?.identidade?.nome || agent.name

  useEffect(() => {
    const el = boxRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [msgs, busy])

  const send = () => {
    const t = text.trim()
    if (!t || busy) return
    setText('')
    chat.send(t)
  }

  return (
    <section className="flex h-full min-h-0 flex-col" aria-label="Conversa de teste">
      <div className="flex min-h-9 items-center">
        {hideTitle ? <span className="flex-1" /> : <h2 className="flex-1 text-base font-semibold text-ink">Conversa de teste</h2>}
        <IconButton icon={RotateCcw} size={18} label="Recomeçar a conversa de teste" disabled={!msgs.length && !chat.stage} onClick={chat.reset} />
        <Menu
          label="Opções do teste"
          title="Conversa de teste"
          items={[
            { label: 'Opções do teste', icon: SlidersHorizontal, onSelect: () => setWin('opcoes') },
            { label: 'Cenários salvos', icon: ListChecks, onSelect: () => setWin('cenarios') },
            { label: 'Comparar com uma conversa real', icon: MessagesSquare, onSelect: () => setWin('real') },
          ]}
        />
      </div>
      {chat.usePublished && <p className="text-xs text-ink2">Testando a versão que está no ar.</p>}

      <div ref={boxRef} className="vg-scrollbar mt-2 min-h-0 flex-1 overflow-y-auto" aria-live="polite">
        <div className="flex min-h-full flex-col justify-end gap-2 pb-3">
          {!msgs.length && !busy && (
            <>
              <p className="text-sm text-ink2">Nada é enviado de verdade. Cada resposta gasta um pouco da chave de IA da empresa.</p>
              <div className="flex flex-col items-end gap-2 pt-3" role="group" aria-label="Perguntas de exemplo">
                {EXAMPLES.map((q) => (
                  <button key={q} type="button" onClick={() => chat.send(q)} className="min-h-9 max-w-[88%] rounded-xl border border-line px-3 py-1.5 text-left text-sm text-ink hover:bg-s2 max-lg:min-h-11">
                    {q}
                  </button>
                ))}
              </div>
            </>
          )}
          {msgs.map((m, i) => (
            <div key={i} className={`max-w-[88%] rounded-xl px-3 py-2 text-sm text-ink ${m.de === 'lead' ? 'self-end bg-out' : 'self-start bg-s2'}`}>
              <p className="whitespace-pre-wrap break-words">{m.texto}</p>
              {m.meta ? (
                <>
                  <p className="mt-0.5 text-right text-xs text-ink2">
                    {persona}, {m.secs} s
                  </p>
                  <Did r={m.meta} model={modelLine(m.meta)} />
                </>
              ) : null}
            </div>
          ))}
          {busy && (
            <div className="self-start rounded-xl bg-s2 px-3 py-3 text-ink2" role="status">
              <span className="sr-only">{persona} está respondendo</span>
              <ButtonProgress />
            </div>
          )}
          {last?.avisos?.length > 0 && <Callout tone="warn">{friendly(last.avisos.join(' '))}</Callout>}
          {last?.erro && <Callout tone="error">A IA falhou: {last.erro}</Callout>}
          {msgs.length > 0 && !busy && last?.previsao?.length > 0 && (
            <details className="text-xs text-ink2">
              <summary className="inline-flex min-h-7 cursor-pointer items-center underline decoration-line underline-offset-4 hover:text-ink max-lg:min-h-10">Se o cliente não responder</summary>
              <ul className="space-y-1">
                {last.previsao.map((p, i) => (
                  <li key={i}>
                    {p.toque ? `${p.toque}ª retomada ${p.quandoTexto}${p.foraJanelaAjustado ? ' (ajustada para o horário)' : ''}${p.angulo ? `: ${p.angulo}` : ''}. ` : ''}
                    {p.depoisDoUltimo ? `Depois da última, ${p.estagio ? `vai para ${stages.find((s) => s.key === p.estagio)?.nome || p.estagio}` : 'fica na mesma etapa'}${p.tags?.length ? ` com as tags ${p.tags.join(', ')}` : ''}.` : ''}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      </div>

      {dirty && !chat.usePublished && (
        <div className="mb-2 flex items-center gap-2 text-xs text-ink2">
          <span className="flex-1">O teste usa o rascunho salvo.</span>
          <Button size="sm" variant="secondary" loading={saving} onClick={onSave}>
            Salvar
          </Button>
        </div>
      )}
      <form
        data-selection-bar={hideTitle ? '' : undefined}
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          send()
        }}
      >
        <div className="min-w-0 flex-1">
          <TextInput value={text} onChange={setText} placeholder="Escreva como se fosse um cliente" ariaLabel="Mensagem de teste" />
        </div>
        {text.trim() ? (
          <Button type="submit" disabled={busy} aria-label="Enviar no teste" className="!w-9 !px-0 max-lg:!w-11">
            <ArrowUp size={18} strokeWidth={1.8} aria-hidden />
          </Button>
        ) : null}
      </form>

      <Modal
        isOpen={win === 'opcoes'}
        onClose={() => setWin(null)}
        title="Opções do teste"
        footer={<Button onClick={() => setWin(null)}>Pronto</Button>}
      >
        <div className="space-y-6">
          <Switch checked={chat.usePublished} onChange={chat.setUsePublished} disabled={!agent.publishedVersion} label="Testar a versão que está no ar" />
          <Field label="Começar na etapa">
            <SelectInput value={chat.stage} onChange={chat.setStage} options={stages.map((s) => ({ value: s.key, label: s.nome }))} placeholder="A primeira" />
          </Field>
          <Field label="O cliente sumiu por" hint={msgs.length ? 'Mostra a mensagem que o agente mandaria para retomar.' : 'Escreva uma mensagem no teste antes.'}>
            <div className="flex flex-wrap items-center gap-3">
              <NumberInput value={hours} onChange={(v) => setHours(v || 1)} min={1} max={2000} suffix="horas" />
              <Button
                variant="secondary"
                disabled={busy || !msgs.length}
                onClick={() => {
                  setWin(null)
                  chat.run(plain(msgs), { avancarHoras: hours })
                }}
              >
                <Clock size={18} strokeWidth={1.6} aria-hidden /> Avançar o tempo
              </Button>
            </div>
          </Field>
          <p className="text-sm text-ink2">Gasto neste teste: {usd(chat.total)}.</p>
        </div>
      </Modal>
      <Modal isOpen={win === 'cenarios'} onClose={() => setWin(null)} title="Cenários salvos" size="lg">
        {win === 'cenarios' && <AgentScenarios key={agent.draftUpdatedAt || agent.id} api={agentScenarios(agent.id)} />}
      </Modal>
      <Modal isOpen={win === 'real'} onClose={() => setWin(null)} title="Comparar com uma conversa real" size="xl">
        {win === 'real' && <Replay agent={agent} usePublished={chat.usePublished} onCost={chat.addCost} />}
      </Modal>
    </section>
  )
}

function Replay({ agent, usePublished, onCost }) {
  const toast = useToast()
  const [id, setId] = useState('')
  const [turns, setTurns] = useState(3)
  const [data, setData] = useState(null)
  const [convs, setConvs] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    agentsV2
      .conversations(agent.id)
      .then((r) => alive && setConvs(r.data.items || []))
      .catch((err) => {
        if (!alive) return
        setConvs([])
        setError(apiError(err, 'Não deu para listar as conversas.'))
      })
    return () => {
      alive = false
    }
  }, [agent.id])

  const run = async () => {
    setBusy(true)
    setData(null)
    try {
      const r = await agentsV2.replay(agent.id, { conversationId: id.trim(), turnos: turns, usarPublicada: usePublished })
      setData(r.data)
      onCost(r.data.custoUsd)
    } catch (err) {
      toast.error(apiError(err, 'Não deu para comparar.'))
    } finally {
      setBusy(false)
    }
  }
  if (!convs) return <ListSkeleton rows={4} />
  return (
    <div className="space-y-5">
      <p className="max-w-[68ch] text-sm text-ink2">O agente responde de novo uma conversa que já aconteceu, e você compara com o que foi dito de verdade. Nada é enviado.</p>
      {error && <Callout tone="error">{error}</Callout>}
      <div className="grid gap-5 lg:grid-cols-2">
        <Field label="Conversa atendida por este agente">
          <SelectInput
            value={convs.some((c) => c.conversationId === id) ? id : null}
            onChange={(v) => setId(v || '')}
            options={convs.map((c) => ({ value: c.conversationId, label: `${c.nome || c.telefone}, ${c.estagio}` }))}
            placeholder={convs.length ? 'Escolha' : 'Nenhuma conversa atendida ainda'}
          />
        </Field>
        <Field label="Ou cole o código da conversa" hint="É o que vem depois de c= no endereço da conversa.">
          <TextInput value={id} onChange={setId} />
        </Field>
      </div>
      <div className="flex flex-wrap items-end gap-4">
        <Field label="Mensagens do cliente para comparar">
          <NumberInput value={turns} onChange={(v) => setTurns(Math.max(1, Math.min(5, v || 1)))} min={1} max={5} suffix="no máximo 5" />
        </Field>
        <Button onClick={run} loading={busy} disabled={!id.trim()}>
          {busy ? 'Comparando' : 'Comparar'}
        </Button>
      </div>
      {data && (
        <div className="space-y-6 border-t border-line pt-5">
          <p className="text-sm text-ink2">
            {data.lead?.nome || 'Cliente'}, {plural(data.turnos.length, 'mensagem', 'mensagens')}, {usd(data.custoUsd)}
          </p>
          {!data.turnos.length && <p className="text-sm text-ink2">Nenhuma mensagem do cliente com resposta nesta conversa.</p>}
          {data.turnos.map((t, i) => (
            <div key={i} className="space-y-3">
              <div>
                <p className="text-xs text-ink3">Cliente, {dayTime(t.em)}</p>
                <p className="whitespace-pre-wrap break-words text-sm font-semibold text-ink">{t.leadDisse.join('\n')}</p>
              </div>
              <div className="grid gap-4 lg:grid-cols-2">
                <Side title={usePublished ? 'O agente no ar responderia' : 'O rascunho responderia'} empty="Não responderia." items={t.agenteResponderia.map((texto) => ({ texto }))}>
                  <Did r={t} />
                  {t.erro && <p className="text-xs text-err">{t.erro}</p>}
                </Side>
                <Side title="O que foi respondido" empty="Ninguém respondeu." items={t.respostaReal} />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
const ORIGEM = { humano: 'uma pessoa', agente: 'o agente', sdr: 'atendimento do sistema', fluxo: 'um fluxo' }
function Side({ title, items, empty, children }) {
  return (
    <div className="space-y-1.5">
      <p className="text-xs text-ink2">{title}</p>
      {!items.length && <p className="text-sm text-ink3">{empty}</p>}
      {items.map((b, i) => (
        <p key={i} className="w-fit whitespace-pre-wrap break-words rounded-xl bg-s2 px-3 py-2 text-sm text-ink">
          {b.texto}
          {b.origem ? <span className="block text-xs text-ink3">{ORIGEM[b.origem] || b.origem}</span> : null}
        </p>
      ))}
      {children}
    </div>
  )
}

export function PromptText({ data }) {
  return (
    <div className="space-y-3">
      <p className="text-sm text-ink2">É tudo o que o agente recebe do rascunho antes de responder, com {data?.chars?.toLocaleString('pt-BR')} letras (cerca de {data?.tokensAprox?.toLocaleString('pt-BR')} unidades cobradas pela IA). A parte do que ele sabe sai mais barata a partir da segunda mensagem.</p>
      <TextArea value={data?.text || ''} readOnly rows={18} mono ariaLabel="Instruções completas" />
    </div>
  )
}
