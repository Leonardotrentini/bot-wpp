import { useState } from 'react'
import { Check, ChevronDown, Copy, TriangleAlert, X } from 'lucide-react'
import { useToast } from '../../contexts/ToastContext.jsx'
import { Button } from '../common/Button.jsx'
import { copyText } from '../settings/helpers.js'

/** Passo numerado, separado do seguinte por um traço. */
export function Step({ n, title, hint, children }) {
  return (
    <section className="border-t border-line py-7 first:border-t-0 first:pt-2">
      <h3 className="flex gap-2 text-base font-semibold leading-[22px]">
        {n ? <span className="v-num text-go">{n}.</span> : null}
        {title}
      </h3>
      {hint ? <div className="mt-1 max-w-[62ch] text-sm text-ink2">{hint}</div> : null}
      <div className="mt-4 space-y-4">{children}</div>
    </section>
  )
}

/** Parte recolhida: só aparece para quem procura. */
export function Fold({ title, hint, children, defaultOpen = false }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div className="border-t border-line last:border-b">
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex min-h-14 w-full items-center gap-4 py-3 text-left">
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold text-ink max-lg:text-[15px]">{title}</span>
          {hint ? <span className="block text-sm text-ink2">{hint}</span> : null}
        </span>
        <ChevronDown size={20} strokeWidth={1.6} className={`shrink-0 text-ink3 transition-transform duration-200 ${open ? 'rotate-180' : ''}`} aria-hidden />
      </button>
      {open ? <div className="pb-6 pt-1">{children}</div> : null}
    </div>
  )
}

export function CopyButton({ text, children = 'Copiar', done = 'Copiado', disabled, variant = 'secondary' }) {
  const toast = useToast()
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    if (!(await copyText(text))) return toast.error('Não deu para copiar. Selecione o texto e copie à mão.')
    setCopied(true)
    window.setTimeout(() => setCopied(false), 2000)
    return undefined
  }
  return (
    <Button variant={variant} disabled={disabled} onClick={copy}>
      {copied ? <Check size={18} aria-hidden /> : <Copy size={18} strokeWidth={1.6} aria-hidden />}
      {copied ? done : children}
    </Button>
  )
}

/** Item conferido: certo, atenção ou erro, sempre com ícone e texto. */
export function CheckLine({ state, title, children }) {
  const [Icon, color, name] = { ok: [Check, 'text-go', 'Certo'], warn: [TriangleAlert, 'text-warn', 'Atenção'], fail: [X, 'text-err', 'Com erro'], skip: [TriangleAlert, 'text-ink3', 'Opcional'] }[state] || [X, 'text-err', 'Com erro']
  return (
    <li className="flex gap-3 py-2.5">
      <Icon size={18} strokeWidth={1.8} className={`mt-px shrink-0 ${color}`} role="img" aria-label={name} />
      <div className="min-w-0">
        <p className="text-sm font-medium text-ink">{title}</p>
        {children ? <p className="break-words text-sm text-ink2">{children}</p> : null}
      </div>
    </li>
  )
}

/** Nomes dos avisos da Meta em português. */
const EVENTS = {
  ConversationStarted: 'Contato novo',
  LeadSubmitted: 'Contato novo',
  LeadQualified: 'Contato qualificado',
  QualifiedLead: 'Contato qualificado',
  Quote: 'Orçamento',
  InitiateCheckout: 'Orçamento',
  Purchase: 'Venda',
}
export function eventLabel(name) {
  const raw = String(name || '').trim()
  const label = EVENTS[raw.split(/[\s(]/)[0]]
  if (!label) return raw || 'Aviso'
  return /whats/i.test(raw) ? `${label}, pelo WhatsApp` : label
}
