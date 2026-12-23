import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  Building2,
  CheckCircle2,
  Plus,
  RefreshCw,
  Search,
  ServerCrash,
} from 'lucide-react'
import { Card } from '../common/Card.jsx'
import { Button } from '../common/Button.jsx'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { Spinner } from '../common/Spinner.jsx'
import { Modal, ConfirmModal } from '../common/Modal.jsx'
import {
  createAdminEvoHost,
  getAdminEvoHost,
  getAdminEvoUsage,
} from '../../services/api.js'
import { useToast } from '../../contexts/ToastContext.jsx'

function levelStyles(level) {
  if (level === 'red') {
    return {
      card: 'border-rose-500/50 bg-rose-950/25',
      badge: 'bg-rose-500 text-white',
      bar: 'bg-rose-400',
      barTrack: 'bg-rose-950/80',
      ring: '#fb7185',
      label: 'SOBRECARGA',
      accent: 'text-rose-300',
      icon: ServerCrash,
    }
  }
  if (level === 'yellow') {
    return {
      card: 'border-amber-500/40 bg-amber-950/20',
      badge: 'bg-amber-400 text-brand-950',
      bar: 'bg-amber-400',
      barTrack: 'bg-amber-950/70',
      ring: '#fbbf24',
      label: 'ATENÇÃO',
      accent: 'text-amber-300',
      icon: AlertTriangle,
    }
  }
  return {
    card: 'border-emerald-500/30 bg-emerald-950/15',
    badge: 'bg-emerald-500/90 text-white',
    bar: 'bg-emerald-400',
    barTrack: 'bg-emerald-950/70',
    ring: '#34d399',
    label: 'OK',
    accent: 'text-emerald-300',
    icon: CheckCircle2,
  }
}

function HealthRing({ pct, color }) {
  const value = Math.max(0, Math.min(100, Number(pct) || 0))
  const r = 34
  const c = 2 * Math.PI * r
  const offset = c - (value / 100) * c
  return (
    <div className="relative h-[88px] w-[88px] shrink-0">
      <svg viewBox="0 0 80 80" className="h-full w-full -rotate-90">
        <circle cx="40" cy="40" r={r} fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="7" />
        <circle
          cx="40"
          cy="40"
          r={r}
          fill="none"
          stroke={color}
          strokeWidth="7"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={offset}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-lg font-bold text-stone-50">{value}%</span>
        <span className="text-[9px] uppercase tracking-wide text-stone-500">saúde</span>
      </div>
    </div>
  )
}

function healthBadge(syncHealth, signal, syncState) {
  const state = String(syncState || '').toLowerCase()
  const h = String(syncHealth || '').toUpperCase()
  if (signal === 'reconnect' || state === 'needs_qr') {
    return 'bg-rose-500/20 text-rose-200 ring-1 ring-rose-500/40'
  }
  if (state === 'dead' || h === 'STALE') {
    return 'bg-orange-500/20 text-orange-200 ring-1 ring-orange-500/40'
  }
  if (state === 'recovering' || state === 'delayed' || h === 'RECOVERING' || signal === 'recovering') {
    return 'bg-amber-500/20 text-amber-200 ring-1 ring-amber-500/40'
  }
  if (signal === 'offline' || state === 'disconnected') return 'bg-stone-500/20 text-stone-400 ring-1 ring-stone-600/40'
  if (state === 'ok' || h === 'HEALTHY') return 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30'
  return 'bg-stone-500/20 text-stone-300 ring-1 ring-stone-600/30'
}

function signalLabel(signal) {
  if (signal === 'reconnect') return 'Reconectar'
  if (signal === 'recovering') return 'Recuperando'
  if (signal === 'offline') return 'Offline'
  if (signal === 'watch') return 'Observar'
  return 'Ok'
}

function healthLabel(syncHealth, signal, syncState) {
  const state = String(syncState || '').toLowerCase()
  const h = String(syncHealth || '').toUpperCase()
  if (signal === 'reconnect' || state === 'needs_qr') return 'Precisa QR'
  if (state === 'dead' || (h === 'STALE' && signal !== 'reconnect')) return 'Sync morta'
  if (state === 'recovering' || h === 'RECOVERING' || signal === 'recovering') return 'Recuperando'
  if (state === 'delayed') return 'Sync atrasada'
  if (state === 'conflict') return 'Número em outra conta'
  if (signal === 'offline' || state === 'disconnected') return 'Desconectada'
  if (state === 'ok' || h === 'HEALTHY') return 'Conectado'
  return h || 'Desconhecida'
}

function formatRelative(iso) {
  if (!iso) return '—'
  const t = new Date(iso).getTime()
  if (!Number.isFinite(t)) return '—'
  const diff = Date.now() - t
  if (diff < 60_000) return 'agora'
  if (diff < 3_600_000) return `${Math.round(diff / 60_000)} min`
  if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)} h`
  return `${Math.round(diff / 86_400_000)} d`
}

function provisionStepLabel(step) {
  const map = {
    queued: 'Na fila…',
    load_source_vars: 'Lendo config da Evo2…',
    create_service: 'Criando serviço no Railway…',
    create_volume: 'Criando volume…',
    create_domain: 'Gerando domínio…',
    set_variables: 'Aplicando variáveis…',
    waiting_ready: 'Aguardando Evolution responder…',
    ready: 'Pronto',
    error: 'Erro',
  }
  return map[step] || step || 'Em andamento…'
}

function groupByCompany(connections) {
  const map = new Map()
  for (const row of connections) {
    const key = row.orgId || `solo:${row.userId}`
    const name = row.orgName || row.name || 'Sem empresa'
    if (!map.has(key)) {
      map.set(key, {
        key,
        orgId: row.orgId,
        name,
        rows: [],
        heavy: 0,
        unhealthy: 0,
        healthyLines: 0,
        offline: 0,
        hosts: new Set(),
      })
    }
    const g = map.get(key)
    g.rows.push(row)
    if (row.weight === 'heavy') g.heavy += 1
    const bad =
      row.signal === 'reconnect' ||
      row.signal === 'recovering' ||
      row.syncHealth === 'STALE' ||
      row.syncHealth === 'RECOVERING'
    if (!row.connected) g.offline += 1
    if (bad) g.unhealthy += 1
    else if (row.syncHealth === 'HEALTHY' && row.connected) g.healthyLines += 1
    g.hosts.add(row.hostLabel || row.evolutionHost)
  }

  return Array.from(map.values())
    .map((g) => ({
      ...g,
      hosts: Array.from(g.hosts),
      healthyPct: g.rows.length ? Math.round((g.healthyLines / g.rows.length) * 100) : 0,
      severity: g.unhealthy > 0 ? 0 : g.heavy > 0 ? 1 : 2,
    }))
    .sort((a, b) => {
      if (a.severity !== b.severity) return a.severity - b.severity
      return a.name.localeCompare(b.name, 'pt-BR')
    })
}

function HostCard({ host }) {
  const styles = levelStyles(host.level)
  const Icon = styles.icon
  const cap = Math.max(1, Number(host.heavyCap) || 12)
  const heavyPct = Math.min(100, Math.round((Number(host.heavy) / cap) * 100))
  const unhealthy = Number(host.stale || 0) + Number(host.recovering || 0)
  const healthPct = Number(host.healthPct ?? (host.level === 'red' ? 40 : host.level === 'yellow' ? 65 : 90))

  return (
    <Card padding={false} className={`overflow-hidden ${styles.card}`}>
      <div className="flex items-start justify-between gap-3 border-b border-white/5 px-4 py-3">
        <div className="flex items-start gap-3">
          <HealthRing pct={host.configured ? healthPct : 0} color={styles.ring} />
          <div className="pt-1">
            <div className="text-base font-semibold text-stone-50">{host.label}</div>
            <div className="mt-0.5 text-xs text-stone-500">
              API <span className="font-mono text-stone-400">{host.id}</span>
            </div>
            <div className={`mt-2 inline-flex items-center gap-1.5 text-xs font-medium ${host.configured ? styles.accent : 'text-stone-400'}`}>
              {host.configured && <Icon className="h-3.5 w-3.5" />}
              {host.configured ? styles.label : 'Não configurado'}
            </div>
          </div>
        </div>
      </div>

      {!host.configured ? (
        <p className="px-4 py-5 text-sm text-stone-500">Sem endereço cadastrado neste ambiente.</p>
      ) : (
        <div className="space-y-4 px-4 py-4">
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-lg bg-black/20 px-3 py-2">
              <div className="text-[10px] uppercase tracking-wide text-stone-500">Conectadas</div>
              <div className="mt-0.5 text-lg font-semibold text-stone-50">
                {host.open}
                <span className="text-sm font-normal text-stone-500">/{host.total}</span>
              </div>
            </div>
            <div className="rounded-lg bg-black/20 px-3 py-2">
              <div className="text-[10px] uppercase tracking-wide text-stone-500">Problemas</div>
              <div className={`mt-0.5 text-lg font-semibold ${unhealthy ? 'text-rose-300' : 'text-stone-50'}`}>
                {unhealthy}
              </div>
            </div>
            <div className="rounded-lg bg-black/20 px-3 py-2">
              <div className="text-[10px] uppercase tracking-wide text-stone-500">Saudáveis</div>
              <div className="mt-0.5 text-lg font-semibold text-emerald-300">{host.healthy}</div>
            </div>
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between text-xs">
              <span className="font-medium text-stone-300">Contas pesadas</span>
              <span className={`font-semibold ${styles.accent}`}>
                {host.heavy} de {cap} ({heavyPct}%)
              </span>
            </div>
            <div className={`h-3 overflow-hidden rounded-full ${styles.barTrack}`}>
              <div className={`h-full rounded-full ${styles.bar}`} style={{ width: `${heavyPct}%` }} />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 text-xs text-stone-400">
            <div>
              Capacidade livre:{' '}
              <span className="text-stone-200">{Math.max(0, cap - host.heavy)} slots</span>
            </div>
            <div>
              Store vazio 7d: <span className="text-stone-200">{host.emptyStorePartials7d}</span>
            </div>
          </div>

          <div
            className={`rounded-lg px-3 py-2.5 text-sm font-medium leading-snug ${
              host.level === 'red'
                ? 'bg-rose-500/15 text-rose-100 ring-1 ring-rose-500/30'
                : host.level === 'yellow'
                  ? 'bg-amber-500/15 text-amber-100 ring-1 ring-amber-500/30'
                  : 'bg-emerald-500/10 text-emerald-100 ring-1 ring-emerald-500/20'
            }`}
          >
            {host.advice}
          </div>
        </div>
      )}
    </Card>
  )
}

function CompanyBlock({ group }) {
  const worst = group.unhealthy > 0 ? 'bad' : group.heavy > 0 ? 'heavy' : 'ok'
  const border =
    worst === 'bad'
      ? 'border-rose-500/35'
      : worst === 'heavy'
        ? 'border-amber-500/25'
        : 'border-brand-800'

  return (
    <Card padding={false} className={`overflow-hidden ${border}`}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-brand-800 bg-brand-900/60 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="rounded-lg bg-accent-500/10 p-2">
            <Building2 className="h-4 w-4 text-accent-400" />
          </div>
          <div className="min-w-0">
            <div className="truncate text-base font-semibold text-stone-50">{group.name}</div>
            <div className="mt-0.5 text-xs text-stone-500">
              {group.rows.length} {group.rows.length === 1 ? 'linha' : 'linhas'} · {group.hosts.join(', ')} ·{' '}
              {group.healthyPct}% saudáveis
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {group.heavy > 0 ? (
            <span className="rounded-md bg-amber-500/15 px-2 py-1 text-[11px] font-semibold text-amber-200 ring-1 ring-amber-500/30">
              {group.heavy} pesada{group.heavy > 1 ? 's' : ''}
            </span>
          ) : (
            <span className="rounded-md bg-stone-500/15 px-2 py-1 text-[11px] font-medium text-stone-400">
              só leves
            </span>
          )}
          {group.unhealthy > 0 ? (
            <span className="rounded-md bg-rose-500/20 px-2 py-1 text-[11px] font-semibold text-rose-200 ring-1 ring-rose-500/40">
              {group.unhealthy} com problema
            </span>
          ) : group.offline > 0 ? (
            <span className="rounded-md bg-stone-500/15 px-2 py-1 text-[11px] font-medium text-stone-300">
              {group.offline} desconectada{group.offline > 1 ? 's' : ''}
            </span>
          ) : (
            <span className="rounded-md bg-emerald-500/15 px-2 py-1 text-[11px] font-medium text-emerald-300 ring-1 ring-emerald-500/25">
              estável
            </span>
          )}
        </div>
      </div>

      <div className="divide-y divide-brand-900/80">
        {group.rows.map((row) => (
          <div
            key={row.userId}
            className={`grid gap-3 px-4 py-3 sm:grid-cols-[minmax(0,1.4fr)_auto_auto_auto] sm:items-center ${
              row.signal === 'reconnect' || row.syncHealth === 'STALE'
                ? 'bg-rose-950/20'
                : row.signal === 'recovering' || row.syncHealth === 'RECOVERING'
                  ? 'bg-amber-950/15'
                  : ''
            }`}
          >
            <div className="min-w-0">
              <div className="font-medium text-stone-100">{row.name || '—'}</div>
              <div className="truncate text-xs text-stone-500">{row.email}</div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-md bg-brand-950 px-2 py-1 text-xs font-medium text-accent-300 ring-1 ring-brand-700">
                {row.hostLabel}
              </span>
              <span
                className={`rounded-md px-2 py-1 text-xs font-semibold ${
                  row.weight === 'heavy'
                    ? 'bg-amber-500/15 text-amber-200 ring-1 ring-amber-500/30'
                    : 'bg-stone-500/10 text-stone-400 ring-1 ring-stone-600/30'
                }`}
              >
                {row.weight === 'heavy' ? 'Pesada' : 'Leve'}
              </span>
              <span className="text-xs text-stone-500">
                {row.contacts.toLocaleString('pt-BR')} contatos · {row.msgs24h} msgs/24h
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${healthBadge(row.syncHealth, row.signal, row.syncState)}`}>
                {healthLabel(row.syncHealth, row.signal, row.syncState)}
              </span>
              <span className="text-xs text-stone-500">
                {row.connected ? 'conectada' : 'offline'} · webhook {formatRelative(row.lastWebhookAt)}
              </span>
            </div>

            <div className="sm:justify-self-end">
              <span className={`inline-flex rounded-full px-2.5 py-1 text-[11px] font-bold ${healthBadge(row.syncHealth, row.signal, row.syncState)}`}>
                {signalLabel(row.signal)}
              </span>
            </div>
          </div>
        ))}
      </div>
    </Card>
  )
}

export function AdminEvoUsageTab() {
  const toast = useToast()
  const { can } = useAuth()
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [data, setData] = useState(null)
  const [q, setQ] = useState('')
  const [appliedQ, setAppliedQ] = useState('')
  const [host, setHost] = useState('')
  const [weight, setWeight] = useState('')
  const [unhealthy, setUnhealthy] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [provisionJob, setProvisionJob] = useState(null)

  const load = useCallback(
    async ({ soft = false, refresh = false } = {}) => {
      if (soft) setRefreshing(true)
      else setLoading(true)
      try {
        const params = {}
        if (appliedQ.trim()) params.q = appliedQ.trim()
        if (host) params.host = host
        if (weight) params.weight = weight
        if (unhealthy) params.unhealthy = '1'
        if (refresh) params.refresh = '1'
        const { data: payload } = await getAdminEvoUsage(params)
        setData(payload)
      } catch (err) {
        toast.error(err?.response?.data?.message || err?.message || 'Falha ao carregar uso das Evos')
      } finally {
        setLoading(false)
        setRefreshing(false)
      }
    },
    [appliedQ, host, weight, unhealthy, toast],
  )

  useEffect(() => {
    load()
  }, [load])

  useEffect(() => {
    const id = setInterval(() => load({ soft: true }), 60_000)
    return () => clearInterval(id)
  }, [load])

  useEffect(() => {
    if (!provisionJob?.id || provisionJob.status === 'ready' || provisionJob.status === 'error') return undefined
    let cancelled = false
    const tick = async () => {
      try {
        const { data: payload } = await getAdminEvoHost(provisionJob.id)
        if (cancelled) return
        setProvisionJob(payload.host)
        if (payload.host?.status === 'ready') {
          toast.success(`${payload.host.label} pronta — novas conexões podem usá-la`)
          load({ soft: true, refresh: true })
        } else if (payload.host?.status === 'error') {
          toast.error(payload.host.lastError || 'Falha ao provisionar Evolution')
        }
      } catch {
        /* ignore poll errors */
      }
    }
    const id = setInterval(tick, 2500)
    tick()
    return () => {
      cancelled = true
      clearInterval(id)
    }
  }, [provisionJob?.id, provisionJob?.status, load, toast])

  const summary = data?.summary
  const hosts = data?.hosts || []
  const connections = data?.connections || []
  const provision = data?.provision || { canProvision: false, missingEnv: [] }
  // Sem suporte no servidor ou sem permissão, o botão nem aparece.
  const showProvision = Boolean(provision.enabled) && can('infra.manage')

  const companies = useMemo(() => groupByCompany(connections), [connections])

  const worstHost = useMemo(() => {
    if (hosts.some((h) => h.configured && h.level === 'red')) return 'red'
    if (hosts.some((h) => h.configured && h.level === 'yellow')) return 'yellow'
    return 'green'
  }, [hosts])

  const generatedLabel = data?.generatedAt ? formatRelative(data.generatedAt) : ''

  const alertHost = hosts.find((h) => h.configured && (h.level === 'red' || h.level === 'yellow'))
  const hostOptions = hosts.filter((h) => h.configured)

  async function handleCreateConfirm() {
    setCreating(true)
    try {
      const { data: payload } = await createAdminEvoHost()
      setProvisionJob(payload.host)
      setConfirmOpen(false)
      toast.success('Provisionamento iniciado')
    } catch (err) {
      toast.error(err?.response?.data?.message || err?.message || 'Falha ao criar Evolution')
    } finally {
      setCreating(false)
    }
  }

  return (
    <div className="space-y-4">
      {worstHost !== 'green' && alertHost ? (
        <div
          className={`flex flex-wrap items-start gap-3 rounded-xl border px-4 py-3 ${
            worstHost === 'red'
              ? 'border-rose-500/50 bg-rose-950/40 text-rose-50'
              : 'border-amber-500/40 bg-amber-950/35 text-amber-50'
          }`}
        >
          {worstHost === 'red' ? (
            <ServerCrash className="mt-0.5 h-5 w-5 shrink-0 text-rose-300" />
          ) : (
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-300" />
          )}
          <div className="min-w-0 flex-1">
            <div className="text-sm font-bold tracking-wide">
              {worstHost === 'red' ? 'SOBRECARGA DETECTADA' : 'CAPACIDADE EM ATENÇÃO'}
            </div>
            <p className="mt-1 text-sm leading-relaxed opacity-90">{alertHost.advice}</p>
          </div>
          {showProvision && (
            <Button
              type="button"
              disabled={!provision.canProvision || creating || provisionJob?.status === 'provisioning'}
              onClick={() => setConfirmOpen(true)}
              className="shrink-0"
            >
              <Plus className="h-4 w-4" />
              Criar nova Evolution
            </Button>
          )}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-sm text-stone-400">
          <Activity className="h-4 w-4 text-accent-400" />
          <span className="font-medium text-stone-300">
            {summary
              ? `${summary.open} conectadas · ${summary.heavy} pesadas · ${summary.unhealthy} com problema · saúde média ${summary.avgHealthPct ?? '—'}%`
              : 'Uso das Evolutions'}
          </span>
          {generatedLabel ? <span className="text-stone-600">· atualizado {generatedLabel}</span> : null}
        </div>
        <div className="flex flex-wrap gap-2">
          {worstHost === 'green' && showProvision ? (
            <Button
              type="button"
              variant="secondary"
              disabled={!provision.canProvision || creating || provisionJob?.status === 'provisioning'}
              onClick={() => setConfirmOpen(true)}
            >
              <Plus className="h-4 w-4" />
              Criar nova Evolution
            </Button>
          ) : null}
          <Button
            variant="secondary"
            type="button"
            disabled={refreshing || loading}
            onClick={() => load({ soft: true, refresh: true })}
          >
            <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
            Atualizar
          </Button>
        </div>
      </div>

      {showProvision && !provision.canProvision ? (
        <Card className="border border-amber-500/25 bg-amber-950/20 px-4 py-3 text-sm text-amber-100/90">
          Botão de criar Evolution indisponível neste ambiente.
          {provision.missingEnv?.length ? (
            <span className="mt-1 block text-xs text-amber-200/70">
              Falta configurar: {provision.missingEnv.join(', ')}
            </span>
          ) : null}
          {provision.mock ? null : null}
        </Card>
      ) : null}

      {provisionJob ? (
        <Card
          className={`border px-4 py-3 ${
            provisionJob.status === 'error'
              ? 'border-rose-500/40 bg-rose-950/30'
              : provisionJob.status === 'ready'
                ? 'border-emerald-500/40 bg-emerald-950/20'
                : 'border-accent-500/30 bg-brand-900/60'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-sm font-semibold text-stone-100">
                {provisionJob.label || provisionJob.slug} — {provisionJob.status}
              </div>
              <div className="mt-1 text-xs text-stone-400">
                {provisionStepLabel(provisionJob.provisionStep)}
                {provisionJob.baseUrl ? (
                  <span className="ml-2 font-mono text-stone-500">{provisionJob.baseUrl}</span>
                ) : null}
              </div>
              {provisionJob.lastError ? (
                <div className="mt-1 text-xs text-rose-300">{provisionJob.lastError}</div>
              ) : null}
            </div>
            {provisionJob.status === 'provisioning' ? <Spinner className="h-5 w-5" /> : null}
          </div>
        </Card>
      ) : null}

      {loading && !data ? (
        <div className="flex justify-center py-16">
          <Spinner />
        </div>
      ) : (
        <>
          <div>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-stone-500">
              Saúde por API Evolution
            </h3>
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {hosts.map((h) => (
                <HostCard key={h.id} host={h} />
              ))}
            </div>
          </div>

          <Card className="p-3">
            <div className="flex flex-wrap gap-2">
              <div className="relative min-w-[200px] flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-600" />
                <input
                  type="search"
                  placeholder="Buscar empresa, e-mail, instância…"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') setAppliedQ(q)
                  }}
                  className="w-full rounded-xl border border-brand-700 bg-brand-900/80 py-2 pl-9 pr-3 text-sm text-stone-200 placeholder:text-stone-600 focus:border-accent-500/50 focus:outline-none focus:ring-1 focus:ring-accent-500/30"
                />
              </div>
              <Button variant="secondary" type="button" onClick={() => setAppliedQ(q)}>
                Pesquisar
              </Button>
              <select
                value={host}
                onChange={(e) => setHost(e.target.value)}
                className="rounded-xl border border-brand-700 bg-brand-900/80 px-3 py-2 text-sm text-stone-200"
              >
                <option value="">Todos os hosts</option>
                {hostOptions.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.label}
                  </option>
                ))}
              </select>
              <select
                value={weight}
                onChange={(e) => setWeight(e.target.value)}
                className="rounded-xl border border-brand-700 bg-brand-900/80 px-3 py-2 text-sm text-stone-200"
              >
                <option value="">Todo peso</option>
                <option value="heavy">Só pesadas</option>
                <option value="light">Só leves</option>
              </select>
              <label className="inline-flex items-center gap-2 rounded-xl border border-brand-700 bg-brand-900/80 px-3 py-2 text-sm text-stone-300">
                <input
                  type="checkbox"
                  checked={unhealthy}
                  onChange={(e) => setUnhealthy(e.target.checked)}
                  className="rounded border-brand-600"
                />
                Só com problema
              </label>
            </div>
          </Card>

          <div>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-stone-500">
              Empresas ({companies.length})
            </h3>
            <div className="space-y-3">
              {companies.map((g) => (
                <CompanyBlock key={g.key} group={g} />
              ))}
              {companies.length === 0 && (
                <Card className="px-4 py-12 text-center text-stone-500">
                  Nenhuma empresa com esses filtros.
                </Card>
              )}
            </div>
          </div>
        </>
      )}

      <ConfirmModal
        isOpen={confirmOpen}
        onClose={() => !creating && setConfirmOpen(false)}
        onConfirm={handleCreateConfirm}
        loading={creating}
        title="Criar nova Evolution?"
        message="Vai subir um novo serviço no Railway (Evo3+), gerar domínio e registrar no app. Custo estimado ~US$ 15–40/mês. Demora cerca de 2–5 minutos. Novas conexões WhatsApp poderão usar essa API automaticamente."
      />

      <Modal
        isOpen={Boolean(provisionJob && provisionJob.status === 'ready')}
        onClose={() => setProvisionJob(null)}
        title={`${provisionJob?.label || 'Evolution'} pronta`}
        footer={
          <Button type="button" onClick={() => setProvisionJob(null)}>
            Fechar
          </Button>
        }
      >
        <p className="text-sm text-stone-300">
          Host <span className="font-mono text-accent-300">{provisionJob?.slug}</span> disponível.
        </p>
        {provisionJob?.baseUrl ? (
          <p className="mt-2 break-all font-mono text-xs text-stone-500">{provisionJob.baseUrl}</p>
        ) : null}
      </Modal>
    </div>
  )
}
