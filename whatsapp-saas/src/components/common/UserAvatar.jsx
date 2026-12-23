import { useCallback, useEffect, useRef, useState } from 'react'
import { User } from 'lucide-react'
import { requestContactAvatarEnqueue } from '../../lib/crmAvatarEnqueue.js'

function initialsFromName(name) {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  // Iniciais só de letras: "Mariana · Bella Moda" vira MB, não "M·".
  const words = parts.map((w) => w.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean)
  if (!words.length) return '?'
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase()
  const main = words.filter((w) => w.length > 2)
  const [a, b] = main.length >= 2 ? main : words
  return `${a[0]}${b[0]}`.toUpperCase()
}

const looksLikePhone = (name) => !name || /^\+?[\d\s()-]+$/.test(String(name).trim())

const sizeClasses = {
  xs: 'h-6 w-6 text-xs tracking-tighter rounded-full',
  sm: 'h-8 w-8 text-xs rounded-full',
  list: 'h-10 w-10 text-sm rounded-full max-lg:h-11 max-lg:w-11',
  md: 'h-16 w-16 text-lg rounded-full',
  lg: 'h-24 w-24 text-2xl rounded-full',
  xl: 'h-28 w-28 text-3xl rounded-full',
}

export function UserAvatar({
  name,
  src,
  size = 'md',
  className = '',
  contactId,
  onRefreshAvatar,
  autoFetch = true,
}) {
  const box = sizeClasses[size] || sizeClasses.md
  const rootRef = useRef(null)
  const [imgFailed, setImgFailed] = useState(false)
  const [srcOverride, setSrcOverride] = useState(null)
  const [refreshing, setRefreshing] = useState(false)

  const effectiveSrc = srcOverride || src

  useEffect(() => {
    setImgFailed(false)
    setSrcOverride(null)
    setRefreshing(false)
  }, [src, contactId])

  const tryRefresh = useCallback(async () => {
    if (!contactId || !onRefreshAvatar || refreshing) return false
    setRefreshing(true)
    try {
      const fresh = await onRefreshAvatar(contactId)
      if (fresh) {
        setSrcOverride(fresh)
        setImgFailed(false)
        return true
      }
    } catch {
      /* fallback para iniciais */
    } finally {
      setRefreshing(false)
    }
    return false
  }, [contactId, onRefreshAvatar, refreshing])

  const handleError = useCallback(async () => {
    const ok = await tryRefresh()
    if (!ok) setImgFailed(true)
  }, [tryRefresh])

  useEffect(() => {
    if (!autoFetch || !contactId || effectiveSrc || !onRefreshAvatar) return undefined

    const node = rootRef.current
    if (!node || typeof IntersectionObserver === 'undefined') {
      requestContactAvatarEnqueue(contactId)
      return undefined
    }

    let visible = false
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0]
        if (!entry?.isIntersecting || visible) return
        visible = true
        requestContactAvatarEnqueue(contactId)
        observer.disconnect()
      },
      { rootMargin: '80px', threshold: 0.01 },
    )

    observer.observe(node)
    return () => observer.disconnect()
  }, [autoFetch, contactId, effectiveSrc, onRefreshAvatar])

  if (effectiveSrc && !imgFailed) {
    return (
      <img
        src={effectiveSrc}
        alt=""
        onError={handleError}
        className={`${box} shrink-0 bg-[var(--v-avatar)] object-cover ${className}`}
      />
    )
  }

  return (
    <div
      ref={rootRef}
      className={`${box} flex shrink-0 items-center justify-center bg-[var(--v-avatar)] font-semibold text-ink2 shadow-[inset_0_0_0_1px_var(--v-line)] ${className}`}
      aria-hidden
    >
      {looksLikePhone(name) ? <User size="48%" strokeWidth={1.6} /> : initialsFromName(name)}
    </div>
  )
}
