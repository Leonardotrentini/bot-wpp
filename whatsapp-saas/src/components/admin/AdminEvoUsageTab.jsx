import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { Check, Search } from 'lucide-react'
import { useToast } from '../../contexts/ToastContext.jsx'
import { ago } from '../../lib/relativeTime.js'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { createAdminEvoHost, getAdminEvoHost, getAdminEvoUsage } from '../../services/api.js'
import { Button } from '../common/Button.jsx'
import { Input } from '../common/Input.jsx'
import { ConfirmModal } from '../common/Modal.jsx'
import { Select } from '../common/Select.jsx'
import { ListSkeleton } from '../common/Skeleton.jsx'
import { ErrorState, NoResults, Notice } from '../common/States.jsx'
import { Toggle } from '../common/Toggle.jsx'
import { CutBar } from '../common/Trilho.jsx'
import { Fold } from '../integrations/ui.jsx'
import { errorText } from '../settings/helpers.js'
import { Dot } from '../settings/parts.jsx'
import { useSearch } from './useSearch.js'

const LEVEL = { red: ['bg-err', 'Lotado'], yellow: ['bg-warn', 'Quase cheio'], green: ['bg-go', 'Tudo certo'] }
const STEPS = {
  queued: 'Na fila',
  load_source_vars: 'Lendo a configuração',
  create_service: 'Criando o servidor',
  create_volume: 'Criando o espaço de dados',
  create_domain: 'Criando o endereço',
  set_variables: 'Configurando',
  waiting_ready: 'Esperando o servidor responder',
}
const num = (n) => Number(n || 0).toLocaleString('pt-BR')
const plural = (n, one, many) => `${num(n)} ${n === 1 ? one : many}`

/** Situação da conexão em uma palavra e uma cor, na ordem de gravidade. */
function health(row) {
  const state = String(row.syncState || '').toLowerCase()
  const sync = String(row.syncHealth || '').toUpperCase()
  if (state === 'conflict') return ['bg-err', 'Número em outra conta']
  if (row.signal === 'reconnect' || state === 'needs_qr') return ['bg-err', 'Precisa ler o QR']
  if (state === 'dead' || sync === 'STALE') return ['bg-err', 'Parou de receber mensagens']
  if (state === 'recovering' || sync === 'RECOVERING' || row.signal === 'recovering') return ['bg-warn', 'Recuperando']
  if (state === 'delayed') return ['bg-warn', 'Mensagens atrasadas']
  if (row.signal === 'offline' || state === 'disconnected' || row.connected === false) return ['bg-ink3', 'Desconectado']
  if (state === 'ok' || sync === 'HEALTHY') return ['bg-go', 'Tudo certo']
  return ['bg-ink3', 'Sem informação']
}

function groupByCompany(connections) {
  const map = new Map()
  for (const row of connections) {
    const key = row.orgId || `solo:${row.userId}`
    if (!map.has(key)) map.set(key, { key, name: row.orgName || row.name || 'Sem empresa', rows: [], heavy: 0, unhealthy: 0, healthy: 0 })
    const g = map.get(key)
    g.rows.push(row)
    if (row.weight === 'heavy') g.heavy += 1
    if (['reconnect', 'recovering'].includes(row.signal) || ['STALE', 'RECOVERING'].includes(row.syncHealth)) g.unhealthy += 1
    else if (row.syncHealth === 'HEALTHY' && row.connected) g.healthy += 1
  }
  const rank = (g) => (g.unhealthy ? 0 : g.heavy ? 1 : 2)
  return [...map.values()].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, 'pt-BR'))
}

function Host({ host, name }) {
  const cap = Math.max(1, Number(host.heavyCap) || 12)
  const [dot, label] = host.configured ? LEVEL[host.level] || LEVEL.green : ['bg-ink3', 'Desligado']
  const problems = Number(host.stale || 0) + Number(host.recovering || 0)
  return (
    <li className="py-5">
      <div className="flex items-center gap-3">
        <Dot className={dot} />
        <p className="min-w-0 flex-1 text-sm font-semibold max-lg:text-[15px]">{name}</p>
        <p className="text-sm text-ink2">{label}{host.configured && host.healthPct != null ? <span className="v-num">, saúde {host.healthPct}%</span> : null}</p>
      </div>
      {host.configured ? (
        <>
          <p className="v-num mt-1.5 text-sm text-ink2">
            {num(host.open)} de {num(host.total)} conectados, {num(host.healthy)} sem problema{problems ? `, ${num(problems)} com problema` : ''}
          </p>
          <div className="mt-3 max-w-[420px]">
            <p className="v-num mb-1.5 text-sm">{num(host.heavy)} de {cap} contas pesadas, {plural(Math.max(0, cap - host.heavy), 'vaga', 'vagas')}</p>
            <CutBar value={host.heavy} max={cap} />
          </div>
        </>
      ) : null}
    </li>
  )
}

function Details({ hosts, provision, canManage }) {
  return (
    <Fold title="Ver detalhes" hint="Nomes técnicos dos servidores">
      <ul className="space-y-3 text-sm text-ink2">
        {hosts.map((h) => (
          <li key={h.id} className="break-words">
            <b className="font-semibold text-ink">{h.label}</b> ({h.id}). {String(h.advice || '').replace(' — ', ', ').replace(/\.$/, '')}. Carregamentos vazios em 7 dias: {num(h.emptyStorePartials7d)}.
          </li>
        ))}
        {canManage && provision.enabled && provision.missingEnv?.length ? <li className="break-words">Falta configurar para criar servidor: {provision.missingEnv.join(', ')}.</li> : null}
      </ul>
    </Fold>
  )
}

/** Uso dos servidores de WhatsApp. `ref` dá ao "…" da página Atualizar e Criar servidor. */
export function AdminEvoUsageTab({ ref, onProvision }) {
  const toast = useToast()
  const { can } = useAuth()
  const { text, setText, q } = useSearch()
  const [data, setData] = useState(null)
  const [failed, setFailed] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [host, setHost] = useState('')
  const [weight, setWeight] = useState('')
  const [unhealthy, setUnhealthy] = useState(false)
  const [asking, setAsking] = useState(false)
  const [creating, setCreating] = useState(false)
  const [job, setJob] = useState(null)
  const seq = useRef(0)

  const load = useCallback(
    async (refresh = false) => {
      const mine = ++seq.current
      setRefreshing(true)
      try {
        const { data: d } = await getAdminEvoUsage({ ...(q ? { q } : {}), ...(host ? { host } : {}), ...(weight ? { weight } : {}), ...(unhealthy ? { unhealthy: '1' } : {}), ...(refresh ? { refresh: '1' } : {}) })
        if (mine !== seq.current) return true
        setData(d)
        setFailed(false)
        return true
      } catch {
        if (mine === seq.current) setFailed(true)
        return false
      } finally {
        if (mine === seq.current) setRefreshing(false)
      }
    },
    [q, host, weight, unhealthy],
  )
  useEffect(() => {
    load()
    const t = setInterval(() => load(), 60_000)
    return () => clearInterval(t)
  }, [load])

  const jobId = job?.id
  const pending = Boolean(jobId && job.status !== 'ready' && job.status !== 'error')
  useEffect(() => {
    if (!pending) return undefined
    let alive = true
    const tick = async () => {
      try {
        const { data: d } = await getAdminEvoHost(jobId)
        if (!alive || !d.host) return
        setJob(d.host)
        if (d.host.status === 'ready') load(true)
      } catch { /* tenta de novo na próxima volta */ }
    }
    const t = setInterval(tick, 2500)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [jobId, pending, load])

  const canProvision = Boolean(data?.provision?.canProvision) && !pending && can('infra.manage')
  useEffect(() => {
    onProvision?.(canProvision)
    return () => onProvision?.(false)
  }, [canProvision, onProvision])
  useImperativeHandle(ref, () => ({ refresh: async () => ((await load(true)) ? toast.success('Dados atualizados.') : toast.error('Não deu para atualizar. Tente de novo.')), create: () => setAsking(true) }), [load, toast])

  const create = async () => {
    setCreating(true)
    try {
      const { data: d } = await createAdminEvoHost()
      setJob(d.host)
    } catch (err) {
      toast.error(errorText(err, 'Não deu para criar o servidor. Tente de novo.'))
    } finally {
      setCreating(false)
      setAsking(false)
    }
  }

  const companies = useMemo(() => groupByCompany(data?.connections || []), [data])
  if (failed && !data) return <ErrorState onRetry={() => load()} />
  if (!data) return <ListSkeleton rows={8} avatar={false} />

  const hosts = data.hosts || []
  const provision = data.provision || { missingEnv: [] }
  const nameOf = (id) => { const i = hosts.findIndex((h) => h.id === id); return i < 0 ? 'Servidor' : `Servidor ${i + 1}` }
  const live = hosts.filter((h) => h.configured)
  const worst = live.find((h) => h.level === 'red') || live.find((h) => h.level === 'yellow')
  const s = data.summary
  const filtered = Boolean(q || host || weight || unhealthy)
  const clear = () => { setText(''); setHost(''); setWeight(''); setUnhealthy(false) }

  return (
    <>
      {failed ? <Notice tone="warn" title="Não deu para atualizar. Estes são os últimos dados." className="mb-4" /> : null}
      {job ? (
        <Notice
          tone={job.status === 'error' ? 'err' : 'info'}
          icon={job.status === 'ready' ? Check : undefined}
          title={job.status === 'error' ? 'O servidor não foi criado.' : job.status === 'ready' ? 'Servidor pronto.' : 'Criando servidor. Leva de 2 a 5 minutos.'}
          className="mb-4"
          action={pending ? null : <Button size="sm" variant="ghost" onClick={() => setJob(null)}>Fechar</Button>}
        >
          <span role="status">{job.status === 'error' ? job.lastError || 'Tente de novo.' : job.status === 'ready' ? 'As próximas conexões já podem usá-lo.' : STEPS[job.provisionStep] || 'Em andamento'}</span>
        </Notice>
      ) : worst ? (
        <Notice tone={worst.level === 'red' ? 'err' : 'warn'} title={worst.level === 'red' ? `O ${nameOf(worst.id)} está lotado.` : `O ${nameOf(worst.id)} está quase cheio.`} className="mb-4" action={canProvision ? <Button size="sm" variant="secondary" onClick={() => setAsking(true)}>Criar servidor</Button> : null}>
          {worst.level === 'red' ? 'Crie outro para as próximas conexões.' : 'Planeje o próximo.'}
        </Notice>
      ) : null}

      <p className="v-num text-sm text-ink2" role="status">
        {s ? `${plural(s.open, 'conectado', 'conectados')}, ${plural(s.heavy, 'conta pesada', 'contas pesadas')}, ${num(s.unhealthy)} com problema${s.avgHealthPct != null ? `, saúde média ${s.avgHealthPct}%` : ''}. ` : ''}
        <span className="text-ink3">{refreshing ? 'Atualizando' : data.generatedAt ? `Atualizado ${ago(data.generatedAt)}` : ''}</span>
      </p>

      <section className="mt-7 max-w-[760px]">
        <h2 className="text-base font-semibold">Servidores</h2>
        <ul className="divide-y divide-line">{hosts.map((h) => <Host key={h.id} host={h} name={nameOf(h.id)} />)}</ul>
        <Details hosts={hosts} provision={provision} canManage={can('infra.manage')} />
      </section>

      <section className="mt-9">
        <h2 className="mb-3 text-base font-semibold">Conexões por empresa</h2>
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <div className="w-72 max-md:w-full"><Input icon={Search} type="search" aria-label="Buscar conexão" placeholder="Empresa ou e-mail" value={text} onChange={(e) => setText(e.target.value)} /></div>
          <div className="w-44 max-md:w-[calc(50%-6px)]"><Select aria-label="Servidor" value={host} onChange={(e) => setHost(e.target.value)}><option value="">Todos os servidores</option>{live.map((h) => <option key={h.id} value={h.id}>{nameOf(h.id)}</option>)}</Select></div>
          <div className="w-44 max-md:w-[calc(50%-6px)]"><Select aria-label="Tamanho" value={weight} onChange={(e) => setWeight(e.target.value)}><option value="">Todos os tamanhos</option><option value="heavy">Só pesadas</option><option value="light">Só leves</option></Select></div>
          <Toggle label="Só com problema" checked={unhealthy} onChange={setUnhealthy} />
        </div>
        {!companies.length ? (
          <NoResults title={q ? `Nenhuma empresa com "${q}".` : 'Nenhuma conexão aqui.'} onClear={filtered ? clear : undefined} />
        ) : (
          <div className="space-y-7">
            {companies.map((g) => (
              <div key={g.key}>
                <p className="flex flex-wrap items-baseline gap-x-3 pb-2 text-sm">
                  <b className="font-semibold">{g.name}</b>
                  <span className="v-num text-ink2">{plural(g.rows.length, 'conexão', 'conexões')}, {Math.round((g.healthy / g.rows.length) * 100)}% sem problema{g.heavy ? `, ${plural(g.heavy, 'pesada', 'pesadas')}` : ''}</span>
                </p>
                <ul className="divide-y divide-line border-y border-line">
                  {g.rows.map((r) => {
                    const [dot, label] = health(r)
                    return (
                      <li key={r.userId} className="grid grid-cols-[minmax(0,1.2fr)_minmax(0,1.2fr)_minmax(0,1fr)] items-center gap-x-6 gap-y-1 py-2.5 text-sm max-md:grid-cols-1">
                        <div className="min-w-0"><p className="truncate font-medium">{r.name || 'Sem nome'}</p><p className="truncate text-ink2">{r.email}</p></div>
                        <div className="v-num text-ink2"><p>{nameOf(r.evolutionHost)}, conta {r.weight === 'heavy' ? 'pesada' : 'leve'}</p><p>{plural(r.contacts, 'contato', 'contatos')}, {num(r.msgs24h)} mensagens em 24 h</p></div>
                        <div><p className="flex items-center gap-2 font-medium"><Dot className={dot} />{label}</p><p className="v-num text-ink2">{r.lastWebhookAt ? `Última atividade ${ago(r.lastWebhookAt)}` : 'Sem atividade ainda'}</p></div>
                      </li>
                    )
                  })}
                </ul>
              </div>
            ))}
          </div>
        )}
      </section>

      <ConfirmModal
        isOpen={asking}
        onClose={() => !creating && setAsking(false)}
        onConfirm={create}
        loading={creating}
        variant="primary"
        title="Criar servidor?"
        message="Custa de US$ 15 a US$ 40 por mês e leva de 2 a 5 minutos. Depois de pronto, as próximas conexões de WhatsApp podem usá-lo."
        confirmLabel="Criar servidor"
        loadingLabel="Criando"
      />
    </>
  )
}
