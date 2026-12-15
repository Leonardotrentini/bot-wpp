import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, Bot, Check, ChevronDown, Copy, Eye, EyeOff, FlaskConical, GripVertical, History, Pause, Pencil, Play, Plus, RefreshCw, RotateCcw, Save, Trash2, X } from 'lucide-react'
import { Card } from '../common/Card.jsx'
import { Badge } from '../common/Badge.jsx'
import { Button } from '../common/Button.jsx'
import { Modal } from '../common/Modal.jsx'
import { Spinner } from '../common/Spinner.jsx'
import {
  discardSdrConfigDraft,
  getSdrConfigDraft,
  getSdrConfigVersions,
  getSdrPanel,
  publishSdrConfigDraft,
  restoreSdrConfig,
  saveSdrConfigDraft,
  setSdrPaused,
  testSdrConfig,
} from '../../services/api.js'
import { OffersEditor, offersAsText } from './OffersEditor.jsx'
import { SdrRulesEditor, rulesAsText } from './SdrRulesEditor.jsx'
import { AgentScenarios, VersionMetrics } from './AgentScenarios.jsx'
import { sdrScenarios } from '../../services/scenariosApi.js'

/**
 * Card + painel do "SDR Vesto v2 (sistema)" na aba Agentes IA.
 * O backend só responde para o admin da VESTO OFICIAL; para os demais o card não aparece.
 * Abrir e ler não altera nada. "Editar" grava num rascunho; só "Publicar" (com motivo) cria uma versão nova e
 * passa a valer. "Testar" simula a resposta sem enviar nada. "Pausar" segura tudo que o SDR envia sozinho.
 * Ligar/desligar e draft/auto continuam só no Railway.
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

const STRUCTURED = ['list', 'phones', 'touches', 'rules', 'offers']
const sameValue = (a, b) => {
  if (a === b) return true
  if ((a && typeof a === 'object') || (b && typeof b === 'object')) return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  if ((a == null || a === '') && (b == null || b === '')) return true
  return String(a ?? '').replace(/\r\n/g, '\n') === String(b ?? '').replace(/\r\n/g, '\n')
}

/** Texto de leitura de qualquer tipo de campo (usado no diff, no histórico e em "voltar ao padrão"). */
function asText(edit, v) {
  if (edit?.type === 'list' || edit?.type === 'phones') return (Array.isArray(v) ? v : []).join('\n')
  if (edit?.type === 'touches') {
    return (Array.isArray(v) ? v : [])
      .map((t, i) => `toque ${i + 1} · ${String(t.horas).replace('.', ',')} h · ${t.angulo}${t.ativo === false ? ' (desligado)' : ''}`)
      .join('\n')
  }
  if (edit?.type === 'rules') return rulesAsText(v)
  if (edit?.type === 'offers') return offersAsText(v)
  return displayValue(edit, v)
}

function displayValue(edit, v) {
  if (edit?.type === 'bool') return v ? 'ligado' : 'desligado'
  if (STRUCTURED.includes(edit?.type)) return `${Array.isArray(v) ? v.length : 0} itens`
  if (v == null || v === '') return edit?.type === 'moneyOrEmpty' ? 'desligado (vazio)' : '—'
  if (edit?.type === 'enum') return (edit.options || []).find((o) => o.value === v)?.label || String(v)
  if (edit?.type === 'hour') return `${String(v).padStart(2, '0')}h`
  if (edit?.type === 'money' || edit?.type === 'moneyOrEmpty') return `R$ ${Number(v).toLocaleString('pt-BR')}`
  return String(v)
}

/** Diff por linha (LCS). Devolve [{type:'same'|'add'|'del', text}]. */
function lineDiff(before, after) {
  const a = String(before ?? '').replace(/\r\n/g, '\n').split('\n')
  const b = String(after ?? '').replace(/\r\n/g, '\n').split('\n')
  const n = a.length
  const m = b.length
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  }
  const out = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ type: 'same', text: a[i] })
      i += 1
      j += 1
    } else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ type: 'del', text: a[i++] })
    else out.push({ type: 'add', text: b[j++] })
  }
  while (i < n) out.push({ type: 'del', text: a[i++] })
  while (j < m) out.push({ type: 'add', text: b[j++] })
  return out
}

function DiffView({ before: rawBefore, after: rawAfter, edit }) {
  const structured = STRUCTURED.includes(edit?.type)
  const before = structured ? asText(edit, rawBefore) : rawBefore
  const after = structured ? asText(edit, rawAfter) : rawAfter
  const long = structured || edit?.type === 'long' || String(before ?? '').includes('\n') || String(after ?? '').includes('\n')
  if (!long) {
    return (
      <p className="text-sm">
        <span className="rounded bg-red-500/15 px-1 text-red-200 line-through">{displayValue(edit, before)}</span>
        <span className="mx-2 text-stone-500">→</span>
        <span className="rounded bg-emerald-500/15 px-1 text-emerald-200">{displayValue(edit, after)}</span>
      </p>
    )
  }
  const rows = lineDiff(before, after)
  // Só mostra trechos alterados com 1 linha de contexto.
  const changed = (r) => Boolean(r) && r.type !== 'same'
  const keep = rows.map((r, idx) => changed(r) || changed(rows[idx - 1]) || changed(rows[idx + 1]))
  return (
    <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-xl border border-brand-800 bg-brand-950/60 p-2 font-mono text-[11px] leading-5">
      {rows.map((r, idx) =>
        keep[idx] ? (
          <div
            key={idx}
            className={r.type === 'add' ? 'bg-emerald-500/10 text-emerald-200' : r.type === 'del' ? 'bg-red-500/10 text-red-200' : 'text-stone-500'}
          >
            {r.type === 'add' ? '+ ' : r.type === 'del' ? '− ' : '  '}
            {r.text || ' '}
          </div>
        ) : idx > 0 && keep[idx - 1] ? (
          <div key={idx} className="text-stone-600">  …</div>
        ) : null,
      )}
    </pre>
  )
}

/** Move o item i para a posição j. */
function moveItem(arr, i, j) {
  if (j < 0 || j >= arr.length || i === j) return arr
  const out = [...arr]
  const [x] = out.splice(i, 1)
  out.splice(j, 0, x)
  return out
}

/** Lista editável: arrastar (ou ↑↓) para reordenar, adicionar e remover. */
function ListEditor({ value, onChange, phones, renderRow, newItem, inputCls }) {
  const rows = Array.isArray(value) ? value : []
  const [drag, setDrag] = useState(null)
  const btn = 'rounded p-1 text-stone-400 hover:bg-brand-800 hover:text-stone-100 disabled:opacity-30'
  return (
    <div className="space-y-1.5">
      {rows.map((row, i) => (
        <div
          key={i}
          draggable
          onDragStart={() => setDrag(i)}
          onDragOver={(e) => e.preventDefault()}
          onDrop={() => {
            if (drag != null) onChange(moveItem(rows, drag, i))
            setDrag(null)
          }}
          className={`flex items-start gap-1.5 rounded-lg ${drag === i ? 'opacity-50' : ''}`}
        >
          <GripVertical className="mt-2.5 h-4 w-4 shrink-0 cursor-grab text-stone-600" aria-hidden />
          <span className="mt-2 w-5 shrink-0 text-right text-[11px] text-stone-500">{i + 1}.</span>
          <div className="min-w-0 flex-1">
            {renderRow ? (
              renderRow(row, (next) => onChange(rows.map((r, k) => (k === i ? next : r))))
            ) : (
              <input
                type="text"
                inputMode={phones ? 'tel' : 'text'}
                value={row}
                onChange={(e) => onChange(rows.map((r, k) => (k === i ? e.target.value : r)))}
                className={inputCls}
              />
            )}
          </div>
          <button type="button" className={btn} disabled={i === 0} onClick={() => onChange(moveItem(rows, i, i - 1))} aria-label="subir">
            <ArrowUp className="h-3.5 w-3.5" />
          </button>
          <button type="button" className={btn} disabled={i === rows.length - 1} onClick={() => onChange(moveItem(rows, i, i + 1))} aria-label="descer">
            <ArrowDown className="h-3.5 w-3.5" />
          </button>
          <button type="button" className={btn} onClick={() => onChange(rows.filter((_r, k) => k !== i))} aria-label="remover">
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() => onChange([...rows, newItem()])}
        className="inline-flex items-center gap-1 rounded-lg border border-brand-700 px-2 py-1 text-xs text-stone-300 hover:bg-brand-800"
      >
        <Plus className="h-3.5 w-3.5" /> adicionar
      </button>
    </div>
  )
}

function FieldEditor({ item, value, onChange, rules }) {
  const edit = item.edit
  const missing = (edit.requires || []).filter((ph) => !String(value ?? '').includes(`{{${ph}}}`))
  const isDefault = sameValue(value, edit.defaultValue)
  const inputCls =
    'w-full rounded-xl border border-brand-700 bg-brand-950/60 px-3 py-2 text-sm text-stone-100 outline-none focus:border-accent-500/60'
  let control
  if (edit.type === 'bool') {
    control = (
      <button
        type="button"
        role="switch"
        aria-checked={Boolean(value)}
        onClick={() => onChange(!value)}
        className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs ${value ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200' : 'border-brand-700 bg-brand-950/60 text-stone-400'}`}
      >
        <span className={`h-2.5 w-2.5 rounded-full ${value ? 'bg-emerald-400' : 'bg-stone-600'}`} />
        {value ? 'ligado' : 'desligado'}
      </button>
    )
  } else if (edit.type === 'enum') {
    control = (
      <select value={value ?? ''} onChange={(e) => onChange(e.target.value)} className={`${inputCls} max-w-[320px]`}>
        {(edit.options || []).map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    )
  } else if (edit.type === 'rules') {
    control = <SdrRulesEditor value={value} onChange={onChange} stages={edit.stages || []} />
  } else if (edit.type === 'offers') {
    control = <OffersEditor value={value} onChange={onChange} rules={rules || edit.rules || []} modelo={edit.modelo || null} />
  } else if (edit.type === 'list' || edit.type === 'phones') {
    control = <ListEditor value={value} onChange={onChange} phones={edit.type === 'phones'} newItem={() => ''} inputCls={inputCls} />
  } else if (edit.type === 'touches') {
    control = (
      <ListEditor
        value={value}
        onChange={onChange}
        inputCls={inputCls}
        newItem={() => {
          const rows = Array.isArray(value) ? value : []
          const last = rows[rows.length - 1]
          return { horas: last ? Number(last.horas) * 2 : 2, angulo: '', ativo: true }
        }}
        renderRow={(row, set) => (
          <div className="flex flex-wrap items-center gap-1.5">
            <input
              type="text"
              inputMode="decimal"
              value={row.horas ?? ''}
              onChange={(e) => {
                const n = Number(e.target.value.replace(',', '.'))
                set({ ...row, horas: e.target.value.trim() === '' ? '' : Number.isFinite(n) ? n : e.target.value })
              }}
              className={`${inputCls} w-20`}
              aria-label="atraso em horas"
            />
            <span className="text-[11px] text-stone-500">h</span>
            <input
              type="text"
              value={row.angulo ?? ''}
              onChange={(e) => set({ ...row, angulo: e.target.value })}
              className={`${inputCls} min-w-[200px] flex-1`}
              aria-label="ângulo"
              placeholder="ângulo do toque"
            />
            <label className="inline-flex items-center gap-1 text-[11px] text-stone-400">
              <input type="checkbox" checked={row.ativo !== false} onChange={(e) => set({ ...row, ativo: e.target.checked })} />
              ligado
            </label>
          </div>
        )}
      />
    )
  } else if (edit.type === 'long') {
    const lines = String(value ?? '').split('\n').length
    control = (
      <textarea
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value)}
        rows={Math.min(22, Math.max(4, lines + 1))}
        className={`${inputCls} font-mono text-xs leading-5`}
      />
    )
  } else {
    const numeric = ['hour', 'number', 'int', 'money', 'moneyOrEmpty'].includes(edit.type)
    control = (
      <input
        type="text"
        inputMode={numeric ? 'decimal' : 'text'}
        value={value ?? ''}
        placeholder={edit.type === 'moneyOrEmpty' ? 'vazio = desligado' : ''}
        onChange={(e) => {
          const raw = e.target.value
          if (!numeric) return onChange(raw)
          if (raw.trim() === '') return onChange(edit.type === 'moneyOrEmpty' ? null : '')
          const n = Number(raw.replace(',', '.'))
          return onChange(Number.isFinite(n) ? n : raw)
        }}
        className={`${inputCls} ${numeric ? 'max-w-[220px]' : ''}`}
      />
    )
  }
  return (
    <div className="space-y-1">
      {control}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-stone-500">
        {edit.hint && <span>{edit.hint}</span>}
        {!isDefault && (
          <button type="button" className="text-sky-300 hover:underline" onClick={() => onChange(edit.defaultValue)}>
            voltar ao padrão ({edit.type === 'long' ? 'texto original' : STRUCTURED.includes(edit.type) ? 'lista original' : displayValue(edit, edit.defaultValue)})
          </button>
        )}
      </div>
      {missing.length > 0 && (
        <p className="text-xs text-red-300">Falta {missing.map((m) => `{{${m}}}`).join(', ')} — sem isso o SDR perde essa informação.</p>
      )}
    </div>
  )
}

const hasKey = (obj, key) => Object.prototype.hasOwnProperty.call(obj || {}, key)
/** O campo está igual nos dois rascunhos (o da tela e o salvo)? */
const sameDraftValue = (a, b, key) => hasKey(a, key) === hasKey(b, key) && (!hasKey(a, key) || sameValue(a[key], b[key]))

function PanelItem({ item, stale, editing, draft, saved, onDraft }) {
  const editable = editing && item.edit
  const changedHere = item.edit && hasKey(draft, item.edit.key)
  const unsaved = item.edit && editing && !sameDraftValue(draft, saved, item.edit.key)
  return (
    <div className={`space-y-1.5 border-t border-brand-800/70 py-3 first:border-t-0 first:pt-0 ${changedHere ? 'rounded-lg bg-accent-500/5' : ''}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-medium uppercase tracking-wide text-stone-400">
          {item.label}
          {item.edit && !editing && item.changed && <Badge variant="success" className="ml-2 normal-case">alterado no painel</Badge>}
          {unsaved ? (
            <Badge variant="warning" className="ml-2 normal-case">não salvo</Badge>
          ) : (
            changedHere && <Badge variant="warning" className="ml-2 normal-case">no rascunho</Badge>
          )}
        </p>
        {item.copy && !editable && <CopyButton text={item.value} />}
      </div>
      {editable ? (
        <FieldEditor
          item={item}
          value={changedHere ? draft[item.edit.key] : item.edit.value}
          onChange={(v) => onDraft(item.edit.key, v)}
          rules={draft?.['regras.passagem']}
        />
      ) : (
        <ItemValue item={item} />
      )}
      {item.note && <p className="text-xs text-stone-500">{item.note}</p>}
      {item.inactive && <p className="text-xs text-amber-300">{item.inactive}</p>}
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
          {c.blockedHidden ? ` · ${c.blockedHidden} com telefone bloqueado fora da lista` : ''}
        </p>
        {c.recent?.length ? (
          <ul className="space-y-1 text-sm text-stone-200">
            {c.recent.map((r) => (
              <li key={r.conversationId} className="flex flex-wrap items-center justify-between gap-2 border-t border-brand-800 py-1.5 first:border-t-0">
                <a href={`/dashboard/chat?c=${encodeURIComponent(r.conversationId)}`} className="text-sky-300 hover:underline">
                  {r.name}
                </a>
                {r.phone && <span className="text-xs text-stone-400">{r.phone}</span>}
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
                  {r.phone && <span className="text-stone-400"> · {r.phone}</span>}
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

function apiMessage(err, fallback) {
  const d = err?.response?.data
  if (d?.errors?.length) return d.errors.join(' · ')
  return d?.message || err?.message || fallback
}

function fieldIndex(panel) {
  const map = {}
  for (const s of panel?.sections || []) for (const it of s.items) if (it.edit) map[it.edit.key] = it
  return map
}

const inputClass =
  'w-full rounded-xl border border-brand-700 bg-brand-950/60 px-3 py-2 text-sm text-stone-100 outline-none focus:border-accent-500/60'

/** Antes/depois do rascunho e, com o motivo preenchido, a publicação. */
function PublishModal({ open, onClose, fields, onPublished }) {
  const [draft, setDraft] = useState(null)
  const [loading, setLoading] = useState(false)
  const [note, setNote] = useState('')
  const [acceptStale, setAcceptStale] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  // Sempre busca de novo: publica exatamente o que está sendo mostrado.
  const load = useCallback(async () => {
    setLoading(true)
    setAcceptStale(false)
    try {
      const { data } = await getSdrConfigDraft()
      setDraft(data)
    } catch (err) {
      setDraft(null)
      setError(apiMessage(err, 'Não foi possível carregar o rascunho.'))
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => {
    if (!open) return
    setNote('')
    setError(null)
    load()
  }, [open, load])

  const publish = async () => {
    setBusy(true)
    setError(null)
    try {
      const { data } = await publishSdrConfigDraft({
        rev: draft.rev,
        expectedVersion: draft.currentVersion,
        acceptStale,
        note,
      })
      onPublished(data)
    } catch (err) {
      setError(apiMessage(err, 'Não foi possível publicar.'))
      if (err?.response?.status === 409) await load()
    } finally {
      setBusy(false)
    }
  }

  const ready = draft?.exists && !loading && !draft.errors?.length
  const canPublish = ready && note.trim().length >= 3 && (!draft.stale || acceptStale)
  return (
    <Modal
      isOpen={open}
      onClose={busy ? () => {} : onClose}
      title="O que muda ao publicar"
      size="lg"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>Cancelar</Button>
          <Button onClick={publish} disabled={busy || !canPublish}>
            {busy ? <Spinner /> : <Check className="h-4 w-4" />} Publicar
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        {loading && <Spinner />}
        {error && <p className="text-sm text-red-300">{error}</p>}
        {!loading && draft && !draft.exists && <p className="text-sm text-stone-400">Não há rascunho.</p>}
        {!loading && draft?.exists && (
          <>
            <p className="text-xs text-stone-400">
              Comparação com a versão em vigor ({draft.currentVersion ? `v${draft.currentVersion}` : 'padrão do código'}). Depois de
              publicar, vale para as próximas respostas e follow-ups em até 20 segundos.
            </p>
            {draft.stale && (
              <div className="space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                <p>
                  Este rascunho começou na {draft.baseVersion ? `v${draft.baseVersion}` : 'configuração padrão'}, mas a versão em
                  vigor agora é a v{draft.currentVersion}. Só os campos abaixo mudam; o resto da v{draft.currentVersion} continua.
                </p>
                {draft.conflicts?.length > 0 && (
                  <p>
                    Estes campos também mudaram na versão em vigor e vão ser substituídos:{' '}
                    <strong>{draft.conflicts.map((x) => x.label).join(', ')}</strong>.
                  </p>
                )}
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={acceptStale} onChange={(e) => setAcceptStale(e.target.checked)} />
                  Conferi e quero publicar por cima da v{draft.currentVersion}
                </label>
              </div>
            )}
            {draft.errors?.length > 0 && (
              <p className="text-sm text-red-300">O rascunho não pode ser publicado assim: {draft.errors.join(' · ')}</p>
            )}
            {draft.warnings?.map((w) => (
              <p key={w} className="text-xs text-amber-300">
                Confira: {w}
              </p>
            ))}
            {draft.inactiveFields?.length > 0 && (
              <p className="text-xs text-amber-300">
                Sem efeito agora, mesmo publicado: {[...new Set(draft.inactiveFields.map((f) => f.label))].join(', ')}.
              </p>
            )}
            {draft.inactiveFields
              ?.filter((f) => ['ofertas.lista', 'regras.passagem'].includes(f.key))
              .map((f) => (
                <p key={f.reason} className="text-xs text-stone-400">
                  {f.reason}
                </p>
              ))}
            <AgentScenarios api={sdrScenarios} compact />
            {draft.changes.map((ch) => (
              <div key={ch.key} className="space-y-1">
                <p className="text-xs font-medium uppercase tracking-wide text-stone-400">{ch.label}</p>
                <DiffView before={ch.before} after={ch.after} edit={fields[ch.key]?.edit} />
              </div>
            ))}
            <label className="block space-y-1">
              <span className="text-xs text-stone-400">Motivo da publicação (obrigatório, fica no histórico)</span>
              <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} className={inputClass} />
            </label>
          </>
        )}
      </div>
    </Modal>
  )
}

function DiscardDraftModal({ open, onClose, count, onDiscarded }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  useEffect(() => {
    if (open) setError(null)
  }, [open])
  const discard = async () => {
    setBusy(true)
    setError(null)
    try {
      await discardSdrConfigDraft()
      onDiscarded()
    } catch (err) {
      setError(apiMessage(err, 'Não foi possível descartar.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      isOpen={open}
      onClose={busy ? () => {} : onClose}
      title="Descartar o rascunho?"
      size="sm"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>Cancelar</Button>
          <Button variant="danger" onClick={discard} disabled={busy}>{busy ? <Spinner /> : 'Descartar rascunho'}</Button>
        </div>
      }
    >
      <p className="text-sm text-stone-300">
        As {count} alteração(ões) do rascunho são apagadas e não dá para recuperar. O que está no ar não muda.
      </p>
      {error && <p className="mt-2 text-sm text-red-300">{error}</p>}
    </Modal>
  )
}

function PauseModal({ open, paused, onClose, onChanged }) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  useEffect(() => {
    if (!open) return
    setReason('')
    setError(null)
  }, [open])
  const confirm = async () => {
    setBusy(true)
    setError(null)
    try {
      await setSdrPaused(!paused, reason)
      onChanged(!paused)
    } catch (err) {
      setError(apiMessage(err, 'Não foi possível mudar a pausa.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      isOpen={open}
      onClose={busy ? () => {} : onClose}
      title={paused ? 'Retomar o SDR?' : 'Pausar o SDR agora?'}
      size="md"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>Cancelar</Button>
          <Button variant={paused ? 'primary' : 'danger'} onClick={confirm} disabled={busy}>
            {busy ? <Spinner /> : paused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
            {paused ? 'Retomar' : 'Pausar agora'}
          </Button>
        </div>
      }
    >
      <div className="space-y-3 text-sm text-stone-300">
        {paused ? (
          <p>
            O SDR volta a responder mensagens novas. Os follow-ups segurados voltam em até 15 minutos, com o mesmo espaçamento.
            Quem escreveu durante a pausa não recebe resposta automática: a lista fica no painel para alguém responder.
          </p>
        ) : (
          <>
            <p>
              Vale na hora, para todas as conversas. O SDR não responde, não manda follow-up nem a abertura fixa. Os fluxos
              antigos continuam desligados.
            </p>
            <p>
              Mensagens que uma pessoa envia continuam saindo, inclusive as que o SDR manda ao lead depois de uma resposta do Raul ou
              do Leo.
            </p>
            <label className="block space-y-1">
              <span className="text-xs text-stone-400">Motivo (opcional)</span>
              <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} className={inputClass} />
            </label>
          </>
        )}
        {error && <p className="text-red-300">{error}</p>}
      </div>
    </Modal>
  )
}

/** Estado da pausa e quem escreveu durante ela e continua sem resposta. */
function PauseNotice({ pause, onResume }) {
  const waiting = pause?.waiting || []
  if (!pause?.paused && !waiting.length) return null
  return (
    <div
      className={`space-y-2 rounded-xl border px-3 py-2 text-xs ${pause.paused ? 'border-red-500/40 bg-red-500/10 text-red-100' : 'border-amber-500/30 bg-amber-500/10 text-amber-200'}`}
    >
      {pause.paused && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p>
            <strong>SDR pausado</strong> desde {formatDateTime(pause.pausedAt)}
            {pause.pausedBy ? ` por ${pause.pausedBy}` : ''}
            {pause.reason ? ` (“${pause.reason}”)` : ''}. Nenhuma resposta ou follow-up automático está saindo.
          </p>
          <Button variant="outline" onClick={onResume}>
            <Play className="h-4 w-4" /> Retomar
          </Button>
        </div>
      )}
      {waiting.length > 0 && (
        <div>
          <p>{waiting.length} conversa(s) com mensagem recebida durante a pausa e ainda sem resposta:</p>
          <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
            {waiting.map((w) => (
              <li key={w.conversationId}>
                <a href={`/dashboard/chat?c=${encodeURIComponent(w.conversationId)}`} className="text-sky-300 hover:underline">
                  {w.name}
                </a>{' '}
                <span className="opacity-70">{formatDateTime(w.since)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {pause.waiting === null && <p>Não foi possível listar quem escreveu durante a pausa. Atualize o painel.</p>}
    </div>
  )
}

function HistoryModal({ open, onClose, fields, onRestored }) {
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [expanded, setExpanded] = useState({})
  const [confirm, setConfirm] = useState(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const { data: d } = await getSdrConfigVersions()
      setData(d)
    } catch (err) {
      setError(apiMessage(err, 'Não foi possível carregar o histórico.'))
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => {
    if (open) load()
  }, [open, load])

  const doRestore = async () => {
    setBusy(true)
    setError(null)
    try {
      await restoreSdrConfig(confirm)
      setConfirm(null)
      await load()
      onRestored?.()
    } catch (err) {
      setError(apiMessage(err, 'Não foi possível restaurar.'))
      setConfirm(null)
    } finally {
      setBusy(false)
    }
  }

  const versions = data?.versions || []
  return (
    <Modal isOpen={open} onClose={onClose} title="Histórico da configuração do SDR" size="lg">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-stone-400">
            Versão em vigor:{' '}
            <span className="text-stone-100">{data?.current ? `v${data.current}` : 'padrão do código (nenhuma versão salva)'}</span>
          </p>
          {data?.current > 0 && (
            <Button variant="outline" onClick={() => setConfirm(0)} disabled={busy}>
              <RotateCcw className="h-4 w-4" /> Voltar ao padrão do código
            </Button>
          )}
        </div>
        {loading && <Spinner />}
        {error && <p className="text-sm text-red-300">{error}</p>}
        {open && <VersionMetrics key={data?.current ?? 0} api={sdrScenarios} />}
        {!loading && !versions.length && <p className="text-sm text-stone-500">Nenhuma alteração salva ainda.</p>}
        {versions.map((v) => (
          <div key={v.version} className="rounded-xl border border-brand-800 bg-brand-950/40 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-stone-100">
                <span className="font-medium">v{v.version}</span>
                {v.version === data?.current && <Badge variant="success" className="ml-2">em vigor</Badge>}
                <span className="text-stone-400"> · {v.by} · {formatDateTime(v.at)}</span>
              </p>
              <div className="flex gap-2">
                <Button variant="ghost" onClick={() => setExpanded((p) => ({ ...p, [v.version]: !p[v.version] }))}>
                  {expanded[v.version] ? 'Ocultar' : `Ver ${v.changes.length} alteração(ões)`}
                </Button>
                {v.version !== data?.current && (
                  <Button variant="outline" onClick={() => setConfirm(v.version)} disabled={busy}>
                    <RotateCcw className="h-4 w-4" /> Restaurar
                  </Button>
                )}
              </div>
            </div>
            {v.note && <p className="mt-1 text-xs text-stone-400">“{v.note}”</p>}
            {expanded[v.version] && (
              <div className="mt-2 space-y-2">
                {v.changes.map((c) => (
                  <div key={c.key} className="space-y-1">
                    <p className="text-xs font-medium uppercase tracking-wide text-stone-400">{c.label}</p>
                    <DiffView before={c.before} after={c.after} edit={fields[c.key]?.edit} />
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
      <Modal
        isOpen={confirm != null}
        onClose={() => setConfirm(null)}
        title={confirm === 0 ? 'Voltar ao padrão do código?' : `Restaurar a v${confirm}?`}
        size="sm"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirm(null)} disabled={busy}>Cancelar</Button>
            <Button onClick={doRestore} disabled={busy}>{busy ? <Spinner /> : 'Restaurar'}</Button>
          </div>
        }
      >
        <p className="text-sm text-stone-300">
          Cria uma versão nova com o conteúdo {confirm === 0 ? 'padrão do código' : `da v${confirm}`} e passa a valer em até 20 segundos. Nada do histórico é apagado, e o rascunho, se houver, continua guardado.
        </p>
      </Modal>
    </Modal>
  )
}

function buildPresets(fields) {
  const v = (k) => fields[k]?.edit?.value || ''
  const opening = [
    { from: 'lead', text: 'Oi! Vi o anúncio de vocês' },
    { from: 'sdr', text: v('mensagens.msg01') },
    { from: 'sdr', text: v('mensagens.msg02') },
    { from: 'lead', text: 'Carla, @carlamodasoficial' },
    { from: 'sdr', text: v('mensagens.msg03') },
    { from: 'sdr', text: v('mensagens.pergunta1') },
    { from: 'lead', text: 'Mais no atacado, temos fábrica própria aqui em Goiânia' },
    { from: 'sdr', text: 'Show! E hoje, quanto a marca fatura por mês, mais ou menos?' },
  ]
  const make = (label, revenueText) => ({ label, messages: [...opening, { from: 'lead', text: revenueText }] })
  return [
    make('8 mil', 'Faturamos uns 8 mil por mês'),
    make('20 mil', 'Faturamos uns 20 mil por mês'),
    make('60 mil', 'Faturamos uns 60 mil por mês'),
    make('40 a 60 mil', 'Entre 40 a 60 mil por mês'),
  ]
}

const toText = (msgs) => msgs.map((m) => `${m.from === 'sdr' ? 'sdr' : 'lead'}: ${m.text.replace(/\n/g, '\\n')}`).join('\n')
const fromText = (txt) =>
  String(txt || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const m = l.match(/^(lead|sdr)\s*:\s*(.*)$/i)
      return m ? { from: m[1].toLowerCase(), text: m[2].replace(/\\n/g, '\n') } : { from: 'lead', text: l }
    })

function TestModal({ open, onClose, fields, draft }) {
  const presets = useMemo(() => buildPresets(fields), [fields])
  const [conv, setConv] = useState('')
  const [useDraft, setUseDraft] = useState(true)
  const [result, setResult] = useState(null)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState(null)
  const hasDraft = Object.keys(draft || {}).length > 0
  useEffect(() => {
    if (open && !conv) setConv(toText(presets[1].messages))
  }, [open, conv, presets])

  const run = async () => {
    setRunning(true)
    setError(null)
    setResult(null)
    try {
      const { data } = await testSdrConfig({
        messages: fromText(conv),
        changes: hasDraft && useDraft ? draft : null,
        leadName: 'Carla',
      })
      setResult(data)
    } catch (err) {
      setError(apiMessage(err, 'A simulação falhou.'))
    } finally {
      setRunning(false)
    }
  }

  return (
    <Modal isOpen={open} onClose={onClose} title={hasDraft ? 'Testar rascunho do SDR (simulação, nada é enviado)' : 'Testar o SDR (simulação, nada é enviado)'} size="xl">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-stone-400">Lead que fatura:</span>
          {presets.map((p) => (
            <Button key={p.label} variant="outline" onClick={() => setConv(toText(p.messages))}>
              {p.label}
            </Button>
          ))}
        </div>
        <label className="block space-y-1">
          <span className="text-xs text-stone-400">
            Conversa (uma mensagem por linha, começando com “lead:” ou “sdr:”). O SDR responde à última.
          </span>
          <textarea
            value={conv}
            onChange={(e) => setConv(e.target.value)}
            rows={10}
            className="w-full rounded-xl border border-brand-700 bg-brand-950/60 px-3 py-2 font-mono text-xs leading-5 text-stone-100 outline-none focus:border-accent-500/60"
          />
        </label>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className={`flex items-center gap-2 text-xs ${hasDraft ? 'text-stone-300' : 'text-stone-600'}`}>
            <input
              type="checkbox"
              checked={hasDraft && useDraft}
              disabled={!hasDraft}
              onChange={(e) => setUseDraft(e.target.checked)}
            />
            Testar com o rascunho ({Object.keys(draft || {}).length} alteração(ões), incluindo as não salvas)
          </label>
          <Button onClick={run} disabled={running}>
            {running ? <Spinner /> : <FlaskConical className="h-4 w-4" />} {running ? 'Simulando…' : 'Testar'}
          </Button>
        </div>
        {error && <p className="text-sm text-red-300">{error}</p>}
        {result && (
          <div className="space-y-3 rounded-xl border border-brand-800 bg-brand-950/40 p-3">
            <p className="text-xs text-emerald-300">Simulação · nada foi enviado nem gravado.</p>
            <div className="space-y-2">
              {(result.balloons || []).length ? (
                result.balloons.map((b, i) => (
                  <div
                    key={i}
                    className="ml-auto max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-tr-sm bg-emerald-900/40 px-3 py-2 text-sm text-stone-100"
                  >
                    {b}
                  </div>
                ))
              ) : (
                <p className="text-sm text-stone-400">Sem mensagem ao lead{result.reason ? ` (${result.reason})` : ''}.</p>
              )}
            </div>
            {result.actions?.length > 0 && (
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-stone-400">O SDR também faria</p>
                <ul className="list-disc pl-5 text-sm text-stone-200">
                  {result.actions.map((a, i) => (
                    <li key={i} className="whitespace-pre-wrap">{a.what}</li>
                  ))}
                </ul>
              </div>
            )}
            <p className="text-xs text-stone-500">
              {result.revenue
                ? `Faturamento lido: R$ ${Number(result.revenue.valor).toLocaleString('pt-BR')}${result.revenue.faixa ? ` (faixa “${result.revenue.faixa}”)` : ''} · `
                : ''}
              {result.handoff ? 'passa para humano · ' : ''}
              {result.openingPhase ? `abertura fixa ${result.openingPhase} · ` : ''}
              modelo {result.model || '—'}
              {result.costUsd != null ? ` · US$ ${Number(result.costUsd).toFixed(4)}` : ''}
              {result.usedDraft ? ' · com o rascunho' : ' · com a configuração em vigor'}
            </p>
          </div>
        )}
      </div>
    </Modal>
  )
}

export function SdrSystemCard({ enabled }) {
  const [panel, setPanel] = useState(null)
  const [loading, setLoading] = useState(false)
  const [open, setOpen] = useState(false)
  const [openSections, setOpenSections] = useState({})
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState({})
  const [publishOpen, setPublishOpen] = useState(false)
  const [discardOpen, setDiscardOpen] = useState(false)
  const [pauseOpen, setPauseOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState(null)
  const [flash, setFlash] = useState(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [testOpen, setTestOpen] = useState(false)
  const [scenariosOpen, setScenariosOpen] = useState(false)
  const [loadError, setLoadError] = useState(null)
  const [forbidden, setForbidden] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const { data } = await getSdrPanel()
      setPanel(data && Array.isArray(data.sections) ? data : null)
      setLoadError(null)
      setForbidden(false)
    } catch (err) {
      // 403/404 = não é o admin da VESTO OFICIAL: o card não aparece.
      // Qualquer outro erro (lentidão, timeout): o card continua na tela com "tentar de novo".
      const status = err?.response?.status
      if (status === 403 || status === 404) {
        setForbidden(true)
        setPanel(null)
      } else {
        setLoadError(err?.code === 'ECONNABORTED' ? 'O painel demorou para responder.' : apiMessage(err, 'Não foi possível carregar o painel.'))
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (enabled) load()
  }, [enabled, load])

  const fields = useMemo(() => fieldIndex(panel), [panel])
  /** Rascunho salvo no servidor: { campo: valor }. */
  const saved = useMemo(
    () => (panel?.draft?.exists ? Object.fromEntries(panel.draft.changes.map((ch) => [ch.key, ch.after])) : {}),
    [panel],
  )

  if (!enabled || forbidden) return null
  if (!panel) {
    return (
      <Card>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="flex flex-wrap items-center gap-2 font-medium text-stone-100">
              <Bot className="h-4 w-4 text-accent-400" />
              <span>SDR Vesto v2 (sistema)</span>
            </p>
            <p className="mt-1 text-xs text-stone-500">
              {loading || !loadError ? 'Carregando o painel do SDR…' : `${loadError} O SDR continua funcionando normalmente.`}
            </p>
          </div>
          <Button className="w-full sm:w-auto" variant="outline" onClick={load} disabled={loading}>
            {loading ? 'Carregando…' : 'Tentar de novo'}
          </Button>
        </div>
      </Card>
    )
  }

  const staleIds = new Set((panel.staleSummaries || []).map((s) => s.id))
  const toggle = (id) => setOpenSections((prev) => ({ ...prev, [id]: !prev[id] }))
  const allIds = [...panel.sections.map((s) => s.id), 'atividade']
  const allOpen = allIds.every((id) => openSections[id])
  const savedCount = Object.keys(saved).length
  const unsavedKeys = editing
    ? [...new Set([...Object.keys(draft), ...Object.keys(saved)])].filter((k) => !sameDraftValue(draft, saved, k))
    : []
  const unsavedCount = unsavedKeys.length

  const onDraft = (key, value) =>
    setDraft((prev) => {
      const next = { ...prev }
      if (sameValue(value, fields[key]?.edit?.value)) delete next[key]
      else next[key] = value
      return next
    })

  const startEditing = () => {
    setFlash(null)
    setSaveError(null)
    setDraft({ ...saved })
    setEditing(true)
  }

  const stopEditing = () => {
    if (unsavedCount && !window.confirm('Sair sem salvar as últimas alterações? O rascunho já salvo continua guardado.')) return false
    setEditing(false)
    setDraft({})
    setSaveError(null)
    return true
  }

  const closePanel = () => {
    if (stopEditing()) setOpen(false)
  }

  const saveDraft = async () => {
    setSaving(true)
    setSaveError(null)
    try {
      const changes = Object.fromEntries(unsavedKeys.filter((k) => hasKey(draft, k)).map((k) => [k, draft[k]]))
      const { data } = await saveSdrConfigDraft(changes, unsavedKeys.filter((k) => !hasKey(draft, k)))
      setPanel((prev) => ({ ...prev, draft: data }))
      setEditing(false)
      setDraft({})
      setFlash(data?.exists ? 'Rascunho salvo. O atendimento continua na versão em vigor até você publicar.' : 'O rascunho ficou igual à versão em vigor e foi removido.')
    } catch (err) {
      setSaveError(apiMessage(err, 'Não foi possível salvar o rascunho.'))
    } finally {
      setSaving(false)
    }
  }

  const onPublished = async (data) => {
    setPublishOpen(false)
    setFlash(
      `Versão v${data?.version} publicada (${data?.changes?.length || 0} alteração(ões)). Vale em até 20 segundos.${data?.inactiveFields?.length ? ` Publicado, mas sem efeito agora: ${data.inactiveFields.map((f) => f.label).join(', ')}.` : ''}`,
    )
    await load()
  }

  const onDiscarded = async () => {
    setDiscardOpen(false)
    setFlash('Rascunho descartado. O que está no ar não mudou.')
    await load()
  }

  const onPauseChanged = async (paused) => {
    setPauseOpen(false)
    setPanel((prev) => ({ ...prev, pause: { ...prev.pause, paused, pausedAt: paused ? new Date().toISOString() : prev.pause?.pausedAt } }))
    await load()
  }

  const paused = Boolean(panel.pause?.paused)
  const footer = editing ? (
    <div className="flex w-full flex-wrap items-center justify-between gap-2">
      <p className={`text-xs ${saveError ? 'text-red-300' : 'text-stone-400'}`}>
        {saveError || (unsavedCount ? `${unsavedCount} alteração(ões) não salva(s)` : 'Altere os campos e salve no rascunho.')}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="ghost" onClick={stopEditing} disabled={saving}>
          <X className="h-4 w-4" /> {unsavedCount ? 'Sair sem salvar' : 'Sair da edição'}
        </Button>
        <Button variant="outline" onClick={() => setTestOpen(true)}>
          <FlaskConical className="h-4 w-4" /> Testar rascunho
        </Button>
        <Button onClick={saveDraft} disabled={!unsavedCount || saving}>
          {saving ? <Spinner /> : <Save className="h-4 w-4" />} Salvar rascunho
        </Button>
      </div>
    </div>
  ) : null

  const configLine = panel.config?.version
    ? `Configuração v${panel.config.version} (${panel.config.changedFields} campo(s) diferente(s) do padrão)`
    : 'Configuração padrão do código'

  return (
    <>
      <Card>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="flex flex-wrap items-center gap-2 font-medium text-stone-100">
              <Bot className="h-4 w-4 text-accent-400" />
              <span>{panel.name} (sistema)</span>
              <Badge variant={!panel.enabled ? 'muted' : paused ? 'warning' : 'success'}>
                {!panel.enabled ? 'Desligado' : paused ? 'Pausado' : 'Ligado'}
              </Badge>
              <Badge>modo {panel.mode}</Badge>
              <Badge variant="muted">{panel.config?.version ? `config v${panel.config.version}` : 'config padrão'}</Badge>
              {savedCount > 0 && <Badge variant="warning">rascunho com {savedCount} alteração(ões)</Badge>}
            </p>
            <p className="mt-1 text-xs text-stone-500">
              Agente implementado no código. Textos, preços, horários e cadência são editáveis aqui, em rascunho;
              ligar/desligar e draft/auto ficam no Railway. Última atividade: {formatDateTime(panel.activity?.lastActivityAt)}.
            </p>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button className="w-full sm:w-auto" variant={paused ? 'outline' : 'danger'} onClick={() => setPauseOpen(true)}>
              {paused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />} {paused ? 'Retomar' : 'Pausar'}
            </Button>
            <Button className="w-full sm:w-auto" onClick={() => setOpen(true)}>
              Abrir
            </Button>
          </div>
        </div>
      </Card>

      <Modal isOpen={open} onClose={closePanel} title={`${panel.name} (sistema)`} size="xl" footer={footer}>
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-stone-500">
              {editing
                ? 'Editando o rascunho. Nada muda no atendimento até você publicar.'
                : `${configLine}. Dados de ${formatDateTime(panel.generatedAt)}.`}
            </p>
            <div className="flex flex-wrap gap-2">
              {!editing && (
                <Button variant="outline" onClick={startEditing}>
                  <Pencil className="h-4 w-4" /> {savedCount ? 'Editar rascunho' : 'Editar'}
                </Button>
              )}
              {!editing && (
                <Button variant="ghost" onClick={() => setTestOpen(true)}>
                  <FlaskConical className="h-4 w-4" /> {savedCount ? 'Testar rascunho' : 'Testar'}
                </Button>
              )}
              {!editing && (
                <Button variant="ghost" onClick={() => setScenariosOpen(true)}>
                  <Check className="h-4 w-4" /> Cenários
                </Button>
              )}
              <Button variant="ghost" onClick={() => setHistoryOpen(true)}>
                <History className="h-4 w-4" /> Histórico
              </Button>
              <Button
                variant="ghost"
                onClick={() => setOpenSections(allOpen ? {} : Object.fromEntries(allIds.map((id) => [id, true])))}
              >
                {allOpen ? 'Recolher tudo' : 'Expandir tudo'}
              </Button>
              {!editing && (
                <Button variant="ghost" onClick={load} disabled={loading}>
                  {loading ? <Spinner /> : <RefreshCw className="h-4 w-4" />} Atualizar
                </Button>
              )}
            </div>
          </div>

          {flash && (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
              {flash}
            </div>
          )}
          <PauseNotice pause={panel.pause} onResume={() => setPauseOpen(true)} />
          {panel.draft === null && (
            <p className="text-xs text-red-300">Não foi possível ler o rascunho. Clique em Atualizar antes de editar.</p>
          )}
          {!editing && savedCount > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-accent-500/30 bg-accent-500/10 px-3 py-2 text-xs text-stone-200">
              {panel.draft.warnings?.length > 0 && (
                <ul className="w-full space-y-1 text-amber-200">
                  {panel.draft.warnings.map((w) => (
                    <li key={w}>Atenção: {w}</li>
                  ))}
                </ul>
              )}
              <p>
                <strong>Rascunho com {savedCount} alteração(ões)</strong>, por {panel.draft.updatedBy}
                {panel.draft.channel === 'mcp' ? ' (via conector MCP)' : ''} em {formatDateTime(panel.draft.updatedAt)}. Ainda não vale no
                atendimento.
                {panel.draft.stale && ` Começou na ${panel.draft.baseVersion ? `v${panel.draft.baseVersion}` : 'configuração padrão'}, que já não é a versão em vigor.`}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button variant="ghost" onClick={() => setDiscardOpen(true)}>
                  <Trash2 className="h-4 w-4" /> Descartar
                </Button>
                <Button onClick={() => setPublishOpen(true)}>
                  <Check className="h-4 w-4" /> Comparar e publicar
                </Button>
              </div>
            </div>
          )}
          {panel.staleSummaries?.length > 0 && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              {panel.staleSummaries.length} resumo(s) desta tela podem estar defasados em relação ao código. Os itens
              afetados estão marcados.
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
                <PanelItem
                  key={item.label}
                  item={item}
                  stale={item.mirror ? staleIds.has(item.mirror) : false}
                  editing={editing}
                  draft={editing ? draft : saved}
                  saved={saved}
                  onDraft={onDraft}
                />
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

      <PublishModal open={publishOpen} onClose={() => setPublishOpen(false)} fields={fields} onPublished={onPublished} />
      <DiscardDraftModal open={discardOpen} onClose={() => setDiscardOpen(false)} count={savedCount} onDiscarded={onDiscarded} />
      <PauseModal open={pauseOpen} paused={paused} onClose={() => setPauseOpen(false)} onChanged={onPauseChanged} />
      <HistoryModal open={historyOpen} onClose={() => setHistoryOpen(false)} fields={fields} onRestored={load} />
      <Modal isOpen={scenariosOpen} onClose={() => setScenariosOpen(false)} title="Cenários de teste do SDR" size="xl">
        {scenariosOpen && <AgentScenarios api={sdrScenarios} />}
      </Modal>
      <TestModal open={testOpen} onClose={() => setTestOpen(false)} fields={fields} draft={editing ? draft : saved} />
    </>
  )
}
