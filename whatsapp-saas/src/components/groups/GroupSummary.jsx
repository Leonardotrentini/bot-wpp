import { CircleAlert } from 'lucide-react'
import { SectionTitle } from '../layout/Page.jsx'
import { Button } from '../common/Button.jsx'
import { EmptyState } from '../common/States.jsx'
import { UserAvatar } from '../common/UserAvatar.jsx'
import { plural, shortDate, whenText } from '../automations/sendForm.js'

const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']
/** "16/12" vira "16 dez". */
const dayLabel = (d) => String(d).replace(/^0?(\d{1,2})\/(\d{1,2})$/, (_, day, month) => `${day} ${MONTHS[month - 1]}`)

function DayBars({ days }) {
  const max = Math.max(1, ...days.map((d) => Number(d.msgs) || 0))
  return (
    <ol className="flex h-52 items-stretch gap-2 max-lg:gap-1.5" aria-label="Mensagens por dia">
      {days.map((d) => (
        <li key={d.day} className="flex min-w-0 flex-1 flex-col items-center gap-1.5">
          <span className="flex w-full flex-1 flex-col items-center justify-end gap-1.5">
            <span className="v-num text-xs text-ink2">{d.msgs}</span>
            <i className="w-full max-w-16 rounded-t max-lg:max-w-8 bg-go" style={{ height: `${(Number(d.msgs) / max) * 82}%`, minHeight: 2 }} aria-hidden />
          </span>
          <span className="v-num w-full truncate border-t border-line pt-1.5 text-center text-xs text-ink3">{dayLabel(d.day)}</span>
        </li>
      ))}
    </ol>
  )
}

export function GroupSummary({ group, activity, members, governance, onSeeInactive, onSeeRules }) {
  const total = group.memberCount || members.length
  const inactive = members.filter((m) => m.status === 'inativo').length
  const active = group.activeMembers ?? members.length - inactive
  const peak = group.peakHour && group.peakHour !== '—' ? group.peakHour : 'Sem dados'
  const metrics = [
    ['Mensagens por dia', group.messagesPerDay ?? 0],
    ['Participantes ativos', `${active} de ${total}`],
    ['Engajamento', total ? `${Math.round((active / total) * 100)}%` : 'Sem dados'],
    ['Horário de pico', peak],
  ]
  const alerts = [
    inactive > Math.max(3, members.length * 0.3) && { text: `${inactive} de ${members.length} participantes estão inativos.`, action: 'Ver inativos', go: onSeeInactive },
    governance.removeForeignNumbers && { text: 'Regra de remover números de fora do Brasil marcada.', action: 'Ver regras', go: onSeeRules },
    governance.keywordRules.some((r) => r.action === 'remover') && { text: 'Há palavra marcada para remover participante.', action: 'Ver regras', go: onSeeRules },
  ].filter(Boolean)
  const days = activity || []
  return (
    <div className="space-y-9 pt-3">
      <div className="flex items-center gap-4">
        <UserAvatar name={group.name} src={group.image} size="md" className="max-lg:!h-14 max-lg:!w-14" autoFetch={false} />
        <div className="min-w-0">
          <p className="text-sm">{plural(total, 'participante', 'participantes')}{group.monitoringEnabled && group.activatedAt ? `, acompanhado desde ${shortDate(group.activatedAt)}` : ''}</p>
          {group.description ? <p className="mt-0.5 line-clamp-2 text-sm text-ink2">{group.description}</p> : null}
        </div>
      </div>
      <dl className="grid grid-cols-4 border-y border-line max-lg:grid-cols-2">
        {metrics.map(([label, value], i) => (
          <div key={label} className={`py-4 pr-4 ${i ? 'lg:border-l lg:border-line lg:pl-5' : ''} ${i % 2 ? 'max-lg:border-l max-lg:border-line max-lg:pl-4' : ''} ${i > 1 ? 'max-lg:border-t max-lg:border-line' : ''}`}>
            <dt className="text-sm text-ink2">{label}</dt>
            <dd className="v-title v-num mt-1 text-2xl leading-8 max-lg:text-xl">{value}</dd>
          </div>
        ))}
      </dl>
      {alerts.length ? (
        <section aria-label="Atenção">
          <SectionTitle>Atenção</SectionTitle>
          <ul>
            {alerts.map((a) => (
              <li key={a.text} className="flex min-h-12 items-center gap-3 border-t border-line text-sm">
                <CircleAlert size={18} strokeWidth={1.6} className="shrink-0 text-warn" aria-hidden />
                <span className="min-w-0 flex-1 py-2">{a.text}</span>
                <Button variant="ghost" size="sm" onClick={a.go}>{a.action}</Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section aria-label="Mensagens nos últimos dias">
        <SectionTitle>Mensagens nos últimos dias</SectionTitle>
        {days.some((d) => Number(d.msgs) > 0) ? <DayBars days={days} /> : <EmptyState title="Sem mensagens nestes dias" className="!py-8">Elas aparecem conforme o grupo conversa.</EmptyState>}
      </section>
      <section aria-label="Última mensagem">
        <SectionTitle>Última mensagem</SectionTitle>
        <p className="border-t border-line pt-3 text-sm text-ink2">
          {group.lastMessageAt ? <>{group.lastMessage}<span className="v-num ml-3 text-xs text-ink3">{whenText(group.lastMessageAt)}</span></> : 'Nenhuma mensagem carregada.'}
        </p>
      </section>
    </div>
  )
}
