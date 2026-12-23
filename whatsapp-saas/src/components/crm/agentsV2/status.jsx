import { friendlyList } from './groups.js'
import { PowerOff, UserCheck, Zap } from 'lucide-react'

export const STATUS = {
  desligado: { label: 'Desligado', hint: 'Não lê nem responde', icon: PowerOff, tone: 'text-ink3' },
  rascunho: { label: 'Sugere, você aprova', hint: 'Nada é enviado sem o seu toque', icon: UserCheck, tone: 'text-go' },
  auto: { label: 'Responde sozinho', hint: 'Chama você quando precisar', icon: Zap, tone: 'text-go' },
}

export function StatusLine({ status, note, className = '' }) {
  const s = STATUS[status] || STATUS.desligado
  return (
    <div className={`min-w-0 ${className}`}>
      <p className="flex items-center gap-1.5 text-sm font-medium text-ink">
        <s.icon size={16} strokeWidth={1.6} className={`shrink-0 ${s.tone}`} aria-hidden />
        <span className="truncate">{s.label}</span>
      </p>
      {note ? <p className="mt-0.5 text-xs text-ink3">{note}</p> : null}
    </div>
  )
}

/** Motivos do servidor, no jeito da tela: "Para ligar: publique uma versão". */
export function readinessText(list = []) {
  const lower = (t) => (/^[A-ZÀ-Ý][a-zà-ý]/.test(t) && !/^(OpenAI|Anthropic|MiniMax|WhatsApp)/.test(t) ? t[0].toLowerCase() + t.slice(1) : t)
  return friendlyList(list).map((t) => lower(t.replace(/\.$/, ''))).join('; ')
}
