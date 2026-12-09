import { useCallback, useEffect, useState } from 'react'
import { Bot, X } from 'lucide-react'
import { getSdrConversationState, stopSdrAutoContinue } from '../../services/api'
import { onSocketEvent } from '../../services/socket'

function formatUntil(iso) {
  if (!iso) return ''
  return new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
}

/** Selo "IA ativa" permanente (ou legado com horário) no topo da conversa. */
export default function SdrAutoContinueBanner({ conversationId }) {
  const [until, setUntil] = useState(null)
  const [permanent, setPermanent] = useState(false)
  const [busy, setBusy] = useState(false)
  // Bloqueio real vindo do servidor: off = SDR não responde; fuBlocked = responde, sem follow-up.
  const [block, setBlock] = useState({ off: null, fuBlocked: null })

  const load = useCallback(async () => {
    if (!conversationId) return
    try {
      const { data } = await getSdrConversationState(conversationId)
      setBlock({ off: data?.block?.off || null, fuBlocked: data?.block?.fuBlocked || null })
      const mode = String(data?.effectiveMode || data?.modeOverride || '').toLowerCase()
      const raw = data?.autoContinueUntil
      if (mode === 'auto' && !raw) {
        setPermanent(true)
        setUntil(null)
      } else if (raw && new Date(raw).getTime() > Date.now()) {
        setPermanent(false)
        setUntil(raw)
      } else {
        setPermanent(false)
        setUntil(null)
      }
    } catch {
      setPermanent(false)
      setUntil(null)
    }
  }, [conversationId])

  useEffect(() => {
    load()
  }, [load])

  useEffect(() => {
    if (!conversationId) return undefined
    const off = onSocketEvent('crm:sdr_state', (payload) => {
      if (payload?.conversationId !== conversationId) return
      load()
      const mode = String(payload?.mode || '').toLowerCase()
      const raw = payload?.autoContinueUntil
      if (mode === 'auto' && !raw) {
        setPermanent(true)
        setUntil(null)
      } else if (raw && new Date(raw).getTime() > Date.now()) {
        setPermanent(false)
        setUntil(raw)
      } else {
        setPermanent(false)
        setUntil(null)
      }
    })
    const t = setInterval(load, 30_000)
    return () => {
      if (typeof off === 'function') off()
      clearInterval(t)
    }
  }, [conversationId, load])

  if (!conversationId || (!until && !permanent)) return null
  if (block.off) {
    return (
      <div className="mx-3 mb-1 flex items-center gap-2 rounded-lg border border-stone-600/40 bg-stone-700/20 px-3 py-1.5 text-xs text-stone-300 sm:mx-4">
        <Bot className="h-3.5 w-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate">
          <strong className="font-semibold">IA desligada</strong> nesta conversa ({block.off})
        </span>
      </div>
    )
  }

  async function handleStop() {
    setBusy(true)
    try {
      await stopSdrAutoContinue(conversationId)
      setUntil(null)
      setPermanent(false)
    } catch {
      /* ignore */
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mx-3 mb-1 flex items-center gap-2 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-1.5 text-xs text-sky-100 sm:mx-4">
      <Bot className="h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">
        {permanent ? (
          <>
            <strong className="font-semibold">IA ativa</strong> nesta conversa
            {block.fuBlocked ? <span className="text-amber-200"> · sem follow-up ({block.fuBlocked})</span> : null}
          </>
        ) : (
          <>
            SDR automático até <strong className="font-semibold">{formatUntil(until)}</strong>
          </>
        )}
      </span>
      <button
        type="button"
        disabled={busy}
        onClick={handleStop}
        className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 px-2 py-0.5 text-[11px] hover:bg-sky-500/20 disabled:opacity-50"
      >
        <X className="h-3 w-3" />
        Desligar
      </button>
    </div>
  )
}
