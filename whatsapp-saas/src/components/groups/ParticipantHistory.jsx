import { useState } from 'react'
import { LogIn, LogOut, MessageCircle, RefreshCw, UserRound } from 'lucide-react'
import { Button } from '../common/Button.jsx'
import { EmptyState, ErrorState } from '../common/States.jsx'
import { ListSkeleton } from '../common/Skeleton.jsx'
import { getGroupMemberTimeline, syncGroupMessages } from '../../services/api.js'
import { showPhone } from '../../lib/money.js'
import { errText, plural, whenText } from '../automations/sendForm.js'
import { useResource } from '../automations/useResource.js'
import { SidePanel } from './SidePanel.jsx'

const ICON = { message: MessageCircle, joined: LogIn, left: LogOut, status: UserRound }
const STEP = 30
const SYNC = { SYNCING: 'Trazendo mensagens do WhatsApp', QUEUED: 'Na fila para trazer mensagens', ERROR: 'A última busca de mensagens falhou' }

export function ParticipantHistory({ groupId, member, statusText, onClose }) {
  const [shown, setShown] = useState(STEP)
  const [syncing, setSyncing] = useState(false)
  const [note, setNote] = useState(null)
  const line = useResource(() => getGroupMemberTimeline(groupId, member.id).then((r) => r.data))
  const info = { ...member, ...(line.data?.member || {}) }
  const events = line.data?.events || []
  const meta = line.data?.meta
  async function sync() {
    setSyncing(true)
    setNote(null)
    try {
      await syncGroupMessages(groupId)
      setNote({ text: 'Busca iniciada. As mensagens chegam aos poucos.' })
      // O servidor leva um instante para gravar as primeiras.
      await new Promise((r) => setTimeout(r, 2500))
      await line.reload()
    } catch (err) {
      setNote({ bad: true, text: errText(err, 'Não deu para sincronizar.') })
    } finally {
      setSyncing(false)
    }
  }
  const rows = [
    ['Telefone', showPhone(info.phone) || 'Sem telefone'],
    ['Situação', statusText],
    info.joinedAt && ['No grupo desde', whenText(info.joinedAt)],
    info.leftAt && ['Saiu', whenText(info.leftAt)],
    ['Última mensagem', info.lastActivity ? whenText(info.lastActivity) : 'Nenhuma carregada'],
    ['Mensagens', `${info.messageCount ?? 0}${meta?.retentionDays ? `, nos últimos ${plural(meta.retentionDays, 'dia', 'dias')}` : ''}`],
  ].filter(Boolean)
  return (
    <SidePanel
      title={member.name || 'Sem nome'}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={sync} loading={syncing}><RefreshCw size={18} strokeWidth={1.6} aria-hidden /> Sincronizar</Button>
          <Button variant="ghost" onClick={line.reload} disabled={syncing || line.loading}>Atualizar</Button>
        </>
      }
    >
      <dl className="text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="flex min-h-9 items-center gap-4 border-b border-line py-1.5">
            <dt className="w-32 shrink-0 text-ink2">{k}</dt>
            <dd className="v-num min-w-0 flex-1">{v}</dd>
          </div>
        ))}
      </dl>
      {note ? <p role={note.bad ? 'alert' : 'status'} className={`mt-4 text-sm ${note.bad ? 'text-err' : 'text-ink2'}`}>{note.text}</p> : SYNC[meta?.messageSyncStatus] ? <p className="mt-4 text-sm text-ink2">{SYNC[meta.messageSyncStatus]}.</p> : null}
      <h3 className="mb-1 mt-6 text-base font-semibold">Histórico de mensagens</h3>
      {line.error && !line.data ? (
        <ErrorState title="Não deu para carregar o histórico" onRetry={line.reload} className="!py-8" />
      ) : !line.data ? (
        <ListSkeleton rows={5} avatar={false} />
      ) : !events.length ? (
        <EmptyState title="Nenhuma mensagem por aqui" className="!py-8">Use Sincronizar para trazer as mensagens do WhatsApp.</EmptyState>
      ) : (
        <>
          <ul>
            {events.slice(0, shown).map((e, i) => {
              const Icon = ICON[e.type] || MessageCircle
              return (
                <li key={`${e.at}-${e.messageId || i}`} className={`flex gap-3 py-2.5 text-sm ${i ? 'border-t border-line' : ''}`}>
                  <Icon size={18} strokeWidth={1.6} className="mt-px shrink-0 text-ink3" aria-hidden />
                  <span className="min-w-0 flex-1 break-words">{e.label}</span>
                  <span className="v-num shrink-0 text-xs leading-5 text-ink3">{whenText(e.at)}</span>
                </li>
              )
            })}
          </ul>
          {events.length > shown ? <Button variant="ghost" className="mt-1 w-full" onClick={() => setShown(shown + STEP)}>Ver mais antigas</Button> : null}
        </>
      )}
    </SidePanel>
  )
}
