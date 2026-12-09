import { useCallback, useEffect, useState } from 'react'
import { Bot, Check, ChevronDown, Copy, Eye, EyeOff, Lock, RefreshCw } from 'lucide-react'
import { Card } from '../common/Card.jsx'
import { Badge } from '../common/Badge.jsx'
import { Button } from '../common/Button.jsx'
import { Modal } from '../common/Modal.jsx'
import { Spinner } from '../common/Spinner.jsx'
import { getSdrPanel } from '../../services/api.js'

/**
 * Card + painel SOMENTE LEITURA do "SDR Vesto v2 (sistema)" na aba Agentes IA.
 * O backend só responde para o admin da VESTO OFICIAL; para os demais o card não aparece.
 * Nenhuma ação aqui altera o SDR.
 */

function formatDateTime(value) {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return String(value)
  return d.toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function originTone(origin) {
  const o = String(origin || '').toLowerCase()
  if (o.startsWith('env')) return 'border-amber-500/30 bg-amber-500/10 text-amber-200'
  if (o.startsWith('banco')) return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
  if (o.startsWith('arquivo')) return 'border-violet-500/30 bg-violet-500/10 text-violet-200'
  if (o.startsWith('servidor')) return 'border-brand-600 bg-brand-800 text-stone-300'
  return 'border-sky-500/30 bg-sky-500/10 text-sky-200'
}

function OriginChip({ origin }) {
  if (!origin) return null
  return (
    <span className={`inline-block max-w-full rounded-md border px-1.5 py-0.5 text-[10px] leading-4 break-words ${originTone(origin)}`}>
      origem: {origin}
    </span>
  )
}

function CopyButton({ text }) {
  const [done, setDone] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(String(text || ''))
      setDone(true)
      setTimeout(() => setDone(false), 1500)
    } catch {
      setDone(false)
    }
  }
  return (
    <button
      type="button"
      onClick={copy}
      className="inline-flex items-center gap-1 rounded-lg border border-brand-700 px-2 py-1 text-[11px] text-stone-300 transition hover:bg-white/5"
    >
      {done ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
      {done ? 'Copiado' : 'Copiar'}
    </button>
  )
}

function PhoneValue({ masked, full }) {
  const [show, setShow] = useState(false)
  const list = Array.isArray(masked) ? masked : [masked]
  const fullList = Array.isArray(full) ? full : [full]
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span className="font-mono text-sm text-stone-100">{(show ? fullList : list).join(' · ') || '—'}</span>
      <button
        type="button"
        onClick={() => setShow((v) => !v)}
        aria-label={show ? 'Ocultar número' : 'Mostrar número'}
        className="rounded-md p-1 text-stone-500 transition hover:bg-white/5 hover:text-stone-200"
      >
        {show ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
      </button>
    </span>
  )
}

function Timeline({ rows }) {
  return (
    <ol className="relative ml-2 space-y-3 border-l border-brand-700 pl-4">
      {rows.map((r) => (
        <li key={r.touch} className="relative">
          <span
            className={`absolute -left-[21px] top-1 h-2.5 w-2.5 rounded-full ${r.hot ? 'bg-accent-500' : 'bg-sky-400'}`}
            aria-hidden
          />
          <p className="text-sm text-stone-100">
            <span className="font-medium">Toque {r.touch}</span>
            <span className="text-stone-400"> · após {r.after}</span>
            {r.hot && <Badge variant="warning" className="ml-2">quente</Badge>}
          </p>
          {r.angle && <p className="text-xs text-stone-500">{r.angle}</p>}
        </li>
      ))}
    </ol>
  )
}

function FlowsTable({ rows }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead className="text-stone-500">
          <tr>
            <th className="py-1 pr-3 font-medium">Nome suprimido</th>
            <th className="py-1 font-medium">Fluxo no CRM</th>
          </tr>
        </thead>
        <tbody className="text-stone-200">
          {rows.map((r) => (
            <tr key={r.target} className="border-t border-brand-800">
              <td className="py-1.5 pr-3 font-mono">{r.target}</td>
              <td className="py-1.5">
                {r.found == null
                  ? '—'
                  : r.found.length === 0
                    ? <span className="text-stone-500">nenhum fluxo com esse nome</span>
                    : r.found.map((f) => (
                        <span key={f.name} className="mr-2 inline-flex items-center gap-1">
                          {f.name}
                          <Badge variant={f.enabled ? 'success' : 'muted'}>{f.enabled ? 'ativo' : 'pausado'}</Badge>
                        </span>
                      ))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function ItemValue({ item }) {
  if (item.kind === 'long') {
    return (
      <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-xl border border-brand-800 bg-brand-950/60 p-3 font-mono text-xs leading-5 text-stone-200">
        {item.value}
      </pre>
    )
  }
  if (item.kind === 'list') {
    return (
      <ul className="list-disc space-y-1 pl-5 text-sm text-stone-200">
        {(item.value || []).map((v, i) => (
          <li key={i} className="break-words">{v}</li>
        ))}
      </ul>
    )
  }
  if (item.kind === 'phone' || item.kind === 'phones') return <PhoneValue masked={item.value} full={item.reveal} />
  if (item.kind === 'timeline') return <Timeline rows={item.value || []} />
  if (item.kind === 'flows') return <FlowsTable rows={item.value || []} />
  if (item.kind === 'datetime') {
    return (
      <p className="text-sm text-stone-100">
        {item.datetime ? formatDateTime(item.datetime) : item.value}
        {item.suffix ? <span className="text-stone-400"> · {item.suffix}</span> : null}
      </p>
    )
  }
  return (
    <p className="break-words text-sm text-stone-100">
      {item.badge ? <Badge variant={item.badge}>{item.value}</Badge> : item.value}
    </p>
  )
}

function PanelItem({ item, stale }) {
  return (
    <div className="space-y-1.5 border-t border-brand-800/70 py-3 first:border-t-0 first:pt-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-medium uppercase tracking-wide text-stone-400">{item.label}</p>
        {item.copy && <CopyButton text={item.value} />}
      </div>
      <ItemValue item={item} />
      {item.note && <p className="text-xs text-stone-500">{item.note}</p>}
      {item.error && <p className="text-xs text-red-300">Não foi possível ler do banco: {item.error}</p>}
      {stale && (
        <p className="text-xs text-amber-300">
          Este resumo pode estar defasado: o trecho do código que ele descreve mudou.
        </p>
      )}
      <OriginChip origin={item.origin} />
    </div>
  )
}

function Section({ index, title, open, onToggle, children }) {
  return (
    <div className="rounded-xl border border-brand-800 bg-brand-900/40">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
      >
        <span className="text-sm font-medium text-stone-100">
          <span className="mr-2 text-stone-500">{index}.</span>
          {title}
        </span>
        <ChevronDown className={`h-4 w-4 shrink-0 text-stone-500 transition ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && <div className="border-t border-brand-800 px-4 py-3">{children}</div>}
    </div>
  )
}

function Stat({ label, value }) {
  return (
    <div className="rounded-xl border border-brand-800 bg-brand-950/40 px-3 py-2">
      <p className="text-lg font-semibold text-stone-100">{value ?? '—'}</p>
      <p className="text-[11px] text-stone-500">{label}</p>
    </div>
  )
}

function EventRows({ rows, empty }) {
  if (!rows?.length) return <p className="text-sm text-stone-500">{empty}</p>
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead className="text-stone-500">
          <tr>
            <th className="py-1 pr-3 font-medium">Quando</th>
            <th className="py-1 pr-3 font-medium">Evento</th>
            <th className="py-1 pr-3 font-medium">Conversa</th>
            <th className="py-1 font-medium">Detalhe</th>
          </tr>
        </thead>
        <tbody className="text-stone-200">
          {rows.map((r, i) => (
            <tr key={`${r.at}-${i}`} className="border-t border-brand-800 align-top">
              <td className="whitespace-nowrap py-1.5 pr-3 text-stone-400">{formatDateTime(r.at)}</td>
              <td className="py-1.5 pr-3 font-mono">{r.type}</td>
              <td className="py-1.5 pr-3">{r.name}</td>
              <td className="break-words py-1.5 text-stone-400">{r.detail || '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function ActivitySection({ activity }) {
  const c = activity?.conversations || {}
  const f = activity?.followUps || {}
  return (
    <div className="space-y-4">
      {activity?.loadErrors?.length > 0 && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          Parte da atividade não pôde ser lida: {activity.loadErrors.join(' · ')}
        </div>
      )}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        <Stat label="conversas com o SDR ativo" value={c.active} />
        <Stat label="conversas já atendidas" value={c.withState} />
        <Stat label="pausadas (24 h)" value={c.paused} />
        <Stat label="SDR desligado" value={c.disabled} />
        <Stat label="follow-ups agendados" value={f.pending} />
      </div>

      <div>
        <p className="mb-1 text-xs font-medium uppercase tracking-wide text-stone-400">
          Conversas em que o SDR está ativo (20 mais recentes)
        </p>
        {c.recent?.length ? (
          <ul className="space-y-1 text-sm text-stone-200">
            {c.recent.map((r) => (
              <li key={r.conversationId} className="flex flex-wrap items-center justify-between gap-2 border-t border-brand-800 py-1.5 first:border-t-0">
                <a href={`/dashboard/chat?c=${encodeURIComponent(r.conversationId)}`} className="text-sky-300 hover:underline">
                  {r.name}
                </a>
                <span className="text-xs text-stone-500">
                  modo {r.mode}{r.hasEvent ? ' · call agendada' : ''} · {formatDateTime(r.updatedAt)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-stone-500">Nenhuma conversa com o SDR ativo.</p>
        )}
      </div>

      <div>
        <p className="mb-1 text-xs font-medium uppercase tracking-wide text-stone-400">Próximos follow-ups</p>
        {f.next?.length ? (
          <ul className="space-y-1 text-sm text-stone-200">
            {f.next.map((r, i) => (
              <li key={`${r.conversationId}-${i}`} className="flex flex-wrap items-center justify-between gap-2 border-t border-brand-800 py-1.5 first:border-t-0">
                <span>
                  {r.name}
                  <span className="text-stone-500"> · toque {r.touch ?? '?'}</span>
                  {r.hot && <Badge variant="warning" className="ml-2">quente</Badge>}
                </span>
                <span className="text-xs text-stone-500">{formatDateTime(r.scheduledAt)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-stone-500">Nenhum follow-up agendado.</p>
        )}
      </div>

      <div>
        <p className="mb-1 text-xs font-medium uppercase tracking-wide text-stone-400">Últimos 20 eventos</p>
        <EventRows rows={activity?.events} empty="Nenhum evento registrado." />
      </div>

      <div>
        <p className="mb-1 text-xs font-medium uppercase tracking-wide text-stone-400">Últimos 20 erros</p>
        <EventRows rows={activity?.errors} empty="Nenhum erro registrado." />
      </div>
      <OriginChip origin="banco (CrmAiSdrState, CrmDelivery, CrmAiSdrEvent)" />
    </div>
  )
}

export function SdrSystemCard({ enabled }) {
  const [panel, setPanel] = useState(null)
  const [loading, setLoading] = useState(false)
  const [open, setOpen] = useState(false)
  const [openSections, setOpenSections] = useState({})

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const { data } = await getSdrPanel()
      setPanel(data && Array.isArray(data.sections) ? data : null)
    } catch {
      // 403 (não é o admin da VESTO OFICIAL) ou erro: o card simplesmente não aparece.
      setPanel(null)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (enabled) load()
  }, [enabled, load])

  if (!enabled || !panel) return null

  const staleIds = new Set((panel.staleSummaries || []).map((s) => s.id))
  const toggle = (id) => setOpenSections((prev) => ({ ...prev, [id]: !prev[id] }))
  const allIds = [...panel.sections.map((s) => s.id), 'atividade']
  const allOpen = allIds.every((id) => openSections[id])

  return (
    <>
      <Card>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="flex flex-wrap items-center gap-2 font-medium text-stone-100">
              <Bot className="h-4 w-4 text-accent-400" />
              <span>{panel.name} (sistema)</span>
              <Badge variant={panel.enabled ? 'success' : 'muted'}>{panel.enabled ? 'Ligado' : 'Desligado'}</Badge>
              <Badge>modo {panel.mode}</Badge>
              <Badge variant="muted">
                <Lock className="mr-1 h-3 w-3" /> somente leitura
              </Badge>
            </p>
            <p className="mt-1 text-xs text-stone-500">
              Agente implementado no código e configurado por variáveis de ambiente. Aqui você vê tudo o que ele usa hoje.
              {' '}Última atividade: {formatDateTime(panel.activity?.lastActivityAt)}.
            </p>
          </div>
          <Button className="w-full sm:w-auto" onClick={() => setOpen(true)}>
            Abrir
          </Button>
        </div>
      </Card>

      <Modal isOpen={open} onClose={() => setOpen(false)} title={`${panel.name} (sistema)`} size="xl">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-stone-500">
              Somente leitura. Nada nesta tela altera o SDR. Dados de {formatDateTime(panel.generatedAt)}.
            </p>
            <div className="flex gap-2">
              <Button
                variant="ghost"
                onClick={() => setOpenSections(allOpen ? {} : Object.fromEntries(allIds.map((id) => [id, true])))}
              >
                {allOpen ? 'Recolher tudo' : 'Expandir tudo'}
              </Button>
              <Button variant="ghost" onClick={load} disabled={loading}>
                {loading ? <Spinner /> : <RefreshCw className="h-4 w-4" />} Atualizar
              </Button>
            </div>
          </div>

          {panel.staleSummaries?.length > 0 && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              {panel.staleSummaries.length} resumo(s) desta tela podem estar defasados em relação ao código. Os itens afetados estão marcados.
            </div>
          )}

          {panel.sections.map((section, i) => (
            <Section
              key={section.id}
              index={i + 1}
              title={section.title}
              open={Boolean(openSections[section.id])}
              onToggle={() => toggle(section.id)}
            >
              {section.items.map((item) => (
                <PanelItem key={item.label} item={item} stale={item.mirror ? staleIds.has(item.mirror) : false} />
              ))}
            </Section>
          ))}

          <Section
            index={panel.sections.length + 1}
            title="Atividade"
            open={Boolean(openSections.atividade)}
            onToggle={() => toggle('atividade')}
          >
            <ActivitySection activity={panel.activity} />
          </Section>
        </div>
      </Modal>
    </>
  )
}
