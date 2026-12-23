import { Bot } from 'lucide-react'
import { Button } from '../common/Button.jsx'

/** Uma linha com o estado da IA quando não há painel de agente. */
export default function SdrAutoContinueBanner({ ai }) {
  const s = ai.status
  if (!s.visible) return null
  return (
    <div className="flex min-h-9 items-center gap-2 text-sm">
      <Bot size={18} strokeWidth={1.6} className={`shrink-0 ${s.on ? 'text-go' : 'text-ink3'}`} aria-hidden />
      <span className="min-w-0 flex-1 text-ink2">{s.text}</span>
      {s.until ? (
        <Button size="sm" variant="ghost" disabled={ai.busy} onClick={ai.stopSdr}>
          Só sugerir
        </Button>
      ) : null}
      {s.on ? (
        <Button size="sm" variant="secondary" loading={ai.busy} onClick={() => ai.setOn(false)}>
          Desligar
        </Button>
      ) : null}
    </div>
  )
}
