import { CalendarClock, Clock } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { useAttention } from '../../contexts/AttentionContext.jsx'
import { useReminderAlerts } from '../../contexts/ReminderAlertsContext.jsx'
import { UserAvatar } from '../common/UserAvatar.jsx'
import { EmptyState } from '../common/States.jsx'
import { dayTime, fullDate, listTime, sinceMinutes } from '../../lib/relativeTime.js'

function Row({ name, avatar, text, when, late, icon: Icon = Clock, title, action, onOpen, onAction }) {
  return (
    <li className="relative flex items-center gap-3 px-4 py-2 transition-colors hover:bg-s2 max-lg:min-h-[68px]">
      <UserAvatar name={name} src={avatar} size="sm" className="!h-9 !w-9" autoFetch={false} />
      <button type="button" onClick={onOpen} className="min-w-0 flex-1 text-left after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-go">
        <span className="block truncate font-semibold text-ink">{name || 'Contato'}</span>
        <span className="block truncate text-ink2 max-lg:text-[15px]">{text}</span>
      </button>
      <div className="shrink-0 text-right">
        <span title={title} className={`flex items-center justify-end gap-1 text-xs leading-5 ${late ? 'font-semibold text-warn' : 'text-ink3'}`}>
          {late ? <Icon size={14} strokeWidth={1.8} aria-hidden /> : null}
          {when}
        </span>
        <button type="button" onClick={onAction} aria-label={`${action}: ${name || 'contato'}`} className="relative z-10 -my-1 py-1 font-semibold text-go hover:underline max-lg:-my-2 max-lg:-mr-2 max-lg:min-h-11 max-lg:min-w-11 max-lg:px-2 max-lg:text-right">
          {action}
        </button>
      </div>
    </li>
  )
}

function Group({ title, failed, children, count }) {
  if (!count && !failed) return null
  return (
    <section className="py-1.5" aria-label={title}>
      <h3 className="px-4 pb-1 pt-1 text-xs text-ink3">{title}</h3>
      {failed ? <p className="px-4 py-1 text-xs text-warn">Não deu para atualizar</p> : null}
      <ul>{children}</ul>
    </section>
  )
}

/** Conteúdo do sino. O contador é a soma dos três grupos. */
export function AttentionList({ onClose }) {
  const navigate = useNavigate()
  const a = useAttention()
  const { goToConversation, dismissAlert, openAlert } = useReminderAlerts()
  const open = (conversationId, extra = '') => {
    onClose?.()
    navigate(conversationId ? `/dashboard/chat?c=${encodeURIComponent(conversationId)}${extra}` : '/dashboard/chat')
  }
  const anyFailed = a.waitingFailed || a.suggestionsFailed || a.remindersFailed

  if (!a.total && !anyFailed) {
    return (
      <EmptyState done title="Tudo em dia" className="!py-10">
        Quem pedir uma pessoa, as sugestões da IA e os lembretes aparecem aqui.
      </EmptyState>
    )
  }
  return (
    <>
      <Group title="Pediram uma pessoa" count={a.waiting.length} failed={a.waitingFailed}>
        {a.waiting.map((w) => (
          <Row key={w.id} name={w.nome} text={w.motivo} when={sinceMinutes(w.minutos)} late action="Atender" onOpen={() => open(w.conversationId)} onAction={() => open(w.conversationId)} />
        ))}
      </Group>
      <Group title="Sugestões da IA" count={a.suggestions.length} failed={a.suggestionsFailed}>
        {a.suggestions.map((s) => {
          const go = () => open(s.conversationId, s.kind === 'sdr' ? `&sdrDraft=${encodeURIComponent(s.id)}` : '')
          return <Row key={s.id} name={s.name} avatar={s.avatar} text={s.text} when={listTime(s.createdAt)} title={fullDate(s.createdAt)} action="Ver" onOpen={go} onAction={go} />
        })}
      </Group>
      <Group title="Lembretes" count={a.reminders.length} failed={a.remindersFailed}>
        {a.reminders.map((r) => (
          <Row
            key={r.reminderId || r.id}
            name={r.contactName}
            text={r.note || 'Hora de retornar'}
            when={dayTime(r.scheduledAt)}
            title={fullDate(r.scheduledAt)}
            late
            icon={CalendarClock}
            action="Concluir"
            onOpen={() => {
              onClose?.()
              if (r.contactId || r.note) openAlert(r)
              else goToConversation(r)
            }}
            onAction={() => dismissAlert(r)}
          />
        ))}
      </Group>
    </>
  )
}
