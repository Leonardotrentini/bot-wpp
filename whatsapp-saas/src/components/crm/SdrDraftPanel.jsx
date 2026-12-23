import { useState } from 'react'
import { Bot, CircleAlert } from 'lucide-react'
import { Button } from '../common/Button.jsx'
import { Textarea } from '../common/Textarea.jsx'

/** Resposta sugerida pela IA, esperando aprovação. Serve ao agente do construtor e à IA do SDR. */
export default function SdrDraftPanel({ ai, menu }) {
  const { suggestion, name, busy } = ai
  const [edit, setEdit] = useState(null)
  const editing = edit?.id === suggestion.id
  const text = editing ? edit.text : suggestion.text

  return (
    <section id={`sdr-draft-${suggestion.id}`} aria-label={`Sugestão de ${name}`} className="rounded-xl border border-line bg-s1 px-3.5 pb-3 pt-1.5">
      <div className="flex items-center gap-2 text-sm">
        <Bot size={18} strokeWidth={1.6} className="shrink-0 text-go" aria-hidden />
        <span className="min-w-0 flex-1 truncate">
          <b className="font-semibold text-ink">{name} sugere</b> <span className="text-ink3 max-lg:hidden">agente de IA</span>
        </span>
        {menu}
      </div>
      {editing ? (
        <Textarea aria-label="Texto da sugestão" rows={4} value={text} onChange={(e) => setEdit({ id: suggestion.id, text: e.target.value })} autoFocus />
      ) : (
        <p className="vg-scrollbar max-h-36 overflow-y-auto whitespace-pre-wrap break-words text-sm leading-[21px] text-ink max-lg:text-[15px]">{suggestion.text}</p>
      )}
      {suggestion.extra ? <p className="mt-1.5 text-xs text-ink3">{suggestion.extra}</p> : null}
      {suggestion.blocked ? (
        <p className="mt-1.5 flex items-start gap-1.5 text-xs text-err">
          <CircleAlert size={15} strokeWidth={1.6} className="mt-px shrink-0" aria-hidden /> Não saiu: {suggestion.blocked}
        </p>
      ) : null}
      <div className="mt-2.5 flex flex-wrap gap-2">
        <Button size="sm" className="max-lg:flex-1" loading={busy} disabled={!text.trim()} onClick={() => ai.approve(text)}>
          Enviar
        </Button>
        {editing ? (
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => setEdit(null)}>
            Desistir da edição
          </Button>
        ) : (
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => setEdit({ id: suggestion.id, text: suggestion.text })}>
            Editar
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={busy} onClick={ai.discard}>
          Descartar
        </Button>
      </div>
    </section>
  )
}
