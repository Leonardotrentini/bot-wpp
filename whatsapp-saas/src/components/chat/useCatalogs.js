import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  cancelCrmSync,
  getCrmAgents,
  getCrmQuadros,
  getCrmQuickReplies,
  getCrmStages,
  getCrmSyncStatus,
  getCrmTags,
  refreshCrmProfiles,
  startCrmSync,
} from '../../services/api.js'
import { onSocketEvent } from '../../services/socket.js'
import { getCrmBootstrapCache, markProfilesRefreshDone, profilesRefreshDoneThisSession, setCrmBootstrapCache } from '../../lib/crmBootstrapCache.js'
import { apiMessage } from './chatHelpers.js'

const list = (r, key) => (r.status === 'fulfilled' ? r.value.data[key] || [] : null)

/** Tags, etapas, agentes e mensagens prontas da conta. */
export function useCatalogs(userId) {
  const [data, setData] = useState(() => {
    const c = getCrmBootstrapCache(userId) || {}
    return { tags: c.tags || [], stages: c.stages || [], agents: c.agents || [], quickReplies: c.quickReplies || [], quadros: null }
  })

  useEffect(() => {
    let alive = true
    const patch = (next) => alive && setData((d) => ({ ...d, ...next }))
    Promise.allSettled([getCrmTags(), getCrmStages(), getCrmAgents(), getCrmQuickReplies(), getCrmQuadros()]).then(async ([t, s, a, q, b]) => {
      const next = {}
      if (list(t, 'tags')) next.tags = list(t, 'tags')
      if (list(s, 'stages')) next.stages = list(s, 'stages')
      if (list(q, 'quickReplies')) next.quickReplies = list(q, 'quickReplies')
      if (list(a, 'agents')) {
        next.agents = list(a, 'agents')
        next.aiConfigured = Boolean(a.value.data.aiConfigured)
        next.aiKeyLast4 = a.value.data.aiKeyLast4 || null
        next.aiStatusLoaded = true
      }
      if (alive) setCrmBootstrapCache(next, userId)
      // Com quadros ligados, a conversa pode estar em qualquer um: busca as etapas de todos.
      const quadros = b.status === 'fulfilled' && b.value.data?.habilitado ? (b.value.data.quadros || []).filter((x) => !x.arquivado).map((x) => ({ ...x, etapasSoDoDono: Boolean(!x.padrao && x.daEmpresa && !b.value.data.podeGerenciar && x.permissao !== 'editar_etapas') })) : []
      if (!quadros.length) return patch(next)
      try {
        const all = await getCrmStages({ quadroId: 'all' })
        patch({ ...next, stages: all.data.stages || [], quadros })
      } catch {
        patch(next)
      }
    })
    return () => {
      alive = false
    }
  }, [userId])

  const setTags = useCallback((fn) => setData((d) => ({ ...d, tags: fn(d.tags) })), [])
  const setStages = useCallback((fn) => setData((d) => ({ ...d, stages: fn(d.stages) })), [])
  const setQuickReplies = useCallback(
    (fn) =>
      setData((d) => {
        const quickReplies = fn(d.quickReplies)
        setCrmBootstrapCache({ quickReplies }, userId)
        return { ...d, quickReplies }
      }),
    [userId],
  )
  // Nos filtros, a etapa leva o nome do quadro na frente quando há mais de um.
  const stageOptions = useMemo(() => {
    if (!data.quadros || data.quadros.length < 2) return data.stages
    const padrao = data.quadros.find((q) => q.padrao)?.id
    const name = new Map(data.quadros.map((q) => [q.id, q.nome]))
    return data.stages.filter((s) => name.has(s.quadroId || padrao)).map((s) => ({ ...s, name: `${name.get(s.quadroId || padrao)}: ${s.name}` }))
  }, [data.stages, data.quadros])

  return { ...data, stageOptions, setTags, setStages, setQuickReplies }
}

const RUNNING = ['running', 'rate_limited']

/** Importação de conversas antigas. */
export function useHistoryImport({ connected, toast, onFinished }) {
  const [job, setJob] = useState(null)
  const [starting, setStarting] = useState(false)
  const [cancelling, setCancelling] = useState(false)

  useEffect(() => {
    let alive = true
    getCrmSyncStatus()
      .then(({ data }) => alive && setJob(data.job || null))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    if (!connected || profilesRefreshDoneThisSession()) return undefined
    const t = setTimeout(() => {
      markProfilesRefreshDone()
      refreshCrmProfiles().catch(() => {})
    }, 4000)
    return () => clearTimeout(t)
  }, [connected])

  const running = RUNNING.includes(job?.status)
  useEffect(() => {
    if (!running) return undefined
    const t = setInterval(() => {
      getCrmSyncStatus()
        .then(({ data }) => data.job && setJob(data.job))
        .catch(() => {})
    }, 5000)
    return () => clearInterval(t)
  }, [running])

  useEffect(
    () =>
      onSocketEvent('crm:sync', ({ job: next }) => {
        setJob(next)
        if (next?.status === 'done') toast.success('Conversas antigas importadas.')
        else if (next?.status === 'partial' && next.discoveryStatus !== 'empty_store' && next.finishedAt) toast.info('Parte das conversas antigas foi importada. Dá para continuar depois.')
        if (next?.status === 'done' || (next?.status === 'partial' && (next.finishedAt || next.discoveryStatus === 'empty_store'))) onFinished()
      }),
    [toast, onFinished],
  )

  const start = async (days) => {
    setStarting(true)
    try {
      const { data } = await startCrmSync({ days })
      if (data.job) setJob(data.job)
      if (data.rateLimited) toast.info('O WhatsApp pediu uma pausa. A importação começa sozinha daqui a pouco.')
      else if (data.alreadyRunning) toast.info('Já existe uma importação em andamento.')
      else toast.success('Importação começou.')
      return true
    } catch (err) {
      if (err?.response?.data?.job) setJob(err.response.data.job)
      if (err?.response?.status === 429) {
        toast.info('O WhatsApp pediu uma pausa. Tente daqui a alguns minutos.')
        return true
      }
      toast.error(apiMessage(err, 'Não deu para começar a importação.'))
      return false
    } finally {
      setStarting(false)
    }
  }
  const cancel = async () => {
    setCancelling(true)
    try {
      const { data } = await cancelCrmSync()
      if (data.job) setJob(data.job)
      toast.success('Importação parada. O que já chegou continua aqui.')
    } catch (err) {
      toast.error(apiMessage(err, 'Não deu para parar a importação.'))
    } finally {
      setCancelling(false)
    }
  }
  return { job, starting, cancelling, start, cancel }
}
