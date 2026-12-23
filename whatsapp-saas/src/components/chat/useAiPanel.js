import { useCallback, useEffect, useRef, useState } from 'react'
import { agentsV2, apiError } from '../../services/agentsV2Api.js'
import { discardSdrDraft, getSdrConversationState, getSdrDrafts, sendSdrDraft, setSdrConversationEnabled, stopSdrAutoContinue } from '../../services/api.js'
import { onSocketEvent, onSocketReconnect } from '../../services/socket.js'
import { useSdrDraftAlerts } from '../../contexts/SdrDraftAlertsContext.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { dayTime, hhmm } from '../../lib/relativeTime.js'
import { hasHumanHoldTag } from './chatHelpers.js'

const DRAFT_POLL_MS = 4_000
const STATE_POLL_MS = 30_000
const EMPTY = { panel: null, panelLoaded: false, sdrDraft: null, sdrState: null }

/** O bloqueio que o servidor devolve, sem as siglas internas. */
export const plainAi = (text) => String(text || '').replace(/follow-?ups?/gi, 'retomada').replace(/\bSDR\b/g, 'IA').replace(/\blead\b/gi, 'cliente').replace(/_/g, ' ')

/**
 * Tudo da IA nesta conversa em um lugar só: agente do construtor, IA do SDR,
 * sugestão pendente e controles. A faixa e a ficha leem daqui.
 */
export function useAiPanel(conversationId, { conversation, onSent, onChangeStage, onPatch, onSwitched }) {
  const toast = useToast()
  const { refresh: refreshBadge } = useSdrDraftAlerts()
  const [state, setState] = useState({ id: null, ...EMPTY })
  const [busy, setBusy] = useState(false)
  const current = useRef(conversationId)

  const merge = useCallback((id, patch) => {
    if (current.current !== id) return
    setState((prev) => ({ ...(prev.id === id ? prev : { id, ...EMPTY }), ...patch }))
  }, [])

  const loadPanel = useCallback(async () => {
    if (!conversationId) return
    let panel = null
    try {
      const { data } = await agentsV2.convPanel(conversationId)
      panel = data?.hasAgent ? data : null
    } catch {
      /* sem resposta: a conversa segue sem a faixa */
    }
    let sdrState = null
    if (!panel) {
      try {
        sdrState = (await getSdrConversationState(conversationId)).data || null
      } catch {
        /* idem */
      }
    }
    merge(conversationId, { panel, sdrState, panelLoaded: true })
  }, [conversationId, merge])

  const loadDraft = useCallback(async () => {
    if (!conversationId) return
    try {
      const { data } = await getSdrDrafts(conversationId)
      merge(conversationId, { sdrDraft: data?.drafts?.[0] || null })
    } catch {
      /* mantém a sugestão que já está na tela */
    }
  }, [conversationId, merge])

  useEffect(() => {
    current.current = conversationId
  }, [conversationId])
  useEffect(() => {
    loadPanel()
    loadDraft()
  }, [loadPanel, loadDraft])

  useEffect(() => {
    if (!conversationId) return undefined
    const mine = (fn) => (p) => p?.conversationId === conversationId && fn()
    const offs = [
      onSocketEvent('crm:agent_v2', mine(loadPanel)),
      onSocketEvent('crm:sdr_state', mine(loadPanel)),
      onSocketEvent('crm:sdr_draft', mine(loadDraft)),
      onSocketReconnect(() => {
        loadPanel()
        loadDraft()
      }),
    ]
    const visible = (fn) => () => document.visibilityState !== 'hidden' && fn()
    const a = setInterval(visible(loadDraft), DRAFT_POLL_MS)
    const b = setInterval(visible(loadPanel), STATE_POLL_MS)
    return () => {
      offs.forEach((off) => typeof off === 'function' && off())
      clearInterval(a)
      clearInterval(b)
    }
  }, [conversationId, loadPanel, loadDraft])

  const own = state.id === conversationId ? state : EMPTY
  const { panel, sdrDraft } = own
  const sdr = panel?.sistema === 'sdr'
  const name = shortName(panel)
  const suggestion = sdrDraft
    ? { kind: 'sdr', id: sdrDraft.id, text: sdrDraft.text || '', blocked: sdrDraft.status === 'blocked' ? plainAi(sdrDraft.blockReason) || 'o envio foi bloqueado' : '' }
    : panel?.draft
      ? {
          kind: 'agent',
          id: panel.draft.id,
          text: panel.draft.text || '',
          extra: [
            (panel.draft.actions?.list || []).length ? 'Ao enviar, também atualiza os dados do contato.' : '',
            panel.draft.actions?.extra?.voz?.previsto ? 'Sai em áudio o que puder ser falado.' : '',
          ]
            .filter(Boolean)
            .join(' '),
        }
      : null

  const run = async (fn, fallback, reload = loadPanel) => {
    setBusy(true)
    try {
      await fn()
      return true
    } catch (err) {
      toast.error(plainAi(err?.response?.data?.blockReason || apiError(err, fallback)))
      return false
    } finally {
      await reload()
      setBusy(false)
    }
  }
  const reloadAll = () => Promise.all([loadPanel(), loadDraft()])
  const settled = () => {
    refreshBadge()
    window.dispatchEvent(new Event('vesto:attention'))
  }

  const status = aiStatus(own, conversation)
  // O servidor espelha o liga/desliga em aiEnabled; a lista acompanha na hora.
  const MIRROR = { devolver: true, ligar: true, desligar: false, ...(sdr ? { assumir: false } : {}) }
  const control = async (action, extra = {}) => {
    const ok = await run(() => agentsV2.convControl(conversationId, { action, ...extra }), 'Não deu para mudar a IA nesta conversa.')
    if (ok && action in MIRROR) onSwitched?.(MIRROR[action])
    return ok
  }
  /** Liga ou desliga a IA nesta conversa: a chave da ficha e o botão da faixa passam por aqui. */
  const setOn = (on) => {
    if (panel) return control(on ? 'devolver' : sdr ? 'assumir' : 'desligar')
    return run(async () => {
      // Primeiro a IA do SDR (tira ou põe ATENDIMENTO HUMANO), depois a conversa.
      await setSdrConversationEnabled(conversationId, on).catch(() => {})
      await onPatch({ aiEnabled: on })
    }, 'Não deu para mudar a IA nesta conversa.')
  }

  return {
    busy,
    ready: Boolean(own.panelLoaded),
    panel,
    sdr,
    name,
    suggestion,
    status,
    control,
    setOn,
    stopSdr: () => run(() => stopSdrAutoContinue(conversationId), 'Não deu para desligar a IA.'),
    async approve(text, { follow = false } = {}) {
      const ok = await run(
        async () => {
          if (suggestion.kind === 'sdr') {
            await sendSdrDraft(suggestion.id, text === suggestion.text ? undefined : text, { acceptAndContinue: follow })
          } else {
            const { data } = await agentsV2.approveDraft(suggestion.id, text)
            if (data?.ok === false) throw Object.assign(new Error(data.error), { response: { data: { message: data.error } } })
            if (follow) await agentsV2.convControl(conversationId, { action: 'modo', mode: 'auto' })
          }
        },
        'Não deu para enviar a sugestão.',
        reloadAll,
      )
      if (ok) {
        settled()
        onSent?.({ follow })
      }
      return ok
    },
    async discard() {
      const ok = await run(() => (suggestion.kind === 'sdr' ? discardSdrDraft(suggestion.id) : agentsV2.discardSuggestion(suggestion.id)), 'Não deu para descartar.', reloadAll)
      if (ok) settled()
      return ok
    },
    // Na IA do SDR, o passo da conversa é a própria etapa do CRM.
    setStage: (key) => run(() => (sdr ? onChangeStage?.(key) : agentsV2.convStage(conversationId, key)), 'Não deu para mudar o passo.'),
    cancelNext: (p) => run(() => agentsV2.cancelFollowUp(conversationId, p.id), 'Não deu para cancelar.'),
    postponeNext: (p) => run(() => agentsV2.postponeFollowUp(conversationId, p.id, new Date(new Date(p.scheduledAt).getTime() + 86_400_000).toISOString()), 'Não deu para adiar.'),
  }
}

/** "Ana - atendimento de atacado" vira "Ana": cabe na faixa e lê melhor na frase. */
const shortName = (panel) => String(panel?.agent?.name || '').split(/\s+[\u2014\u2013-]\s+/)[0].trim() || 'A IA'

/** IA do SDR seguindo sozinha aqui: { until } quando tem hora para parar. */
function sdrFollowing(s) {
  if (!s || s.enabled === false) return null
  if (s.autoContinueUntil) return new Date(s.autoContinueUntil) > new Date() ? { until: s.autoContinueUntil } : null
  return String(s.effectiveMode || s.modeOverride || '').toLowerCase() === 'auto' ? { until: null } : null
}

/** { text, tone, human } de quem está atendendo agora, segundo o painel do agente. */
function aiSituation({ panel, sdr, name }, format) {
  if (!panel) return null
  const st = panel.state || {}
  if (sdr) {
    const s = panel.situacao || {}
    const map = {
      ativo: { text: `${name} está atendendo`, tone: 'go' },
      humano: { text: 'Uma pessoa está atendendo', human: true },
      pausado: { text: `${name} pausou${s.ate ? ` até ${format(s.ate)}` : ''}`, paused: true },
      etapa: { text: `${name} não responde nesta etapa` },
      bloqueado: { text: `${name} não responde este telefone`, blocked: true },
      pausa_geral: { text: `${name} está em pausa em todas as conversas` },
    }
    return map[s.key] || { text: plainAi(s.texto) }
  }
  if (st.enabled === false) return { text: `${name} está desligada aqui`, off: true }
  if (st.humanSince) return { text: 'Uma pessoa está atendendo', human: true }
  if (st.pausedUntil && new Date(st.pausedUntil) > new Date()) return { text: `${name} pausou até ${format(st.pausedUntil)}`, paused: true }
  if (panel.stage?.quemAtua && panel.stage.quemAtua !== 'agente') return { text: 'Neste passo quem atende é uma pessoa' }
  const mode = st.modeOverride || panel.agent?.status
  return mode === 'auto' ? { text: `${name} está atendendo`, tone: 'go' } : { text: `${name} sugere, você aprova`, tone: 'go' }
}

/**
 * Estado único da IA nesta conversa. Faixa, menu e ficha leem só daqui.
 * Mesma prioridade do servidor: painel (SDR ou agente), depois a IA do SDR, depois o interruptor da conversa.
 * { on, text, tone?, human?, off?, paused?, blocked?, until?, visible }
 */
export function aiStatus({ panel, sdrState, panelLoaded }, conversation) {
  const held = hasHumanHoldTag(conversation)
  const human = { on: false, human: true, text: 'Uma pessoa está atendendo' }
  if (panel) {
    const s = aiSituation({ panel, sdr: panel.sistema === 'sdr', name: shortName(panel) }, dayTime)
    if (held && s.tone === 'go') return { ...human, visible: true }
    return { ...s, on: !(s.human || s.off || s.paused || s.blocked), visible: true }
  }
  if (!panelLoaded) return { on: Boolean(conversation?.aiEnabled) && !held, text: 'Conferindo', visible: false }
  if (held) return { ...human, visible: false }
  if (sdrState && sdrState.enabled !== false) {
    const why = sdrState.block?.off
    if (why) return { on: false, off: true, text: `IA desligada nesta conversa: ${plainAi(why)}`, visible: true }
    const following = sdrFollowing(sdrState)
    const limit = sdrState.block?.fuBlocked ? `, sem retomadas: ${plainAi(sdrState.block.fuBlocked)}` : ''
    if (following?.until) return { on: true, tone: 'go', until: following.until, text: `A IA responde sozinha até ${hhmm(following.until)}${limit}`, visible: true }
    return { on: true, tone: 'go', text: `${following ? 'A IA está atendendo' : 'A IA sugere, você aprova'}${limit}`, visible: true }
  }
  if (conversation?.aiEnabled) return { on: true, tone: 'go', text: 'IA ligada nesta conversa', visible: true }
  return { on: false, off: true, text: 'Desligada nesta conversa', visible: false }
}
