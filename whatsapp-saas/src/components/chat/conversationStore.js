import { useSyncExternalStore } from 'react'

/**
 * Rascunho, anexo, resposta e mensagens a caminho, por conversa.
 * Mora fora da tela: trocar de conversa ou de página não mistura nem perde nada.
 */
const EMPTY = Object.freeze({ draft: '', attachment: null, replyTo: null })
const NONE = Object.freeze([])
let owner = null
let composers = new Map()
let outbox = new Map()
const listeners = new Set()

function emit() {
  listeners.forEach((fn) => fn())
}
const subscribe = (fn) => {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** Trocou de conta: nada de uma aparece na outra. */
export function bindStoreOwner(userId) {
  if (owner === userId) return
  owner = userId
  composers = new Map()
  outbox = new Map()
  emit()
}

export const getComposer = (id) => composers.get(id) || EMPTY
export function patchComposer(id, patch) {
  if (!id) return
  const prev = getComposer(id)
  const next = { ...prev, ...(typeof patch === 'function' ? patch(prev) : patch) }
  if (!next.draft && !next.attachment && !next.replyTo) composers.delete(id)
  else composers.set(id, next)
  emit()
}
export const getOutbox = (id) => outbox.get(id) || NONE
export function addOutbox(id, item) {
  outbox.set(id, [...getOutbox(id), item])
  emit()
}
export function patchOutbox(id, itemId, patch) {
  if (!getOutbox(id).some((m) => m.id === itemId)) return
  outbox.set(id, getOutbox(id).map((m) => (m.id === itemId ? { ...m, ...patch } : m)))
  emit()
}
export function removeOutbox(id, itemId) {
  const next = getOutbox(id).filter((m) => m.id !== itemId)
  if (next.length) outbox.set(id, next)
  else outbox.delete(id)
  emit()
}

export const useComposer = (id) => useSyncExternalStore(subscribe, () => getComposer(id))
export const useOutbox = (id) => useSyncExternalStore(subscribe, () => getOutbox(id))
/** Aviso na linha da lista: "failed", "draft:texto" ou vazio. Texto simples para a linha só redesenhar quando muda. */
function listHint(id) {
  if (getOutbox(id).some((m) => m.status === 'failed')) return 'failed'
  const c = getComposer(id)
  if (c.draft.trim()) return `draft:${c.draft.trim()}`
  return c.attachment ? `draft:${c.attachment.name || 'anexo'}` : ''
}
export const useListHint = (id) => useSyncExternalStore(subscribe, () => listHint(id))
