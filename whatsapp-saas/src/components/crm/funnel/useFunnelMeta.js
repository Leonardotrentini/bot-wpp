import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchOrgMembers, getCrmStages, getCrmTags } from '../../../services/api.js'
import { getCrmBootstrapCache, setCrmBootstrapCache } from '../../../lib/crmBootstrapCache.js'

const POLL_MS = 25_000

/** Etapas, tags e equipe. Falha com dados na tela não apaga nada. */
export function useFunnelMeta({ userId, boardsOn, enabled, isOrgOwner, paused }) {
  const [initial] = useState(() => getCrmBootstrapCache(userId) || {})
  const [stages, setStagesState] = useState(initial.stages || [])
  const [tags, setTagsState] = useState(initial.tags || [])
  const [members, setMembers] = useState([])
  const [ready, setReady] = useState(Boolean(initial.stages?.length && (!boardsOn || initial.stages.some((s) => s.quadroId))))
  const [failed, setFailed] = useState(false)
  const seq = useRef(0)
  const pausedRef = useRef(paused)
  useEffect(() => {
    pausedRef.current = paused
  }, [paused])

  const wrap = (setter, key) => (value) => {
    seq.current += 1 // leitura em voo não pode desfazer a edição
    setter((prev) => {
      const next = typeof value === 'function' ? value(prev) : value
      queueMicrotask(() => setCrmBootstrapCache({ [key]: next }, userId))
      return next
    })
  }
  const setStages = useCallback(wrap(setStagesState, 'stages'), [userId]) // eslint-disable-line react-hooks/exhaustive-deps, react-hooks/use-memo
  const setTags = useCallback(wrap(setTagsState, 'tags'), [userId]) // eslint-disable-line react-hooks/exhaustive-deps, react-hooks/use-memo

  const load = useCallback(async () => {
    const run = ++seq.current
    const [st, tg] = await Promise.allSettled([getCrmStages(boardsOn ? { quadroId: 'all' } : undefined), getCrmTags()])
    if (run !== seq.current) return
    const boot = {}
    if (st.status === 'fulfilled') {
      boot.stages = st.value.data?.stages || []
      setStagesState(boot.stages)
      setReady(true)
      setFailed(false)
    } else setFailed(true)
    if (tg.status === 'fulfilled') {
      boot.tags = tg.value.data?.tags || []
      setTagsState(boot.tags)
    }
    if (boot.stages || boot.tags) setCrmBootstrapCache(boot, userId)
  }, [boardsOn, userId])

  useEffect(() => {
    if (!enabled) return undefined
    void load()
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && !pausedRef.current) void load()
    }, POLL_MS)
    return () => clearInterval(timer)
  }, [enabled, load])

  useEffect(() => {
    if (!isOrgOwner) return undefined
    let off = false
    fetchOrgMembers()
      .then((res) => !off && setMembers(res?.members || []))
      .catch(() => {})
    return () => {
      off = true
    }
  }, [isOrgOwner])

  return { stages, setStages, tags, setTags, members, ready, failed: failed && !ready, reload: load }
}
