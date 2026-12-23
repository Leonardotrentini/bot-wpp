import { ArrowRight, Bot, CalendarClock, Check, Clock, Hand } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useAttention } from '../../contexts/AttentionContext.jsx'
import { Skeleton } from '../common/Skeleton.jsx'
import { ago, dayTime, sinceMinutes } from '../../lib/relativeTime.js'

/** O que precisa de resposta agora. Linha em zero some. */
export function NowStrip({ waiting }) {
  const a = useAttention()
  if (!waiting || !a.ready) return <Skeleton className="h-[70px] !rounded-xl max-lg:h-[118px]" />
  const chat = (id) => (id ? `/dashboard/chat?c=${encodeURIComponent(id)}` : '/dashboard/chat')
  const first = a.waiting[0]
  const oneSuggestion = a.suggestions.length === 1 ? a.suggestions[0] : null
  const reminder = a.reminders[0]
  const items = [
    a.waiting.length && {
      icon: Hand, warn: true, to: a.waiting.length === 1 ? chat(first.conversationId) : '/dashboard/chat?filtro=esperando',
      title: a.waiting.length === 1 ? '1 pediu uma pessoa' : `${a.waiting.length} pediram uma pessoa`,
      text: `${first.nome || 'Contato'}, ${sinceMinutes(first.minutos) === 'agora' ? 'agora' : `há ${sinceMinutes(first.minutos)}`}`,
    },
    waiting.count && {
      icon: Clock, warn: true, to: '/dashboard/chat?filtro=esperando',
      title: `${waiting.count}${waiting.more ? '+' : ''} esperando você`,
      text: `O mais antigo, ${ago(waiting.oldest)}`,
    },
    a.suggestions.length && {
      icon: Bot, to: chat(oneSuggestion?.conversationId || a.suggestions[0].conversationId),
      title: a.suggestions.length === 1 ? '1 sugestão da IA' : `${a.suggestions.length} sugestões da IA`,
      text: a.suggestions.length === 1 ? 'Pronta para aprovar' : 'Prontas para aprovar',
    },
    a.reminders.length && {
      icon: CalendarClock, warn: true, to: chat(reminder.conversationId),
      title: a.reminders.length === 1 ? '1 lembrete atrasado' : `${a.reminders.length} lembretes atrasados`,
      text: `${reminder.contactName || 'Contato'}, ${dayTime(reminder.scheduledAt)}`,
    },
  ].filter(Boolean)
  if (!items.length) {
    const unsure = waiting.failed || a.waitingFailed || a.suggestionsFailed || a.remindersFailed
    return (
      <p role="status" className="flex items-center gap-3 rounded-xl border border-line bg-s1 px-[18px] py-4 font-semibold">
        {unsure ? <Clock size={20} strokeWidth={1.6} className="text-ink3" aria-hidden /> : <Check size={20} strokeWidth={1.8} className="text-go" aria-hidden />}
        {unsure ? 'Não deu para conferir quem está esperando.' : 'Ninguém esperando. Tudo em dia.'}
      </p>
    )
  }
  return (
    <ul className={`grid overflow-hidden rounded-xl border border-line bg-line ${items.length === 1 ? '' : 'gap-px lg:grid-cols-2'} ${items.length === 3 ? 'min-[1400px]:grid-cols-3' : items.length === 4 ? 'min-[1400px]:grid-cols-4' : ''}`}>
      {items.map(({ icon: Icon, ...it }) => (
        <li key={it.title} className={`min-w-0 bg-s1 ${items.length === 3 ? 'lg:max-[1399px]:last:col-span-2' : ''}`}>
          <Link to={it.to} className="group flex items-center gap-3 px-4 py-3.5 transition-colors hover:bg-s2 max-lg:min-h-[58px] max-lg:py-2">
            <Icon size={20} strokeWidth={1.6} className={`shrink-0 ${it.warn ? 'text-warn' : 'text-go'}`} aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-base font-semibold leading-[22px]">{it.title}</span>
              <span className="block truncate text-ink2">{it.text}</span>
            </span>
            <ArrowRight size={18} strokeWidth={1.6} className="shrink-0 text-ink3 transition-transform group-hover:translate-x-0.5" aria-hidden />
          </Link>
        </li>
      ))}
    </ul>
  )
}
