import { useEffect, useId, useRef, useState } from 'react'
import { CalendarClock, Check, ChevronDown, ChevronRight, CircleAlert, History, Pencil, Plus, X } from 'lucide-react'
import { Button, IconButton } from '../common/Button.jsx'
import { Input } from '../common/Input.jsx'
import { Select } from '../common/Select.jsx'
import { Textarea } from '../common/Textarea.jsx'
import { Toggle } from '../common/Toggle.jsx'
import { UserAvatar } from '../common/UserAvatar.jsx'
import { AgentDetails } from '../crm/agentsV2/AgentV2ChatPanel.jsx'
import { PendingReminders } from '../crm/ContactLeadActions.jsx'
import { contactNeedsIdentification, contactTitle, formatPhoneBr, resolveContactPhone } from '../../lib/contactDisplay.js'
import { dayTime, money } from '../../lib/relativeTime.js'
import { eventName } from './adsFeedback.js'
import { isLostStage, Trilho } from '../common/Trilho.jsx'
import { stageName, stagePosition } from './chatHelpers.js'
import { StagePicker } from './StagePicker.jsx'
import { TagDot } from './TagDialog.jsx'
import { useAutosave } from './useAutosave.js'

function SaveStatus({ status, onRetry }) {
  if (status === 'error') {
    return (
      <span role="alert" className="inline-flex items-center gap-1 text-xs font-normal text-err">
        <CircleAlert size={14} strokeWidth={1.6} aria-hidden /> Não salvou.
        <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={onRetry} className="relative font-semibold underline underline-offset-2 after:absolute after:-inset-2.5">
          Tentar de novo
        </button>
      </span>
    )
  }
  return (
    <span aria-live="polite" className="inline-flex items-center gap-1 text-xs font-normal text-ink3">
      {status === 'saving' ? 'Salvando' : status === 'saved' ? (
        <>
          <Check size={14} strokeWidth={1.8} className="text-go" aria-hidden /> Salvo
        </>
      ) : null}
    </span>
  )
}

const Block = ({ title, action, children }) => (
  <section className="border-b border-line py-[18px] last:border-0">
    <div className="mb-2 flex min-h-6 items-center gap-2">
      <h3 className="flex-1 text-sm font-semibold text-ink">{title}</h3>
      {action}
    </div>
    {children}
  </section>
)

function Fold({ title, open, onToggle, children, innerRef }) {
  const id = useId()
  return (
    <section ref={innerRef} className="border-b border-line last:border-0">
      <button type="button" aria-expanded={open} aria-controls={id} onClick={onToggle} className="flex min-h-12 w-full items-center gap-2 text-left text-sm font-semibold text-ink">
        <span className="flex-1">{title}</span>
        <ChevronDown size={18} strokeWidth={1.6} className={`text-ink3 transition-transform duration-[180ms] ${open ? 'rotate-180' : ''}`} aria-hidden />
      </button>
      {open ? (
        <div id={id} className="pb-[18px]">
          {children}
        </div>
      ) : null}
    </section>
  )
}

const Row = ({ label, children }) => (
  <div className="flex min-h-7 items-baseline justify-between gap-3 text-sm max-lg:min-h-11 max-lg:items-center max-lg:text-[15px]">
    <dt className="shrink-0 text-ink2">{label}</dt>
    <dd className="v-num min-w-0 break-words text-right text-ink">{children}</dd>
  </div>
)
const link = 'relative ml-2 font-semibold text-go underline underline-offset-2 after:absolute after:-inset-x-2 after:-inset-y-2.5'

function NameField({ contact, onSave, autoFocus }) {
  const name = useAutosave(contact.savedName || '', async (v) => {
    if (v.trim()) await onSave(v.trim())
  })
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between">
        <span className="text-sm font-semibold text-ink">Nome</span>
        <SaveStatus status={name.status} onRetry={name.flush} />
      </div>
      <Input
        aria-label="Nome do contato"
        autoFocus={autoFocus}
        value={name.value}
        placeholder={contact.pushName || 'Como você chama este contato'}
        onChange={(e) => name.change(e.target.value)}
        // Apagar tudo e sair não grava vazio: volta o nome de antes.
        onBlur={() => (name.value.trim() ? name.flush() : name.reset())}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      />
    </div>
  )
}

function Notes({ contact, onSave, focusKey }) {
  const ref = useRef(null)
  const notes = useAutosave(contact.notes || '', onSave, { delay: 900 })
  useEffect(() => {
    if (!focusKey) return
    ref.current?.focus()
    ref.current?.scrollIntoView({ block: 'center' })
  }, [focusKey])
  return (
    <Block title="Anotação" action={<SaveStatus status={notes.status} onRetry={notes.flush} />}>
      <Textarea ref={ref} aria-label="Anotação" rows={3} value={notes.value} onChange={(e) => notes.change(e.target.value)} onBlur={notes.flush} placeholder="Só a sua equipe vê" />
    </Block>
  )
}

function About({ contact }) {
  const f = contact.customFields || {}
  const instagram = contact.instagram || f.instagram
  const rows = [
    ['Categoria', f.wa_categoria],
    ['Endereço', f.wa_endereco],
    ['Instagram', instagram && `@${String(instagram).replace(/^@/, '')}${f.instagram_wa_confirmado ? ', confirmado pelo WhatsApp' : ''}`],
    ['Catálogo', f.wa_tem_catalogo && (f.wa_catalogo_itens != null ? `${f.wa_catalogo_itens} itens` : 'Tem catálogo')],
    ['Site', Array.isArray(f.wa_links) && f.wa_links[0]],
    ['Perfil', f.wa_nicho?.fora && `Talvez não seja seu tipo de cliente${f.wa_nicho.reason ? `: ${f.wa_nicho.reason}` : ''}`],
  ].filter(([, v]) => v)
  if (!rows.length && !f.wa_descricao) return null
  return (
    <div className="mt-4">
      {f.wa_descricao ? <p className="mb-2 break-words text-sm text-ink2">{f.wa_descricao}</p> : null}
      <dl>
        {rows.map(([k, v]) => (
          <Row key={k} label={k}>
            {v}
          </Row>
        ))}
      </dl>
    </div>
  )
}

function AdOrigin({ contact }) {
  const m = contact.metaFunnel || {}
  const history = Array.isArray(contact.customFields?.meta_event_history) ? contact.customFields.meta_event_history.slice(0, 6) : []
  const sent = [m.conversationStarted && 'conversa', m.leadQualified && 'contato qualificado', m.quote && 'orçamento', m.purchase && 'venda'].filter(Boolean)
  return (
    <div className="space-y-2 text-sm text-ink2">
      <p>{m.hasAttribution ? 'Este contato chegou por um anúncio seu.' : 'Não dá para saber se este contato chegou por anúncio.'}</p>
      <p>{sent.length ? `Já contado nos anúncios: ${sent.join(', ')}.` : 'Nada contado nos anúncios ainda.'}</p>
      {history.length ? (
        <ul className="space-y-1">
          {history.map((ev, i) => (
            <li key={`${ev.at || i}-${ev.name}`} className="flex items-center gap-2">
              {ev.ok ? <Check size={14} strokeWidth={1.8} className="shrink-0 text-go" role="img" aria-label="Contado" /> : <CircleAlert size={14} strokeWidth={1.6} className="shrink-0 text-warn" role="img" aria-label="Não contado" />}
              <span className="min-w-0 flex-1 truncate">{eventName(ev.name)}</span>
              <span className="v-num shrink-0 text-xs text-ink3">{ev.at ? dayTime(ev.at) : ''}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

/** Dados do contato: coluna no computador, folha no celular. Use com `key` por contato. */
export function ContactPanel({ conversation: c, phone, ai, stages, quadros, agents, members, isOrgOwner, focus, onStage, onCreateStage, onContact, onSaveName, onSaveNotes, onTags, onToggleTag, busyTags, onAgent, onReassign, onDialog, onRefreshAvatar }) {
  const contact = c.contact
  const [folds, setFolds] = useState(() => new Set())
  const [renaming, setRenaming] = useState(false)
  const aiRef = useRef(null)
  const toggleFold = (id) =>
    setFolds((prev) => {
      const next = new Set(prev)
      if (!next.delete(id)) next.add(id)
      return next
    })
  const fold = (id) => ({ open: folds.has(id), onToggle: () => toggleFold(id) })

  useEffect(() => {
    if (focus?.section !== 'ai') return
    setFolds((prev) => new Set(prev).add('ai'))
    requestAnimationFrame(() => aiRef.current?.scrollIntoView({ block: 'start' }))
  }, [focus])

  const phoneNumber = resolveContactPhone(contact)
  const pos = stagePosition(c, stages, quadros)
  const hidden = !phoneNumber && contactNeedsIdentification(contact)
  const sale = contact.purchase
  const aiOn = ai.status.on
  const tags = contact.tags || []
  const nameField = <NameField contact={contact} onSave={onSaveName} autoFocus={renaming} />

  const next = (
    <Block title="Próximo passo" action={contact.reminders?.length ? <IconButton icon={Plus} size={18} label="Criar lembrete" className="-my-2 -mr-2" onClick={() => onDialog({ type: 'reminder' })} /> : null}>
      {contact.reminders?.length ? (
        <div className="flex gap-2.5">
          <CalendarClock size={18} strokeWidth={1.6} className="mt-2 shrink-0 text-go" aria-hidden />
          <div className="min-w-0 flex-1">
            <PendingReminders contact={contact} onContact={onContact} />
          </div>
        </div>
      ) : (
        <Button size="sm" variant="secondary" onClick={() => onDialog({ type: 'reminder' })}>
          Criar lembrete
        </Button>
      )}
    </Block>
  )

  return (
    <div>
      {phone ? (
        <>
          <div className="flex items-center gap-3">
            <UserAvatar name={contactTitle(contact)} src={contact.avatarUrl} size="list" className="!h-12 !w-12" contactId={contact.id} onRefreshAvatar={onRefreshAvatar} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-lg font-semibold leading-6 text-ink">{contactTitle(contact)}</p>
              <p className="v-num text-sm text-ink2">{phoneNumber ? formatPhoneBr(phoneNumber) : 'Número escondido'}</p>
            </div>
            <IconButton icon={Pencil} label="Mudar nome" active={renaming} onClick={() => setRenaming((v) => !v)} />
          </div>
          {renaming ? <div className="mt-3">{nameField}</div> : null}
          <div className="mt-4 grid grid-cols-2 gap-2">
            <Button onClick={() => onDialog({ type: 'sale' })}>Registrar venda</Button>
            <Button variant="secondary" onClick={() => onDialog({ type: 'reminder' })}>
              Lembrete
            </Button>
          </div>
        </>
      ) : null}
      {hidden ? (
        <div className="space-y-3 border-b border-line py-[18px]">
          <p className="text-sm text-ink2">O WhatsApp escondeu o número deste contato. Dê um nome para achar depois.</p>
          {phone && renaming ? null : nameField}
        </div>
      ) : null}
      {next}

      <Block title="Negócio">
        <StagePicker value={c.kanbanStageId} stages={stages} quadros={quadros} onChange={onStage} onCreate={onCreateStage}>
          {(props) => phone ? (
            <button type="button" {...props} className="mb-1.5 flex min-h-[60px] w-full items-center gap-3 rounded-xl border border-field bg-bg px-3.5 py-2.5 text-left active:bg-s2">
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-2">
                  <span className="sr-only">Etapa: </span>
                  <b className="truncate text-base font-semibold text-ink">{stageName(c, pos)}</b>
                  {pos?.index >= 0 ? <span className="v-num ml-auto shrink-0 text-sm text-ink2">{pos.index + 1} de {pos.total}</span> : null}
                </span>
                {pos?.total > 1 ? <Trilho total={pos.total} index={pos.index} won={Boolean(sale?.amount)} lost={isLostStage(pos.current?.name)} className="mt-2" /> : null}
              </span>
              <ChevronDown size={20} strokeWidth={1.6} className="shrink-0 text-ink2" aria-hidden />
            </button>
          ) : (
            <button type="button" {...props} className="flex min-h-8 w-full items-center justify-between gap-3 text-left text-sm">
              <span className="text-ink2">Etapa</span>
              <span className="flex min-w-0 items-center gap-1 text-ink">
                <span className="truncate">{stageName(c, pos)}</span>
                <ChevronRight size={16} strokeWidth={1.6} className="shrink-0 text-ink3" aria-hidden />
              </span>
            </button>
          )}
        </StagePicker>
        <dl>
          <Row label="Orçamento">
            {contact.quote?.amount != null ? money(contact.quote.amount) : <span className="text-ink3">Nenhum</span>}
            <button type="button" className={link} onClick={() => onDialog({ type: 'quote' })}>
              {contact.quote?.amount != null ? 'Mudar' : 'Salvar'}
            </button>
          </Row>
          <Row label="Última compra">
            {sale?.amount != null ? (
              <>
                <span className="font-semibold text-gold">{money(sale.amount)}</span>
                <button type="button" className={link} aria-label="Editar a última venda" onClick={() => onDialog({ type: 'editSale' })}>
                  Editar
                </button>
              </>
            ) : (
              <span className="text-ink3">Ainda não</span>
            )}
          </Row>
          {sale?.ticket ? <Row label="Pedido">{sale.ticket}</Row> : null}
          <Row label="Origem">{contact.metaFunnel?.hasAttribution ? 'Anúncio' : 'Direto no WhatsApp'}</Row>
          {contact.createdAt ? <Row label="Primeiro contato">{new Date(contact.createdAt).toLocaleDateString('pt-BR', { day: 'numeric', month: 'short', year: 'numeric' }).replace(/ de /g, ' ').replace('.', '')}</Row> : null}
        </dl>
        <button type="button" onClick={() => onDialog({ type: 'history' })} className="mt-1.5 inline-flex min-h-9 items-center gap-2 text-sm font-semibold text-go hover:underline max-lg:min-h-11">
          <History size={16} strokeWidth={1.6} aria-hidden /> Ver histórico
        </button>
      </Block>

      <Block title="Tags" action={phone ? null : <IconButton icon={Plus} size={18} label="Adicionar tag" className="-my-2 -mr-2" onClick={onTags} />}>
        {tags.length ? (
          <ul className="flex flex-wrap gap-1.5 max-lg:gap-2">
            {tags.map((t) => (
              <li key={t.id} className="flex max-w-full items-center rounded-lg border border-line bg-s2 text-sm font-medium text-ink max-lg:rounded-xl max-lg:border-field max-lg:bg-bg max-lg:text-[15px]">
                <button type="button" aria-label={`${t.name}, mudar tags`} onClick={onTags} className="flex h-8 min-w-0 items-center gap-2 rounded-l-lg pl-2.5 pr-1 hover:underline focus-visible:-outline-offset-2 max-lg:h-11 max-lg:pl-3.5">
                  <TagDot color={t.color} />
                  <span className="truncate">{t.name}</span>
                </button>
                <button type="button" aria-label={`Tirar ${t.name}`} title={`Tirar ${t.name}`} disabled={busyTags.has(t.id)} onClick={() => onToggleTag(t)} className="grid h-8 w-7 shrink-0 place-items-center rounded-r-lg text-ink3 hover:text-ink focus-visible:-outline-offset-2 disabled:opacity-45 max-lg:h-11 max-lg:w-11 max-lg:text-ink2">
                  <X size={phone ? 18 : 14} strokeWidth={1.8} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        ) : phone ? null : (
          <p className="text-sm text-ink3">Nenhuma tag.</p>
        )}
        {phone ? (
          <button type="button" onClick={onTags} className={`flex h-11 items-center gap-2 rounded-xl border border-dashed border-field px-3.5 text-[15px] font-medium text-ink active:bg-s2 ${tags.length ? 'mt-2' : ''}`}>
            <Plus size={18} strokeWidth={1.8} aria-hidden /> Adicionar tag
          </button>
        ) : null}
      </Block>

      <Notes contact={contact} onSave={onSaveNotes} focusKey={focus?.section === 'notes' ? focus.at : 0} />

      <Block title="Agente de IA" action={<Toggle checked={aiOn} onChange={ai.setOn} disabled={ai.busy || !ai.ready || ai.status.blocked} ariaLabel="Agente de IA nesta conversa" />}>
        <p className="text-sm text-ink2">
          {ai.status.text}
        </p>
        {c.aiEnabled && agents.length ? (
          <div className="mt-2.5">
            <Select aria-label="Qual agente atende" value={c.aiAgentId || ''} onChange={(e) => onAgent(e.target.value || null)}>
              <option value="">Agente padrão</option>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </div>
        ) : null}
      </Block>

      {ai.panel ? (
        <Fold title="Atendimento por IA" innerRef={aiRef} {...fold('ai')}>
          <AgentDetails ai={ai} />
        </Fold>
      ) : null}
      {isOrgOwner && members.length > 1 ? (
        <Fold title="Vendedor" {...fold('seller')}>
          <Select aria-label="Vendedor" value={c.userId || ''} onChange={(e) => e.target.value && e.target.value !== c.userId && onReassign(e.target.value)}>
            {members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.name || m.email}
                {m.role === 'OWNER' ? ' (dono)' : ''}
              </option>
            ))}
          </Select>
          <p className="mt-2 text-xs text-ink3">A conversa muda para a lista de quem você escolher.</p>
        </Fold>
      ) : null}
      <Fold title="Sobre o contato" {...fold('about')}>
        {hidden || phone ? null : nameField}
        <dl className="mt-3">
          <Row label="Telefone">{phoneNumber ? formatPhoneBr(phoneNumber) : 'Escondido pelo WhatsApp'}</Row>
          {contact.pushName ? <Row label="Nome no WhatsApp">{contact.pushName}</Row> : null}
        </dl>
        <About contact={contact} />
      </Fold>
      <Fold title="Origem do anúncio" {...fold('ads')}>
        <AdOrigin contact={contact} />
      </Fold>
    </div>
  )
}
