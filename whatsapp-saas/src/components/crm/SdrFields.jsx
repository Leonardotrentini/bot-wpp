// Campos do atendimento do sistema: leitura e edição, com as mesmas regras de valor de sempre.
import { useEffect, useState } from 'react'
import { ArrowDown, ArrowUp, Check, Copy, Eye, EyeOff, Plus, Trash2 } from 'lucide-react'
import { Badge } from '../common/Badge.jsx'
import { Button, IconButton } from '../common/Button.jsx'
import { dayTime } from '../../lib/relativeTime.js'
import { OffersEditor } from './OffersEditor.jsx'
import { SdrCampaignsEditor } from './SdrCampaignsEditor.jsx'
import { SdrRulesEditor } from './SdrRulesEditor.jsx'
import { Callout, Field, Grid, ListEditor, SelectInput, Switch, TextArea, TextInput } from './agentsV2/ui.jsx'
import { displayValue, hasKey, originText, plain, plainValue, sameDraftValue, sameValue, STRUCTURED } from './sdrText.js'

function CopyButton({ text, label }) {
  const [done, setDone] = useState(false)
  useEffect(() => {
    if (!done) return undefined
    const t = setTimeout(() => setDone(false), 1500)
    return () => clearTimeout(t)
  }, [done])
  const copy = () =>
    navigator.clipboard
      .writeText(String(text || ''))
      .then(() => setDone(true))
      .catch(() => setDone(false))
  return <IconButton icon={done ? Check : Copy} size={18} label={done ? 'Copiado' : `Copiar ${label}`} onClick={copy} />
}

function PhoneValue({ masked, full }) {
  const [show, setShow] = useState(false)
  const list = [show ? full : masked].flat().filter(Boolean)
  if (!list.length) return <p className="text-sm text-ink3">Nenhum</p>
  return (
    <span className="flex flex-wrap items-center gap-1">
      <span className="v-num text-sm text-ink">{list.join(', ')}</span>
      <IconButton icon={show ? EyeOff : Eye} size={18} label={show ? 'Ocultar número' : 'Mostrar número'} onClick={() => setShow((v) => !v)} />
    </span>
  )
}

function ItemValue({ item }) {
  if (item.kind === 'long') return <p className="vg-scrollbar max-h-80 max-w-[68ch] overflow-auto whitespace-pre-wrap break-words text-sm leading-[21px] text-ink">{item.value}</p>
  if (item.kind === 'list') {
    if (!item.value?.length) return <p className="text-sm text-ink3">Vazio</p>
    return (
      <ul className="max-w-[68ch] list-disc space-y-1 pl-5 text-sm text-ink">
        {item.value.map((v, i) => (
          <li key={i} className="break-words">
            {plainValue(item, v)}
          </li>
        ))}
      </ul>
    )
  }
  if (item.kind === 'phone' || item.kind === 'phones') return <PhoneValue masked={item.value} full={item.reveal} />
  if (item.kind === 'timeline') {
    return (
      <ol className="space-y-2">
        {(item.value || []).map((r) => (
          <li key={r.touch} className="flex gap-3 text-sm text-ink">
            <span className="v-num w-16 shrink-0 text-ink2">{r.after}</span>
            <span className="min-w-0">
              {r.angle || `Mensagem ${r.touch}`}
              {r.hot && <Badge className="ml-2">Cliente quente</Badge>}
            </span>
          </li>
        ))}
      </ol>
    )
  }
  if (item.kind === 'flows') {
    return (
      <ul className="divide-y divide-line border-y border-line">
        {(item.value || []).map((r) => (
          <li key={r.target} className="py-2 text-sm">
            <p className="text-ink">{r.target}</p>
            <p className="text-xs text-ink2">
              {r.found == null ? 'Não deu para conferir em Fluxos.' : !r.found.length ? 'Nenhum fluxo com esse nome.' : r.found.map((f) => `${f.name}: ${f.enabled ? 'ativo' : 'pausado'}`).join(', ')}
            </p>
          </li>
        ))}
      </ul>
    )
  }
  if (item.kind === 'datetime') {
    return (
      <p className="text-sm text-ink">
        {item.datetime ? dayTime(item.datetime) : item.value}
        {item.suffix ? <span className="text-ink2"> {item.suffix}</span> : null}
      </p>
    )
  }
  return <p className="max-w-[68ch] break-words text-sm text-ink">{item.value === '—' ? 'Vazio' : plainValue(item, item.value)}</p>
}

/** Número digitado em texto: aceita vírgula e só vira número quando dá. */
function NumericInput({ value, onChange, emptyValue, placeholder, ariaLabel, className = 'max-w-[220px]' }) {
  const [text, setText] = useState(null)
  const parse = (raw) => {
    if (raw.trim() === '') return emptyValue
    const n = Number(raw.replace(',', '.'))
    return Number.isFinite(n) ? n : raw
  }
  const shown = text != null && sameValue(parse(text), value) ? text : String(value ?? '').replace('.', ',')
  return (
    <TextInput
      inputMode="decimal"
      value={shown}
      placeholder={placeholder}
      ariaLabel={ariaLabel}
      className={className}
      onChange={(raw) => {
        setText(raw)
        onChange(parse(raw))
      }}
    />
  )
}

/** Lista de textos em ordem: cada linha edita, sobe, desce e sai. */
function TextList({ value, onChange, phones }) {
  const rows = Array.isArray(value) ? value : []
  const swap = (i, j) => onChange(rows.map((x, k) => (k === i ? rows[j] : k === j ? rows[i] : x)))
  return (
    <div className="space-y-2">
      {rows.map((row, i) => (
        <div key={i} className="flex items-center gap-1">
          <div className="min-w-0 flex-1">
            <TextInput ariaLabel={`Item ${i + 1}`} inputMode={phones ? 'tel' : 'text'} value={row} onChange={(v) => onChange(rows.map((r, k) => (k === i ? v : r)))} />
          </div>
          <IconButton icon={ArrowUp} size={18} label={`Subir item ${i + 1}`} disabled={i === 0} onClick={() => swap(i, i - 1)} />
          <IconButton icon={ArrowDown} size={18} label={`Descer item ${i + 1}`} disabled={i === rows.length - 1} onClick={() => swap(i, i + 1)} />
          <IconButton icon={Trash2} size={18} label={`Remover item ${i + 1}`} onClick={() => onChange(rows.filter((_r, k) => k !== i))} />
        </div>
      ))}
      <Button size="sm" variant="secondary" onClick={() => onChange([...rows, ''])}>
        <Plus size={16} strokeWidth={1.6} aria-hidden /> {phones ? 'Telefone' : 'Item'}
      </Button>
    </div>
  )
}

function Touches({ value, onChange }) {
  const rows = Array.isArray(value) ? value : []
  return (
    <ListEditor
      items={rows}
      onChange={onChange}
      sortable
      addLabel="Mensagem"
      newItem={(l) => ({ horas: l.length ? Number(l.at(-1).horas) * 2 : 2, angulo: '', ativo: true })}
      itemTitle={(_t, i) => `Mensagem ${i + 1}`}
      renderItem={(t, patch) => (
        <>
          <Grid>
            <Field label="Depois de quantas horas">
              <NumericInput value={t.horas} onChange={(v) => patch({ horas: v })} emptyValue="" />
            </Field>
            <Field label="O que dizer">
              <TextInput value={t.angulo} onChange={(v) => patch({ angulo: v })} />
            </Field>
          </Grid>
          <Switch label="Ligada" checked={t.ativo !== false} onChange={(v) => patch({ ativo: v })} />
        </>
      )}
    />
  )
}

function FieldEditor({ item, value, onChange, rules }) {
  const { edit } = item
  const missing = (edit.requires || []).filter((ph) => !String(value ?? '').includes(`{{${ph}}}`))
  const isDefault = sameValue(value, edit.defaultValue)
  const label = plain(item.label)
  let control
  if (edit.type === 'bool') control = <Switch checked={Boolean(value)} onChange={onChange} label={value ? 'Ligado' : 'Desligado'} />
  else if (edit.type === 'enum') control = <SelectInput value={value} onChange={(v) => onChange(v ?? '')} options={(edit.options || []).map((o) => ({ value: o.value, label: plain(o.label) }))} />
  else if (edit.type === 'rules') control = <SdrRulesEditor value={value} onChange={onChange} stages={edit.stages || []} />
  else if (edit.type === 'campaigns') control = <SdrCampaignsEditor value={value} onChange={onChange} stages={edit.stages || []} />
  else if (edit.type === 'offers') control = <OffersEditor value={value} onChange={onChange} rules={rules || edit.rules || []} modelo={edit.modelo || null} />
  else if (edit.type === 'list' || edit.type === 'phones') control = <TextList value={value} onChange={onChange} phones={edit.type === 'phones'} />
  else if (edit.type === 'touches') control = <Touches value={value} onChange={onChange} />
  else if (edit.type === 'long') control = <TextArea value={value} onChange={onChange} rows={4} />
  else if (['hour', 'number', 'int', 'money', 'moneyOrEmpty'].includes(edit.type)) {
    control = <NumericInput value={value} onChange={onChange} emptyValue={edit.type === 'moneyOrEmpty' ? null : ''} placeholder={edit.type === 'moneyOrEmpty' ? 'Vazio desliga' : ''} />
  } else control = <TextInput value={value} onChange={onChange} />
  return (
    <Field label={label} hint={edit.hint ? plain(edit.hint) : null}>
      {control}
      {!isDefault && (
        <button type="button" className="mt-1.5 inline-flex min-h-7 items-center text-left text-xs text-ink2 underline decoration-line underline-offset-4 hover:text-ink max-lg:min-h-11" onClick={() => onChange(edit.defaultValue)}>
          Voltar ao padrão ({edit.type === 'long' ? 'texto original' : STRUCTURED.includes(edit.type) ? 'lista original' : displayValue(edit, edit.defaultValue)})
        </button>
      )}
      {missing.length > 0 && (
        <Callout tone="error" className="mt-2">
          Falta {missing.map((m) => `{{${m}}}`).join(', ')}. Sem isso o atendimento perde essa informação.
        </Callout>
      )}
    </Field>
  )
}

export function PanelItem({ item, stale, editing, draft, saved, onDraft }) {
  const editable = editing && item.edit
  const inDraft = item.edit && hasKey(draft, item.edit.key)
  const unsaved = editable && !sameDraftValue(draft, saved, item.edit.key)
  const mark = unsaved ? 'Não salvo' : inDraft ? 'No rascunho' : item.edit && !editing && item.changed ? 'Alterado aqui' : ''
  return (
    <div className="space-y-1.5 border-t border-line py-4 first:border-t-0 first:pt-0 last:pb-0">
      {!editable && (
        <div className="flex min-h-7 items-center gap-2">
          <p className="min-w-0 text-sm font-semibold text-ink">{plain(item.label)}</p>
          {mark && <span className="shrink-0 text-xs text-ink3">{mark}</span>}
          <span className="flex-1" />
          {item.copy && <CopyButton text={item.value} label={plain(item.label)} />}
        </div>
      )}
      {editable ? <FieldEditor item={item} value={inDraft ? draft[item.edit.key] : item.edit.value} onChange={(v) => onDraft(item.edit.key, v)} rules={draft?.['regras.passagem']} /> : <ItemValue item={item} />}
      {editable && mark && <p className="text-xs text-ink3">{mark}</p>}
      {item.note && <p className="max-w-[68ch] text-xs text-ink3">{plain(item.note)}</p>}
      {item.inactive && <Callout tone="warn">{plain(item.inactive)}</Callout>}
      {item.error && <Callout tone="error">Não deu para ler agora: {item.error}</Callout>}
      {stale && <Callout tone="warn">Este resumo pode estar antigo: o sistema mudou depois que ele foi escrito.</Callout>}
      {!editing && item.origin && <p title={item.origin} className="break-words text-xs text-ink3">Vem de: {originText(item.origin)}</p>}
    </div>
  )
}
