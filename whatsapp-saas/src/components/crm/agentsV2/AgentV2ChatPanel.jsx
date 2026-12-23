import { Bot, CalendarClock, FastForward, MessageCircleReply, Pause, PowerOff, Sparkles, Undo2, UserCheck } from 'lucide-react'
import { Button } from '../../common/Button.jsx'
import { Menu } from '../../common/Menu.jsx'
import { Select } from '../../common/Select.jsx'
import { dayTime } from '../../../lib/relativeTime.js'
import { plainAi } from '../../chat/useAiPanel.js'
import SdrAutoContinueBanner from '../SdrAutoContinueBanner.jsx'
import SdrDraftPanel from '../SdrDraftPanel.jsx'

const EVENT_LABEL = {
  resposta: 'Respondeu',
  abertura: 'Mandou a primeira mensagem',
  follow_up: 'Retomou a conversa',
  marco: 'Retomou no dia combinado',
  escalou: 'Passou para uma pessoa',
  erro: 'Não conseguiu responder',
  ignorado: 'Não respondeu',
  pausa_humana: 'Parou porque uma pessoa respondeu',
  rascunho_aprovado: 'Sugestão aprovada',
  controle_chat: 'Mudança feita aqui',
  estagio_sincronizado: 'Mudou de passo',
  anti_loop: 'Parou para não repetir mensagens',
  sem_chave: 'Sem chave de IA',
  ab_conversao: 'Cliente comprou',
  audio_enviado: 'Mandou áudio',
  audio_em_texto: 'Mandou texto no lugar do áudio',
}
const MODES = [
  ['', 'Usar o padrão do agente'],
  ['rascunho', 'Só sugerir aqui'],
  ['auto', 'Responder sozinho aqui'],
]

function aiMenuItems(ai, { onShowDetails }) {
  const { panel, suggestion, sdr, name } = ai
  const situation = ai.status
  const off = situation.human || situation.off
  const mode = panel?.state?.modeOverride || ''
  return [
    suggestion && { label: `Enviar e deixar ${name === 'A IA' ? 'a IA' : name} seguir`, icon: FastForward, onSelect: () => ai.approve(suggestion.text, { follow: true }) },
    panel && suggestion && !off && { label: 'Assumir a conversa', icon: UserCheck, onSelect: () => ai.control('assumir') },
    panel && !off && !situation.paused && { label: `Pausar ${name} por 24 h`, icon: Pause, onSelect: () => ai.control('pausar', { hours: 24 }) },
    panel && { label: 'Ver retomadas agendadas', icon: CalendarClock, onSelect: onShowDetails },
    // Na IA do SDR, assumir e desligar são a mesma coisa: um botão só.
    panel && !sdr && !situation.off && { label: 'Desligar nesta conversa', icon: PowerOff, onSelect: () => ai.control('desligar') },
    panel && !(sdr && off) && { divider: true },
    ...(panel && !(sdr && off) ? MODES.map(([value, label], i) => ({ label, icon: [Bot, MessageCircleReply, Sparkles][i], checked: mode === value, onSelect: () => ai.control('modo', { mode: value || null }) })) : []),
  ].filter(Boolean)
}

/** A faixa única da IA acima do campo: sugestão pendente ou quem está atendendo. */
export function AgentV2ChatPanel({ ai, onShowDetails }) {
  const { panel, suggestion, name } = ai
  const menu = <Menu label={`Opções de ${name}`} title={name} items={aiMenuItems(ai, { onShowDetails })} disabled={ai.busy} />
  if (suggestion) return <SdrDraftPanel ai={ai} menu={menu} />
  if (!panel) return <SdrAutoContinueBanner ai={ai} />
  const s = ai.status
  const back = s.human || s.off || s.paused
  return (
    <div className="flex min-h-9 items-center gap-2 text-sm">
      <Bot size={18} strokeWidth={1.6} className={`shrink-0 ${s.tone === 'go' ? 'text-go' : 'text-ink3'}`} aria-hidden />
      <span className="min-w-0 flex-1 truncate text-ink2">{s.text}</span>
      {s.blocked ? null : back ? (
        <Button size="sm" variant="secondary" disabled={ai.busy} onClick={() => ai.setOn(true)}>
          <Undo2 size={16} strokeWidth={1.6} className="max-lg:hidden" aria-hidden /> {s.paused || s.off ? 'Ligar de novo' : `Devolver para ${name}`}
        </Button>
      ) : (
        <Button size="sm" variant="secondary" disabled={ai.busy} onClick={() => ai.control('assumir')}>
          <UserCheck size={16} strokeWidth={1.6} className="max-lg:hidden" aria-hidden /> Assumir
        </Button>
      )}
      {menu}
    </div>
  )
}

const pendingLabel = (p) => {
  if (p.kind === 'agent') return 'Resposta'
  if (p.actionPayload?.marco) return `Combinado${p.actionPayload.motivo ? `: ${plainAi(p.actionPayload.motivo)}` : ''}`
  return `Retomada ${Number(p.actionPayload?.touchIndex || 0) + 1}${p.actionPayload?.angulo ? `: ${plainAi(p.actionPayload.angulo)}` : ''}`
}
const eventDetail = (e) =>
  (e.payload?.acoes || []).map((a) => [a.input?.tag && `tag ${a.input.tag}`, a.input?.estagio && `passo ${plainAi(a.input.estagio)}`, a.ok === false && 'não deu certo'].filter(Boolean).join(', ')).filter(Boolean).join('; ') || plainAi(e.payload?.motivo || e.payload?.erro)

/** "Atendimento por IA" na ficha: passo, agenda, o que descobriu e o que fez. */
export function AgentDetails({ ai }) {
  const { panel, sdr, busy } = ai
  if (!panel) return null
  const st = panel.state || {}
  const fields = Object.entries(st.ficha || {}).filter(([, v]) => v != null && v !== '')
  return (
    <div className="space-y-4 text-sm">
      <p className="text-ink2">{ai.status.text}</p>
      {sdr ? null : (
        <Select label="Passo da conversa" value={st.stageKey || ''} disabled={busy} onChange={(e) => ai.setStage(e.target.value)}>
          {panel.stages.map((s) => (
            <option key={s.key} value={s.key}>
              {s.nome}
            </option>
          ))}
        </Select>
      )}
      <div>
        <p className="font-semibold text-ink">Agendado</p>
        {panel.pending?.length ? (
          <ul>
            {panel.pending.map((p) => (
              <li key={p.id} className="border-b border-line py-2 last:border-0">
                <span className="block text-ink">{pendingLabel(p)}</span>
                <span className="v-num block text-xs text-ink3">{dayTime(p.scheduledAt)}</span>
                {p.kind === 'agent_fu' ? (
                  <span className="-ml-3 flex">
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => ai.postponeNext(p)}>
                      Adiar 1 dia
                    </Button>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => ai.cancelNext(p)}>
                      Cancelar
                    </Button>
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-ink3">Nada agendado.</p>
        )}
      </div>
      {fields.length ? (
        <div>
          <p className="mb-1 font-semibold text-ink">O que descobriu</p>
          <dl className="space-y-1">
            {fields.map(([k, v]) => (
              <div key={k} className="flex justify-between gap-3">
                <dt className="text-ink3 first-letter:uppercase">{plainAi(k)}</dt>
                <dd className="min-w-0 break-words text-right text-ink">{plainAi(typeof v === 'object' ? Object.values(v).join(', ') : v)}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}
      {st.notas?.length ? (
        <div>
          <p className="mb-1 font-semibold text-ink">Anotações da IA</p>
          {st.notas.map((n, i) => (
            <p key={i} className="break-words text-ink2">
              {typeof n === 'string' ? n : n?.texto || n?.text || ''}
            </p>
          ))}
        </div>
      ) : null}
      <div>
        <p className="mb-1 font-semibold text-ink">O que fez</p>
        {panel.events?.length ? (
          <ul className="vg-scrollbar max-h-56 space-y-2 overflow-y-auto">
            {panel.events.map((e) => {
              const detail = eventDetail(e)
              return (
                <li key={e.id}>
                  <span className={`block ${e.type === 'erro' ? 'text-err' : 'text-ink'}`}>{plainAi(e.rotulo) || EVENT_LABEL[e.type] || plainAi(e.type)}</span>
                  <span className="block break-words text-xs text-ink3">
                    {dayTime(e.createdAt)}
                    {detail ? `, ${detail}` : ''}
                  </span>
                </li>
              )
            })}
          </ul>
        ) : (
          <p className="text-ink3">Nada ainda.</p>
        )}
      </div>
    </div>
  )
}
