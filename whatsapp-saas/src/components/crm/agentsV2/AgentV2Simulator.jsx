// Seção 13: simulador do RASCUNHO (nada é enviado nem gravado no CRM) + replay de conversa real.
import { useState } from 'react'
import { Send, Clock, RotateCcw, History } from 'lucide-react'
import { Button } from '../../common/Button.jsx'
import { Spinner } from '../../common/Spinner.jsx'
import { useToast } from '../../../contexts/ToastContext.jsx'
import { agentsV2, apiError } from '../../../services/agentsV2Api.js'
import { Field, TextInput, NumberInput, SelectInput, Switch, SectionCard, Callout, usd } from './ui.jsx'

function Effects({ r }) {
  const e = r.efeitos || {}
  const items = []
  if (e.estagio) items.push(`Estágio: ${e.estagio.nome}${e.estagio.quemAtua !== 'agente' ? ` (${e.estagio.quemAtua})` : ''}`)
  if (e.tagsAdicionadas?.length) items.push(`Tags +: ${e.tagsAdicionadas.join(', ')}`)
  if (e.tagsRemovidas?.length) items.push(`Tags −: ${e.tagsRemovidas.join(', ')}`)
  if (e.passouParaHumano) {
    const p = e.passouParaHumano
    items.push(`Passou para humano: ${p.motivo || p.gatilho}`)
    if (p.coleta) items.push(p.coleta.valor ? `${p.coleta.dado}: ${p.coleta.valor}` : `Esperaria só: ${p.coleta.dado}`)
    if (p.lembretes) items.push(`Lembretes: ${p.lembretes.join(' e ')}`)
    if (p.aviso) items.push(`Aviso ao responsável (não enviado no teste):\n${p.aviso}`)
  }
  if (e.ficha && Object.keys(e.ficha).length) items.push(`Ficha: ${Object.entries(e.ficha).map(([k, v]) => `${k}=${v}`).join(' · ')}`)
  if (e.marcos?.length) items.push(`Combinado: ${e.marcos.map((m) => `${m.data} (${m.motivo})`).join(', ')}`)
  if (e.alertas?.length) items.push(`Alertas (não enviados no teste): ${e.alertas.length}`)
  if (e.atalho) items.push('Enviaria um atalho')
  return items.length ? (
    <ul className="mt-1 space-y-0.5 text-[11px] text-stone-400">
      {items.map((x) => (
        <li key={x} className="whitespace-pre-wrap">• {x}</li>
      ))}
    </ul>
  ) : null
}

function Actions({ list }) {
  if (!list?.length) return null
  return (
    <details className="mt-1 text-[11px] text-stone-500">
      <summary className="cursor-pointer">{list.length} ação(ões)</summary>
      <ul className="mt-1 space-y-0.5">
        {list.map((a, i) => (
          <li key={i} className={a.resultado?.ok === false ? 'text-red-400' : ''}>
            {a.ferramenta} {JSON.stringify(a.entrada)} → {a.resultado?.ok === false ? a.resultado.error : 'ok'}
          </li>
        ))}
      </ul>
    </details>
  )
}

export function AgentV2Simulator({ agent, config }) {
  const toast = useToast()
  const [msgs, setMsgs] = useState([])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [last, setLast] = useState(null)
  const [usePublished, setUsePublished] = useState(false)
  const [stage, setStage] = useState(null)
  const [hours, setHours] = useState(4)
  const [total, setTotal] = useState(0)
  const [replayId, setReplayId] = useState('')
  const [replayTurns, setReplayTurns] = useState(3)
  const [replay, setReplay] = useState(null)
  const [convs, setConvs] = useState(null)

  const run = async (mensagens, extra = {}) => {
    setBusy(true)
    try {
      const { data } = await agentsV2.simulate(agent.id, { mensagens, usarPublicada: usePublished, estado: stage ? { stageKey: stage } : undefined, ...extra })
      setLast(data)
      setTotal((t) => t + (data.custoUsd || 0))
      if (data.nadaAEnviar) {
        toast.info(data.motivo)
        return
      }
      const balloons = data.baloes || []
      setMsgs([...mensagens, ...balloons.map((b) => ({ de: 'agente', texto: b, meta: data }))])
      if (data.efeitos?.estagio?.key) setStage(data.efeitos.estagio.key)
    } catch (err) {
      toast.error(apiError(err, 'Falha ao simular.'))
    } finally {
      setBusy(false)
    }
  }

  const sendLead = () => {
    const t = text.trim()
    if (!t) return
    const next = [...msgs, { de: 'lead', texto: t }]
    setMsgs(next)
    setText('')
    run(next.map(({ de, texto }) => ({ de, texto })))
  }

  const loadConvs = async () => {
    try {
      const { data } = await agentsV2.conversations(agent.id)
      setConvs(data.items || [])
    } catch (err) {
      toast.error(apiError(err))
    }
  }

  const doReplay = async () => {
    if (!replayId.trim()) return
    setBusy(true)
    setReplay(null)
    try {
      const { data } = await agentsV2.replay(agent.id, { conversationId: replayId.trim(), turnos: replayTurns, usarPublicada: usePublished })
      setReplay(data)
      setTotal((t) => t + (data.custoUsd || 0))
    } catch (err) {
      toast.error(apiError(err, 'Falha no replay.'))
    } finally {
      setBusy(false)
    }
  }

  const stages = config?.funil?.estagios || []
  return (
    <div className="space-y-4">
      <Callout>
        Testa o {usePublished ? 'que está publicado' : 'RASCUNHO'}. Nada é enviado ao WhatsApp e nada muda no CRM; o custo usa a chave da empresa e aparece na Atividade. Gasto nesta sessão: {usd(total)}.
      </Callout>
      <div className="flex flex-wrap items-end gap-3">
        <Switch checked={usePublished} onChange={setUsePublished} label="Testar a versão publicada" />
        <Field label="Começar no estágio">
          <SelectInput value={stage} onChange={setStage} options={stages.map((s) => ({ value: s.key, label: s.nome }))} placeholder="Inicial" />
        </Field>
        <Button variant="ghost" size="sm" onClick={() => { setMsgs([]); setLast(null); setStage(null) }}>
          <RotateCcw className="h-4 w-4" /> Recomeçar
        </Button>
      </div>

      <SectionCard title="Conversa de teste">
        <div className="max-h-[26rem] min-h-[10rem] space-y-2 overflow-y-auto rounded-xl border border-brand-800 bg-brand-950/50 p-3">
          {msgs.length === 0 && <p className="text-center text-xs text-stone-500">Escreva como se fosse o lead.</p>}
          {msgs.map((m, i) => (
            <div key={i} className={`flex ${m.de === 'lead' ? 'justify-start' : 'justify-end'}`}>
              <div className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm ${m.de === 'lead' ? 'bg-brand-800 text-stone-100' : 'bg-emerald-700/40 text-emerald-50'}`}>
                <p className="whitespace-pre-wrap">{m.texto}</p>
                {m.meta && i === msgs.length - 1 && (
                  <>
                    <Effects r={m.meta} />
                    <Actions list={m.meta.acoes} />
                    <p className="mt-1 text-[10px] text-stone-400">
                      {m.meta.modo === 'abertura' ? `Abertura fixa ${m.meta.variante}` : m.meta.modelo} · {usd(m.meta.custoUsd)}
                      {m.meta.usouReserva ? ' · mensagem reserva' : ''}
                      {m.meta.usouModeloReserva ? ' · modelo reserva' : ''}
                      {m.meta.modo === 'fu' ? ` · follow-up às ${m.meta.quandoTexto}` : ''}
                    </p>
                  </>
                )}
              </div>
            </div>
          ))}
          {busy && (
            <div className="flex justify-end">
              <Spinner />
            </div>
          )}
        </div>
        <div className="flex gap-2">
          <TextInput value={text} onChange={setText} placeholder="Mensagem do lead…" />
          <Button onClick={sendLead} disabled={busy || !text.trim()}>
            <Send className="h-4 w-4" />
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-stone-400">Lead sumiu por</span>
          <NumberInput value={hours} onChange={(v) => setHours(v || 1)} min={1} max={2000} suffix="horas" />
          <Button variant="outline" size="sm" disabled={busy || msgs.length === 0} onClick={() => run(msgs.map(({ de, texto }) => ({ de, texto })), { avancarHoras: hours })}>
            <Clock className="h-4 w-4" /> Avançar o tempo
          </Button>
        </div>
        {last?.avisos?.length > 0 && <Callout tone="warn">{last.avisos.join(' ')}</Callout>}
        {last?.erro && <Callout tone="error">Erro do modelo: {last.erro}</Callout>}
        {last?.previsao?.length > 0 && (
          <div className="text-xs text-stone-400">
            <p className="font-medium text-stone-300">Se o lead não responder:</p>
            <ul className="mt-1 space-y-0.5">
              {last.previsao.map((p, i) =>
                p.depoisDoUltimo ? (
                  <li key={i}>→ depois do último: {p.estagio ? `vai para ${p.estagio}` : 'fica'}{p.tags?.length ? ` + tags ${p.tags.join(', ')}` : ''}</li>
                ) : (
                  <li key={i}>
                    {p.toque}º toque: {p.quandoTexto}
                    {p.foraJanelaAjustado ? ' (ajustado para a janela)' : ''} — {p.angulo}
                  </li>
                ),
              )}
            </ul>
          </div>
        )}
      </SectionCard>

      <SectionCard title="Replay de conversa real" description="Roda o rascunho em uma conversa que já aconteceu e compara com o que foi respondido de verdade (até 5 vezes do lead).">
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-[14rem] flex-1">
            <Field label="ID da conversa" hint="Copie da URL do Chat (…/chat?c=ID) ou escolha da lista.">
              <TextInput value={replayId} onChange={setReplayId} placeholder="ID da conversa" />
            </Field>
          </div>
          <Field label="Vezes do lead">
            <NumberInput value={replayTurns} onChange={(v) => setReplayTurns(Math.max(1, Math.min(5, v || 1)))} min={1} max={5} />
          </Field>
          <Button onClick={doReplay} disabled={busy || !replayId.trim()}>
            <History className="h-4 w-4" /> Rodar replay
          </Button>
          <Button variant="ghost" size="sm" onClick={loadConvs}>
            Conversas do agente
          </Button>
        </div>
        {convs && (
          <div className="max-h-40 overflow-y-auto rounded-lg border border-brand-800">
            {convs.length === 0 && <p className="p-2 text-xs text-stone-500">Nenhuma conversa atendida ainda.</p>}
            {convs.map((c) => (
              <button key={c.conversationId} type="button" onClick={() => setReplayId(c.conversationId)} className="block w-full truncate px-3 py-1.5 text-left text-xs text-stone-300 hover:bg-white/5">
                {c.nome || c.telefone} · {c.estagio}
              </button>
            ))}
          </div>
        )}
        {replay && (
          <div className="space-y-3">
            <p className="text-xs text-stone-400">
              {replay.lead?.nome || 'Lead'} · {replay.turnos.length} vez(es) · {usd(replay.custoUsd)}
            </p>
            {replay.turnos.map((t, i) => (
              <div key={i} className="space-y-2 rounded-xl border border-brand-700 p-3">
                <p className="text-xs text-stone-500">{new Date(t.em).toLocaleString('pt-BR')}</p>
                <div className="rounded-lg bg-brand-800 px-3 py-2 text-sm text-stone-100">{t.leadDisse.join(' / ')}</div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <div>
                    <p className="mb-1 text-[11px] font-medium text-emerald-300">Agente (rascunho) responderia</p>
                    {t.agenteResponderia.map((b, j) => (
                      <div key={j} className="mb-1 rounded-lg bg-emerald-700/30 px-3 py-1.5 text-sm text-emerald-50">
                        {b}
                      </div>
                    ))}
                    <Effects r={t} />
                    <Actions list={t.acoes} />
                    {t.erro && <p className="text-[11px] text-red-400">{t.erro}</p>}
                  </div>
                  <div>
                    <p className="mb-1 text-[11px] font-medium text-stone-400">O que foi respondido</p>
                    {t.respostaReal.length === 0 && <p className="text-xs text-stone-500">Ninguém respondeu.</p>}
                    {t.respostaReal.map((b, j) => (
                      <div key={j} className="mb-1 rounded-lg bg-brand-800/70 px-3 py-1.5 text-sm text-stone-200">
                        {b.texto}
                        {b.origem && <span className="ml-1 text-[10px] text-stone-500">({b.origem})</span>}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </SectionCard>
    </div>
  )
}
