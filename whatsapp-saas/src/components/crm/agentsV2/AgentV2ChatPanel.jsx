// Seção 18: o agente dentro do Chat — estágio, próximos follow-ups, sugestão pendente, controles e log de ações.
import { useCallback, useEffect, useRef, useState } from 'react'
import { Bot, ChevronDown, ChevronUp, Pause, UserCheck, Undo2, X, Clock, Check } from 'lucide-react'
import { useToast } from '../../../contexts/ToastContext.jsx'
import { onSocketEvent } from '../../../services/socket.js'
import { agentsV2, apiError } from '../../../services/agentsV2Api.js'
import SdrAutoContinueBanner from '../SdrAutoContinueBanner.jsx'

const EVENT_LABEL = {
  resposta: 'respondeu',
  abertura: 'abertura fixa',
  follow_up: 'follow-up',
  marco: 'follow-up combinado',
  escalou: 'passou para humano',
  erro: 'erro',
  ignorado: 'ignorou',
  pausa_humana: 'pausou (humano respondeu)',
  rascunho_aprovado: 'sugestão aprovada',
  controle_chat: 'controle',
  estagio_sincronizado: 'estágio sincronizado',
  anti_loop: 'trava anti-loop',
  sem_chave: 'sem chave',
  ab_conversao: 'conversão A/B',
  audio_enviado: 'enviou áudio',
  audio_em_texto: 'texto no lugar do áudio',
}

function fmt(d) {
  return new Date(d).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
}

/** Barra do agente no Chat. Serve aos agentes do construtor e ao SDR Vesto v2 (data.sistema === 'sdr'). */
export function AgentV2ChatPanel({ conversationId, refreshKey, onSent, onChangeStage }) {
  const toast = useToast()
  const [data, setData] = useState(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [draftText, setDraftText] = useState(null)
  const [loadedAt, setLoadedAt] = useState(0)
  // Conversa cujo painel já respondeu sem agente (ou falhou): aí vale o selo antigo do SDR.
  const [semBarra, setSemBarra] = useState(null)
  const atual = useRef(conversationId)

  const load = useCallback(async () => {
    if (!conversationId) return
    try {
      const { data: d } = await agentsV2.convPanel(conversationId)
      if (atual.current !== conversationId) return // trocou de conversa enquanto carregava
      setData(d)
      setSemBarra(d?.hasAgent ? null : conversationId)
      setLoadedAt(Date.now())
      setDraftText(d?.draft ? d.draft.text : null)
    } catch {
      if (atual.current !== conversationId) return
      setData(null)
      setSemBarra(conversationId)
    }
  }, [conversationId])

  useEffect(() => {
    atual.current = conversationId
    setData(null)
    load()
  }, [conversationId, load, refreshKey])

  useEffect(() => {
    const off = onSocketEvent('crm:agent_v2', (p) => {
      if (p?.conversationId === conversationId) load()
    })
    return off
  }, [conversationId, load])

  const sdr = data?.sistema === 'sdr'
  useEffect(() => {
    if (!sdr) return undefined
    const off = onSocketEvent('crm:sdr_state', (p) => {
      if (p?.conversationId === conversationId) load()
    })
    const t = setInterval(load, 30_000)
    return () => {
      off()
      clearInterval(t)
    }
  }, [sdr, conversationId, load])

  if (!data?.hasAgent) return semBarra === conversationId ? <SdrAutoContinueBanner conversationId={conversationId} /> : null

  const st = data.state
  const now = loadedAt
  const paused = st.pausedUntil && new Date(st.pausedUntil).getTime() > now
  const human = sdr ? data.situacao.key === 'humano' : Boolean(st.humanSince)
  const situation = sdr ? `${data.situacao.texto}${data.situacao.ate ? ` até ${fmt(data.situacao.ate)}` : ''}` : st.enabled === false ? 'IA desligada no contato' : human ? `humano atendendo${st.humanReason ? ` (${st.humanReason.replace(/_/g, ' ')})` : ''}` : paused ? `pausado até ${fmt(st.pausedUntil)}` : data.stage?.quemAtua !== 'agente' ? 'estágio de humano' : 'agente atendendo'
  const mode = st.modeOverride || data.agent?.status

  const control = async (action, extra = {}) => {
    setBusy(true)
    try {
      await agentsV2.convControl(conversationId, { action, ...extra })
      await load()
    } catch (err) {
      toast.error(apiError(err))
    } finally {
      setBusy(false)
    }
  }

  const changeStage = async (estagio) => {
    setBusy(true)
    try {
      // No SDR o estágio é a etapa do CRM: mesma troca feita pelos dados do contato.
      if (sdr) await onChangeStage?.(estagio)
      else await agentsV2.convStage(conversationId, estagio)
      await load()
    } catch (err) {
      toast.error(apiError(err))
    } finally {
      setBusy(false)
    }
  }

  const approve = async () => {
    setBusy(true)
    try {
      const out = await agentsV2.approveDraft(data.draft.id, draftText)
      if (out.data?.ok === false) toast.error(out.data.error || 'Falha ao enviar.')
      await load()
      onSent?.()
    } catch (err) {
      toast.error(apiError(err, 'Falha ao enviar a sugestão.'))
    } finally {
      setBusy(false)
    }
  }

  const discard = async () => {
    setBusy(true)
    try {
      await agentsV2.discardSuggestion(data.draft.id)
      await load()
    } catch (err) {
      toast.error(apiError(err))
    } finally {
      setBusy(false)
    }
  }

  const fuAction = async (p, kind) => {
    setBusy(true)
    try {
      if (kind === 'cancel') await agentsV2.cancelFollowUp(conversationId, p.id)
      else await agentsV2.postponeFollowUp(conversationId, p.id, new Date(new Date(p.scheduledAt).getTime() + 86400000).toISOString())
      await load()
    } catch (err) {
      toast.error(apiError(err))
    } finally {
      setBusy(false)
    }
  }

  const btn = 'inline-flex items-center gap-1 rounded-lg border border-brand-700 px-2 py-1 text-[11px] text-stone-300 hover:border-accent-500/50 hover:text-accent-200 disabled:opacity-50'

  return (
    <div className="shrink-0 border-t border-brand-800 bg-brand-900/60 px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <Bot className="h-4 w-4 text-accent-400" />
        <span className="font-medium text-stone-200">{data.agent?.name || 'Agente'}</span>
        <span className="text-stone-500">· {mode === 'auto' ? 'automático' : mode === 'rascunho' ? 'sugere' : 'desligado'}</span>
        <select value={st.stageKey || ''} disabled={busy} onChange={(e) => changeStage(e.target.value)} className="rounded-md border border-brand-700 bg-brand-950 px-1.5 py-0.5 text-[11px] text-stone-200">
          {sdr && !data.stages.some((s) => s.key === st.stageKey) && <option value={st.stageKey || ''} disabled>{data.stage?.nome || 'Sem etapa'}</option>}
          {data.stages.map((s) => (
            <option key={s.key} value={s.key}>
              {s.nome}
            </option>
          ))}
        </select>
        <span className={(sdr ? data.situacao.key !== 'ativo' : human || paused || st.enabled === false) ? 'text-amber-300' : 'text-emerald-300'}>{situation}</span>
        {data.pending.length > 0 && (
          <span className="text-stone-400">
            · próximo: {data.pending[0].kind === 'agent' ? 'resposta' : data.pending[0].actionPayload?.marco ? 'combinado' : 'follow-up'} {fmt(data.pending[0].scheduledAt)}
          </span>
        )}
        <button type="button" onClick={() => setOpen((v) => !v)} className="ml-auto text-stone-400 hover:text-stone-200">
          {open ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
        </button>
      </div>

      {data.draft && (
        <div className="mt-2 space-y-1.5 rounded-xl border border-amber-500/30 bg-amber-500/5 p-2">
          <p className="text-[11px] text-amber-200">Sugestão do agente (não enviada){(data.draft.actions?.list || []).length ? ` · ${(data.draft.actions.list || []).length} ação(ões) junto` : ''}{data.draft.actions?.extra?.voz?.previsto ? ' · ao enviar, sai em áudio o que puder ser falado' : ''}</p>
          <textarea value={draftText ?? ''} onChange={(e) => setDraftText(e.target.value)} rows={3} className="w-full rounded-lg border border-brand-700 bg-brand-950 px-2 py-1 text-sm text-stone-100" />
          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={approve} className={`${btn} border-emerald-500/40 text-emerald-200`}>
              <Check className="h-3.5 w-3.5" /> Enviar
            </button>
            <button type="button" disabled={busy} onClick={discard} className={btn}>
              <X className="h-3.5 w-3.5" /> Descartar
            </button>
          </div>
        </div>
      )}

      {open && (
        <div className="mt-2 space-y-2">
          <div className="flex flex-wrap gap-1.5">
            <button type="button" disabled={busy} className={btn} onClick={() => control('pausar', { hours: 24 })}>
              <Pause className="h-3.5 w-3.5" /> Pausar 24 h
            </button>
            <button type="button" disabled={busy || human} className={btn} title={sdr ? 'Desliga o SDR nesta conversa e aplica a tag ATENDIMENTO HUMANO.' : undefined} onClick={() => control('assumir')}>
              <UserCheck className="h-3.5 w-3.5" /> Assumir
            </button>
            <button type="button" disabled={busy} className={btn} title={sdr ? 'O SDR volta a atender. Se a última mensagem for do lead, ele responde agora.' : undefined} onClick={() => control('devolver')}>
              <Undo2 className="h-3.5 w-3.5" /> {sdr ? 'Devolver ao SDR' : 'Devolver ao agente'}
            </button>
            {/* No SDR, assumir e desligar são a mesma coisa: um botão só. */}
            {!sdr && (
              <button type="button" disabled={busy || st.enabled === false} className={btn} onClick={() => control('desligar')}>
                <X className="h-3.5 w-3.5" /> Desligar nesta conversa
              </button>
            )}
            <select
              value={st.modeOverride || ''}
              disabled={busy || (sdr && human)}
              onChange={(e) => control('modo', { mode: e.target.value || null })}
              className="rounded-lg border border-brand-700 bg-brand-950 px-1.5 py-1 text-[11px] text-stone-200"
            >
              <option value="">{sdr ? 'Modo do SDR' : 'Modo do agente'}</option>
              <option value="rascunho">Só sugerir aqui</option>
              <option value="auto">Automático aqui</option>
            </select>
          </div>
          {data.pending.length > 0 && (
            <div>
              <p className="mb-1 text-stone-400">Agendado</p>
              <div className={sdr ? 'max-h-32 overflow-y-auto' : undefined}>
              {data.pending.map((p) => (
                <div key={p.id} className="flex items-center gap-2 py-0.5 text-stone-300">
                  <Clock className="h-3 w-3 text-stone-500" />
                  <span>{fmt(p.scheduledAt)}</span>
                  <span className="text-stone-500">
                    {p.kind === 'agent' ? 'resposta' : p.actionPayload?.marco ? `combinado: ${p.actionPayload.motivo || ''}` : `toque ${Number(p.actionPayload?.touchIndex || 0) + 1}: ${p.actionPayload?.angulo || ''}`}
                  </span>
                  {p.kind === 'agent_fu' && (
                    <span className="ml-auto flex gap-1">
                      <button type="button" disabled={busy} className={btn} title={sdr ? 'Adia este e os próximos toques em 1 dia.' : undefined} onClick={() => fuAction(p, 'postpone')}>
                        +1 dia
                      </button>
                      <button type="button" disabled={busy} className={btn} onClick={() => fuAction(p, 'cancel')}>
                        cancelar
                      </button>
                    </span>
                  )}
                </div>
              ))}
              </div>
            </div>
          )}
          {Object.keys(st.ficha || {}).length > 0 && (
            <div>
              <p className="mb-1 text-stone-400">Ficha</p>
              <p className="text-stone-300">
                {Object.entries(st.ficha)
                  .map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`)
                  .join(' · ')}
              </p>
            </div>
          )}
          {st.notas?.length > 0 && (
            <div>
              <p className="mb-1 text-stone-400">Anotações do SDR</p>
              {st.notas.map((n, i) => (
                <p key={i} className="truncate text-stone-300" title={n}>
                  {n}
                </p>
              ))}
            </div>
          )}
          <div>
            <p className="mb-1 text-stone-400">{sdr ? 'O que o SDR fez' : 'O que o agente fez'}</p>
            <div className="max-h-40 space-y-0.5 overflow-y-auto">
              {data.events.length === 0 && <p className="text-stone-500">Nada ainda.</p>}
              {data.events.map((e) => (
                <div key={e.id} className="flex gap-2 text-stone-400">
                  <span className="w-20 shrink-0 text-stone-500">{fmt(e.createdAt)}</span>
                  <span className={e.type === 'erro' ? 'text-red-400' : 'text-stone-300'}>{e.rotulo || EVENT_LABEL[e.type] || e.type}</span>
                  <span className="min-w-0 truncate">
                    {(e.payload?.acoes || []).map((a) => `${a.tool}${a.input?.tag ? ` ${a.input.tag}` : a.input?.estagio ? ` → ${a.input.estagio}` : ''}${a.ok === false ? ' ✗' : ''}`).join(', ') || e.payload?.motivo || e.payload?.erro || ''}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
