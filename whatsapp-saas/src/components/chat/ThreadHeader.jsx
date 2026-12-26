import { Link, useNavigate } from 'react-router-dom'
import { AlarmClockPlus, Archive, Banknote, ChevronDown, ChevronLeft, CircleCheck, Clock, PanelRight, ReceiptText, RotateCcw, Users } from 'lucide-react'
import { Button, IconButton } from '../common/Button.jsx'
import { Menu } from '../common/Menu.jsx'
import { isLostStage, Trilho } from '../common/Trilho.jsx'
import { UserAvatar } from '../common/UserAvatar.jsx'
import { contactSubtitle, contactTitle } from '../../lib/contactDisplay.js'
import { stageName, stagePosition } from './chatHelpers.js'
import { StagePicker } from './StagePicker.jsx'

/** Cabeçalho da conversa: quem é, em que etapa está e o que dá para registrar. */
export function ThreadHeader({ conversation: c, phone, sellerName, stages, quadros, freshSale, panelOpen, onBack, onPanel, onDialog, onStatus, onStage, onCreateStage, onRefreshAvatar }) {
  const navigate = useNavigate()
  const group = c?.kind === 'group'
  const contact = c?.contact
  const title = !c ? 'Conversa' : group ? contact?.name || 'Grupo' : contactTitle(contact)
  const pos = c && !group ? stagePosition(c, stages, quadros) : null
  const lost = isLostStage(pos?.current?.name)
  const won = Boolean(contact?.purchase?.amount)
  const groupLink = group ? `/dashboard/groups/${encodeURIComponent(c.groupJid)}` : null
  const subtitle = group
    ? contact?.memberCount
      ? `${contact.memberCount} pessoas no grupo`
      : 'Grupo do WhatsApp'
    : [contactSubtitle(contact), sellerName && `com ${sellerName}`].filter(Boolean).join(', ')
  const closed = ['resolved', 'archived', 'closed'].includes(c?.status)

  const menu = c ? (
    <Menu
      label="Mais opções da conversa"
      title={title}
      items={
        group
          ? [{ label: 'Ver grupo', icon: Users, onSelect: () => navigate(groupLink) }]
          : [
              { label: 'Salvar orçamento', icon: Banknote, onSelect: () => onDialog({ type: 'quote' }) },
              { label: 'Criar lembrete', icon: AlarmClockPlus, onSelect: () => onDialog({ type: 'reminder' }) },
              { divider: true },
              closed && { label: 'Reabrir', icon: RotateCcw, onSelect: () => onStatus('open') },
              !closed && { label: 'Concluir', icon: CircleCheck, onSelect: () => onStatus('resolved') },
              !closed && (c.status === 'pending' ? { label: 'Tirar de pendente', icon: Clock, onSelect: () => onStatus('open') } : { label: 'Marcar como pendente', icon: Clock, onSelect: () => onStatus('pending') }),
              c.status !== 'archived' && { label: 'Arquivar', icon: Archive, onSelect: () => onStatus('archived') },
            ]
      }
    />
  ) : null
  const avatar = <UserAvatar name={title} src={contact?.avatarUrl} size="list" className={phone ? '!h-9 !w-9' : ''} contactId={group ? undefined : contact?.id} onRefreshAvatar={group ? undefined : onRefreshAvatar} />
  const status = { resolved: 'Concluída', archived: 'Arquivada', pending: 'Pendente' }[c?.status]
  const position = pos && pos.index >= 0 ? `${pos.index + 1} de ${pos.total}` : ''

  if (phone) {
    return (
      <header className="shrink-0 border-b border-line pt-[calc(6px+var(--safe-top,0px))]">
        <div className="flex items-center px-1">
          <IconButton icon={ChevronLeft} size={26} label="Voltar para a lista" onClick={onBack} />
          <button type="button" disabled={!c} onClick={group ? () => navigate(groupLink) : onPanel} aria-label={group ? `Ver grupo ${title}` : `Ver dados de ${title}`} className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-lg text-left">
            {avatar}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-base font-semibold leading-5 text-ink">{title}</span>
              <span className="block truncate text-xs text-ink2">{group ? subtitle : [subtitle, status].filter(Boolean).join(', ')}</span>
            </span>
          </button>
          {c && !group ? <IconButton icon={ReceiptText} size={22} label="Registrar venda" onClick={() => onDialog({ type: 'sale' })} /> : null}
          {menu}
        </div>
        {pos ? (
          <StagePicker value={c.kanbanStageId} stages={stages} quadros={quadros} onChange={onStage} onCreate={onCreateStage}>
            {(props) => (
              <button type="button" {...props} className="flex min-h-11 w-full items-center gap-3 px-3.5 text-left text-sm focus-visible:-outline-offset-2 active:bg-s2">
                <Trilho total={pos.total} index={pos.index} won={won} fresh={freshSale} lost={lost} className="flex-1" />
                <b className="max-w-[55%] shrink-0 truncate font-semibold text-ink">{stageName(c, pos)}</b>
                <ChevronDown size={18} strokeWidth={1.6} className="-ml-1.5 shrink-0 text-ink2" aria-hidden />
                <span className="sr-only">Mudar etapa</span>
              </button>
            )}
          </StagePicker>
        ) : null}
      </header>
    )
  }
  return (
    <header className="@container shrink-0 px-5 pb-2.5 pt-3.5">
      <div className="flex items-center gap-3">
        {avatar}
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base font-semibold leading-5 text-ink">{title}</h2>
          <p className="v-num truncate text-xs text-ink3">{[subtitle, status].filter(Boolean).join(', ')}</p>
        </div>
        {group ? (
          <Link to={groupLink} className="inline-flex h-9 items-center rounded-lg border border-line bg-s1 px-3.5 text-sm font-semibold text-ink hover:bg-s2">
            Ver grupo
          </Link>
        ) : c ? (
          <>
            <Button aria-label="Registrar venda" onClick={() => onDialog({ type: 'sale' })}>
              <ReceiptText size={18} strokeWidth={1.6} className="@min-[520px]:hidden" aria-hidden />
              <span className="@max-[519px]:hidden">Registrar venda</span>
              <span className="@min-[520px]:hidden">Venda</span>
            </Button>
            <div className="flex">
              <IconButton icon={AlarmClockPlus} label="Criar lembrete" className="@max-[519px]:hidden" onClick={() => onDialog({ type: 'reminder' })} />
              <IconButton icon={PanelRight} label={panelOpen ? 'Fechar dados do contato' : 'Ver dados do contato'} active={panelOpen} aria-pressed={panelOpen} onClick={onPanel} />
              {menu}
            </div>
          </>
        ) : null}
      </div>
      {pos ? (
        <div className="flex items-center gap-3.5 pt-1">
          <Trilho total={pos.total} index={pos.index} won={won} fresh={freshSale} lost={lost} className="flex-1" />
          <StagePicker value={c.kanbanStageId} stages={stages} quadros={quadros} onChange={onStage} onCreate={onCreateStage}>
            {(props) => (
              <button type="button" {...props} className="inline-flex min-h-7 max-w-[60%] shrink-0 items-center gap-1.5 rounded-md text-sm text-ink2 hover:text-ink">
                <b className="truncate font-semibold text-ink">{stageName(c, pos)}</b>
                <span className="v-num shrink-0">{position}</span>
                <ChevronDown size={16} strokeWidth={1.6} className="shrink-0" aria-hidden />
                <span className="sr-only">Mudar etapa</span>
              </button>
            )}
          </StagePicker>
        </div>
      ) : null}
    </header>
  )
}
