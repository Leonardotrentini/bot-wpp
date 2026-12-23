import { useEffect, useState } from 'react'
import { AlertCircle, AlertTriangle, ArrowDownRight, ArrowUpRight, CheckCircle2, Eye, LogIn, MinusCircle, RefreshCw, Search, X } from 'lucide-react'
import { createPortal } from 'react-dom'
import { Button } from '../common/Button.jsx'
import { Card } from '../common/Card.jsx'
import { useOverlay } from '../../hooks/useOverlay.js'
import { fieldClass } from '../common/Field.jsx'
import { Modal } from '../common/Modal.jsx'
import { Spinner } from '../common/Spinner.jsx'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { errorMessage, fmtNumber } from './adminFormat.js'

export const selectClass = `${fieldClass.replace('w-full ', '')} h-9 border-field px-3 max-lg:h-11 max-lg:text-base`

export const tableCardClass = 'relative overflow-x-auto'
/** Coluna de ações presa à direita: continua à mão quando a tabela rola. */
export const actionCellClass = 'px-3 py-3 md:sticky md:right-0 md:bg-s1'

export function SelectField({ label, children, className = '', ...props }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-medium text-ink2">{label}</span>
      <select className={`w-full ${selectClass} ${className}`} {...props}>
        {children}
      </select>
    </label>
  )
}

export function SearchBox({ value, onChange, placeholder }) {
  return (
    <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink3" />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className={`w-full ${selectClass} !pl-9 placeholder:text-ink3`}
      />
    </div>
  )
}

export function useDebounced(value, ms = 350) {
  const [out, setOut] = useState(value)
  useEffect(() => {
    const id = setTimeout(() => setOut(value), ms)
    return () => clearTimeout(id)
  }, [value, ms])
  return out
}

export function PeriodPicker({ days, onChange }) {
  return (
    <div className="flex rounded-xl border border-line p-0.5" role="group" aria-label="Período">
      {[7, 14, 30].map((d) => (
        <button
          key={d}
          type="button"
          aria-pressed={days === d}
          onClick={() => onChange(d)}
          className={`rounded-md px-3 py-1.5 text-sm transition max-lg:h-10 ${days === d ? 'bg-s3 text-ink' : 'text-ink2 hover:text-ink'}`}
        >
          {d} dias
        </button>
      ))}
    </div>
  )
}

const LEVEL_STYLE = {
  critical: { cls: 'text-err', Icon: AlertCircle },
  warning: { cls: 'text-warn', Icon: AlertTriangle },
  ok: { cls: 'text-go', Icon: CheckCircle2 },
  muted: { cls: 'text-ink2', Icon: MinusCircle },
}

export function Situation({ situation }) {
  const { cls, Icon } = LEVEL_STYLE[situation.level] || LEVEL_STYLE.muted
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap text-sm ${cls}`} title={situation.reason || undefined}>
      <Icon className="h-4 w-4 shrink-0" />
      {situation.label}
    </span>
  )
}

/** Variação contra o período anterior. Sem base anterior não há porcentagem honesta a mostrar. */
export function Delta({ current, previous }) {
  if (current == null || !previous) return null
  const pct = Math.round(((current - previous) / previous) * 100)
  const Icon = pct < 0 ? ArrowDownRight : ArrowUpRight
  return (
    <span className={`inline-flex items-center text-xs tabular-nums ${pct < 0 ? 'text-err' : pct > 0 ? 'text-go' : 'text-ink2'}`}>
      {pct !== 0 && <Icon className="h-3.5 w-3.5" />}
      {pct > 0 ? '+' : ''}
      {fmtNumber(pct)}%
    </span>
  )
}

export function Stat({ label, value, detail, current, previous }) {
  return (
    <Card padding={false} className="p-4">
      <p className="text-sm text-ink2">{label}</p>
      <p className="mt-1 flex flex-wrap items-baseline gap-x-2 text-2xl font-semibold text-ink">
        {value}
        <Delta current={current} previous={previous} />
      </p>
      {detail && <p className="mt-1 text-xs text-ink2">{detail}</p>}
    </Card>
  )
}

/** Carregando, erro (com tentar de novo) ou conteúdo. Mantém o conteúdo antigo durante a recarga. */
export function DataState({ state, children }) {
  if (state.data) {
    return (
      <div className={`space-y-4 transition-opacity ${state.loading ? 'opacity-60' : ''}`} aria-busy={state.loading}>
        {state.error && (
          <p className="flex items-center gap-2 rounded-xl border border-err bg-err-bg px-4 py-2.5 text-sm text-err">
            <AlertCircle className="h-4 w-4 shrink-0" /> {state.error} Mostrando os últimos dados carregados.
          </p>
        )}
        {children(state.data)}
      </div>
    )
  }
  if (state.loading) {
    return (
      <div className="flex justify-center py-20">
        <Spinner />
      </div>
    )
  }
  return (
    <Card className="flex flex-col items-center gap-3 py-12 text-center">
      <p className="text-sm text-ink2">{state.error}</p>
      <Button variant="secondary" onClick={() => state.reload()}>
        <RefreshCw className="h-4 w-4" /> Tentar de novo
      </Button>
    </Card>
  )
}

export function Pager({ page, pageSize, total, onChange }) {
  if (total <= pageSize) return null
  return (
    <div className="flex items-center justify-center gap-3 text-sm text-ink2">
      <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => onChange(page - 1)}>
        Anterior
      </Button>
      Página {page} de {Math.ceil(total / pageSize)}
      <Button size="sm" variant="secondary" disabled={page * pageSize >= total} onClick={() => onChange(page + 1)}>
        Próxima
      </Button>
    </div>
  )
}

export function Drawer({ title, onClose, children }) {
  // Mesmo comportamento das janelas da v2: o Esc fecha só a de cima. O Voltar já é do endereço (?empresa=).
  const ref = useOverlay(true, onClose, { back: false })
  return createPortal(
    <div className="fixed inset-0 z-[150] flex justify-end">
      <button type="button" aria-label="Fechar" className="absolute inset-0 bg-[var(--v-scrim)]" onClick={onClose} />
      <aside
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-admin-drawer
        className="v-fade relative flex h-full w-full max-w-2xl outline-none flex-col border-l border-line bg-s1 shadow-2xl"
      >
        <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-4">
          <h2 className="truncate text-lg font-semibold text-ink">{title}</h2>
          <button type="button" aria-label="Fechar" onClick={onClose} className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-ink2 max-lg:h-11 max-lg:w-11 hover:bg-s2 hover:text-ink">
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="flex-1 space-y-6 overflow-y-auto p-5">{children}</div>
      </aside>
    </div>,
    document.body,
  )
}

/** Botões de entrada na conta, conforme o nível de quem está logado. */
export function EnterButtons({ userId, onEnter, disabled, compact = false }) {
  const { can } = useAuth()
  if (!userId) return null
  return (
    <>
      {can('impersonate.view') && (
        <Button size="sm" variant="secondary" disabled={disabled} title="Abre a conta sem poder alterar nada" onClick={() => onEnter(userId, 'view')}>
          <Eye className="h-4 w-4" /> {compact ? 'Ver' : 'Só ver'}
        </Button>
      )}
      {can('impersonate.full') && (
        <Button size="sm" variant="secondary" disabled={disabled} title="Abre a conta com controle total" onClick={() => onEnter(userId, 'full')}>
          <LogIn className="h-4 w-4" /> Entrar
        </Button>
      )}
    </>
  )
}

/** target: { name, suspended, kind: 'empresa' | 'usuario', submit(body) } */
export function SuspendModal({ target, onClose, onDone }) {
  const toast = useToast()
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const reactivating = target.suspended

  async function confirm() {
    setSaving(true)
    try {
      await target.submit({ suspended: !reactivating, ...(reason.trim() ? { reason: reason.trim() } : {}) })
      toast.success(reactivating ? 'Acesso reativado.' : 'Acesso suspenso.')
      onDone()
    } catch (e) {
      toast.error(errorMessage(e))
      setSaving(false)
    }
  }

  return (
    <Modal
      isOpen
      onClose={() => !saving && onClose()}
      title={`${reactivating ? 'Reativar' : 'Suspender'} ${target.name}`}
      footer={
        <>
          <Button variant="ghost" disabled={saving} onClick={onClose}>
            Cancelar
          </Button>
          <Button variant={reactivating ? 'primary' : 'danger'} disabled={saving} onClick={confirm}>
            {saving ? 'Salvando…' : reactivating ? 'Reativar acesso' : 'Suspender acesso'}
          </Button>
        </>
      }
    >
      <p className="text-sm leading-relaxed text-ink2">
        {reactivating
          ? 'O acesso ao painel volta a funcionar na hora.'
          : `${target.kind === 'empresa' ? 'Ninguém desta empresa conseguirá' : 'Esta pessoa não conseguirá'} entrar no painel. Nada é apagado, e você pode reativar quando quiser. O WhatsApp e as automações continuam funcionando.`}
      </p>
      {!reactivating && (
        <label className="mt-4 block">
          <span className="mb-1.5 block text-sm font-medium text-ink2">Motivo (opcional, fica na auditoria)</span>
          <input className={`w-full ${selectClass}`} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
      )}
    </Modal>
  )
}
