import { useCallback, useEffect, useState } from 'react'
import { Bot, Check, Pencil, Trash2, X } from 'lucide-react'
import { discardSdrDraft, getSdrDrafts, sendSdrDraft } from '../../services/api'
import { onSocketEvent } from '../../services/socket'

/**
 * Painel de rascunho do SDR Vesto: [Enviar] [Editar] [Descartar].
 * Nada sai no WhatsApp sem clique em Enviar.
 */
export default function SdrDraftPanel({ conversationId }) {
  const [drafts, setDrafts] = useState([])
  const [editingId, setEditingId] = useState(null)
  const [editText, setEditText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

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

  useEffect(() => {
    if (!conversationId) return undefined
    const off = onSocketEvent('crm:sdr_draft', (payload) => {
      if (payload?.conversationId !== conversationId) return
      load()
    })
    return () => {
      if (typeof off === 'function') off()
    }
  }, [conversationId, load])

  if (!conversationId || !drafts.length) return null

  const draft = drafts[0]

  async function handleSend() {
    setBusy(true)
    setError('')
    try {
      const text = editingId === draft.id ? editText : undefined
      await sendSdrDraft(draft.id, text)
      setEditingId(null)
      await load()
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Falha ao enviar')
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
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Falha ao descartar')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mx-3 mb-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 sm:mx-4">
      <div className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-amber-200">
        <Bot className="h-3.5 w-3.5" />
        Rascunho SDR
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

      {error && <p className="mb-2 text-xs text-rose-300">{error}</p>}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={handleSend}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
        >
          <Check className="h-3.5 w-3.5" />
          Enviar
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
