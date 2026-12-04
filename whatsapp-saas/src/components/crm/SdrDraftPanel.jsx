import { useCallback, useEffect, useState } from 'react'
import { Bot, Check, Pencil, Play, Trash2, X } from 'lucide-react'
import { discardSdrDraft, getSdrDrafts, sendSdrDraft } from '../../services/api'
import { onSocketEvent, onSocketReconnect } from '../../services/socket'
import { useSdrDraftAlerts } from '../../contexts/SdrDraftAlertsContext.jsx'

/**
 * Painel de rascunho do SDR Vesto: Aceitar / Aceitar e continuar / Editar / Descartar.
 * Poll + socket para não ficar “congelado” se o realtime falhar.
 */
export default function SdrDraftPanel({ conversationId, onSent }) {
  const [drafts, setDrafts] = useState([])
  const [editingId, setEditingId] = useState(null)
  const [editText, setEditText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { refresh: refreshBadge } = useSdrDraftAlerts()

  const load = useCallback(async () => {
    if (!conversationId) return
    try {
      const { data } = await getSdrDrafts(conversationId)
      setDrafts(Array.isArray(data?.drafts) ? data.drafts : [])
    } catch {
      setDrafts([])
    }
  }, [conversationId])

  useEffect(() => {
    load()
  }, [load])

  // Poll curto: garante card aparecer/sumir mesmo sem socket.
  useEffect(() => {
    if (!conversationId) return undefined
    const t = setInterval(load, 4_000)
    return () => clearInterval(t)
  }, [conversationId, load])

  useEffect(() => {
    if (!conversationId) return undefined
    const off = onSocketEvent('crm:sdr_draft', (payload) => {
      if (payload?.conversationId !== conversationId) return
      load()
    })
    const offReconnect = onSocketReconnect(() => load())
    return () => {
      if (typeof off === 'function') off()
      if (typeof offReconnect === 'function') offReconnect()
    }
  }, [conversationId, load])

  if (!conversationId || !drafts.length) return null

  const draft = drafts[0]
  const blockReason = draft.blockReason || (draft.status === 'blocked' ? error : '')

  async function handleSend({ acceptAndContinue = false } = {}) {
    setBusy(true)
    setError('')
    try {
      const text = editingId === draft.id ? editText : undefined
      await sendSdrDraft(draft.id, text, { acceptAndContinue })
      setEditingId(null)
      await load()
      refreshBadge()
      if (typeof onSent === 'function') {
        await onSent({ acceptAndContinue })
      }
    } catch (err) {
      const msg =
        err?.response?.data?.blockReason ||
        err?.response?.data?.message ||
        err?.message ||
        'Falha ao enviar'
      setError(msg)
      await load()
    } finally {
      setBusy(false)
    }
  }

  async function handleDiscard() {
    setBusy(true)
    setError('')
    try {
      await discardSdrDraft(draft.id)
      setEditingId(null)
      await load()
      refreshBadge()
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Falha ao descartar')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      id={`sdr-draft-${draft.id}`}
      className="mx-3 mb-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 sm:mx-4"
    >
      <div className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-amber-200">
        <Bot className="h-3.5 w-3.5" />
        Rascunho SDR
        {draft.status === 'blocked' && (
          <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-bold normal-case text-rose-200">
            Bloqueado
          </span>
        )}
        {draft.costUsd != null && (
          <span className="ml-auto font-normal normal-case text-amber-200/70">
            ~${Number(draft.costUsd).toFixed(4)} · {draft.model || 'claude'}
          </span>
        )}
      </div>

      {editingId === draft.id ? (
        <textarea
          value={editText}
          onChange={(e) => setEditText(e.target.value)}
          rows={5}
          className="mb-2 w-full rounded-lg border border-brand-700 bg-brand-950/60 px-3 py-2 text-sm text-stone-100 outline-none focus:border-amber-500/50"
        />
      ) : (
        <p className="mb-2 whitespace-pre-wrap text-sm text-stone-100">{draft.text}</p>
      )}

      {(error || blockReason) && (
        <p className="mb-2 text-xs text-rose-300">{error || blockReason}</p>
      )}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => handleSend({ acceptAndContinue: false })}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
        >
          <Check className="h-3.5 w-3.5" />
          Aceitar
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => handleSend({ acceptAndContinue: true })}
          className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
          title="Envia e deixa o SDR responder sozinho enquanto o lead estiver ativo"
        >
          <Play className="h-3.5 w-3.5" />
          Aceitar e continuar
        </button>
        {editingId === draft.id ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => setEditingId(null)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-brand-600 px-3 py-1.5 text-xs text-stone-200 hover:bg-white/5"
          >
            <X className="h-3.5 w-3.5" />
            Cancelar edição
          </button>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setEditingId(draft.id)
              setEditText(draft.text || '')
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-brand-600 px-3 py-1.5 text-xs text-stone-200 hover:bg-white/5"
          >
            <Pencil className="h-3.5 w-3.5" />
            Editar
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={handleDiscard}
          className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 px-3 py-1.5 text-xs text-rose-200 hover:bg-rose-500/10"
        >
          <Trash2 className="h-3.5 w-3.5" />
          Descartar
        </button>
      </div>
    </div>
  )
}
