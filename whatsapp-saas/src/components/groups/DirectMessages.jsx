import { useRef, useState } from 'react'
import { Paperclip, Plus, Search, X } from 'lucide-react'
import { Button, IconButton } from '../common/Button.jsx'
import { Input } from '../common/Input.jsx'
import { revokeMediaPreviewUrl } from '../common/MediaPreview.jsx'
import { Modal } from '../common/Modal.jsx'
import { ListSkeleton } from '../common/Skeleton.jsx'
import { ErrorState, Notice } from '../common/States.jsx'
import { Textarea } from '../common/Textarea.jsx'
import { Toggle } from '../common/Toggle.jsx'
import { UserAvatar } from '../common/UserAvatar.jsx'
import { getGroupX1Deliveries, testGroupX1 } from '../../services/api.js'
import { showPhone } from '../../lib/money.js'
import { Attachment, readAttachment } from '../automations/AttachMedia.jsx'
import { matches } from '../automations/GroupPicker.jsx'
import { clock, errText, hasMedia, MEDIA_LABEL, whenText } from '../automations/sendForm.js'
import { useResource } from '../automations/useResource.js'
import { Fold, Setting, useFolds } from './Fold.jsx'
import { emptyVariation, MAX_VARIATIONS, MIN_WAIT, SAMPLES, variationFilled } from './groupConfig.js'

const ACCEPT = 'image/*,video/mp4,video/quicktime,audio/*,application/pdf'
export const KINDS = {
  join: { flag: 'sendX1OnJoin', title: 'Mensagem de entrada', effect: 'Quem entra no grupo recebe esta mensagem no privado.' },
  leave: { flag: 'sendX1OnLeave', title: 'Mensagem de saída', effect: 'Quem sai do grupo recebe esta mensagem no privado.' },
}

function Variation({ index, value, onChange, onRemove, kind, error }) {
  const fileRef = useRef(null)
  const [reading, setReading] = useState(false)
  const [fileError, setFileError] = useState('')
  async function pick(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setReading(true)
    const { patch, error: bad } = await readAttachment(file, { audio: true })
    setReading(false)
    setFileError(bad || '')
    if (!patch) return
    revokeMediaPreviewUrl(value.mediaPreviewUrl)
    onChange(patch)
  }
  return (
    <div className="space-y-2">
      <div className="flex min-h-9 items-center gap-1">
        <span className="flex-1 text-sm font-semibold">Variação {index + 1}</span>
        <IconButton icon={Paperclip} size={18} label={`${hasMedia(value) ? 'Trocar' : 'Anexar'} arquivo na variação ${index + 1}`} disabled={reading} onClick={() => fileRef.current?.click()} />
        {onRemove ? <IconButton icon={X} size={18} label={`Tirar variação ${index + 1}`} onClick={onRemove} /> : null}
        <input ref={fileRef} type="file" accept={ACCEPT} onChange={pick} hidden aria-label={`Arquivo da variação ${index + 1}, ${KINDS[kind].title}`} />
      </div>
      <Textarea aria-label={`${KINDS[kind].title}, variação ${index + 1}`} rows={3} value={value.text} error={error} placeholder={SAMPLES[kind][0]} onChange={(e) => onChange({ text: e.target.value })} />
      {reading ? <p role="status" className="text-sm text-ink2">Lendo o arquivo…</p> : null}
      {fileError ? <p role="alert" className="text-sm text-err">{fileError}</p> : null}
      <Attachment value={value} onChange={onChange} />
    </div>
  )
}

function KindBlock({ kind, on, block, onFlag, onChange, onTest, errors, disabled, fold }) {
  const { title, effect } = KINDS[kind]
  const list = block.templates
  const filled = list.filter(variationFilled).length
  const setAt = (i, patch) => onChange({ templates: (cur) => cur.map((t, j) => (j === i ? { ...t, ...patch } : t)) })
  const quiet = block.quietHoursEnabled ? `, silêncio das ${clock(block.quietHoursStart)} às ${clock(block.quietHoursEnd)}` : ''
  return (
    <section aria-label={title} className="border-b border-line pb-2 pt-5">
      <Setting title={<span className="text-base">{title}</span>} control={<Toggle checked={on} disabled={disabled} onChange={onFlag} ariaLabel={title} />}>{effect}</Setting>
      <div className="mt-4 space-y-4 lg:max-w-2xl">
        {list.map((t, i) => (
          <Variation key={i} index={i} kind={kind} value={t} error={i === 0 ? errors?.text : undefined} onChange={(p) => setAt(i, p)} onRemove={list.length > 1 ? () => onChange({ templates: (cur) => cur.filter((_, j) => j !== i) }) : null} />
        ))}
        <p className="text-xs text-ink3">{list.length > 1 ? 'Cada pessoa recebe uma delas, sorteada.' : 'Com mais de uma variação, cada pessoa recebe uma sorteada. Textos diferentes diminuem o risco de bloqueio.'}</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" disabled={list.length >= MAX_VARIATIONS} onClick={() => onChange({ templates: (cur) => [...cur, emptyVariation()] })}><Plus size={18} strokeWidth={1.6} aria-hidden />Adicionar variação</Button>
          {filled < MAX_VARIATIONS ? (
            <Button
              variant="ghost"
              onClick={() =>
                onChange({
                  templates: (cur) => {
                    const mine = cur.filter(variationFilled)
                    const more = SAMPLES[kind].filter((s) => !mine.some((t) => t.text.trim() === s)).map((s) => emptyVariation(s))
                    return [...mine, ...more].slice(0, MAX_VARIATIONS)
                  },
                })
              }
            >
              Completar com exemplos
            </Button>
          ) : null}
          <Button variant="ghost" onClick={onTest}>Enviar teste</Button>
        </div>
      </div>
      <div className="mt-3 [&>section]:border-b-0">
        <Fold title="Mais opções" summary={`Espera de ${block.minDelaySec} a ${block.maxDelaySec} segundos${quiet}`} error={errors?.wait || errors?.max || errors?.quiet} {...fold}>
          <div className="grid gap-4 sm:grid-cols-3">
            <Input label="Espera mínima (s)" type="number" min={0} inputMode="numeric" value={block.minDelaySec} error={errors?.wait} onChange={(e) => onChange({ minDelaySec: e.target.value })} />
            <Input label="Espera máxima (s)" type="number" min={0} inputMode="numeric" value={block.maxDelaySec} onChange={(e) => onChange({ maxDelaySec: e.target.value })} />
            <Input label="Máximo por pessoa" type="number" min={1} inputMode="numeric" value={block.maxX1PerUser24h} error={errors?.max} onChange={(e) => onChange({ maxX1PerUser24h: e.target.value })} />
          </div>
          <p className={`text-xs ${Number(block.minDelaySec) < MIN_WAIT ? 'text-warn' : 'text-ink3'}`}>O máximo vale para 24 horas. Menos de {MIN_WAIT} segundos de espera aumenta o risco de bloqueio.</p>
          <Setting title="Horário de silêncio" control={<Toggle checked={block.quietHoursEnabled} onChange={(quietHoursEnabled) => onChange({ quietHoursEnabled })} ariaLabel={`Horário de silêncio, ${title.toLowerCase()}`} />}>Nada é enviado neste horário.</Setting>
          {block.quietHoursEnabled ? (
            <div className="grid max-w-sm grid-cols-2 gap-3">
              <Input label="Das" type="time" value={block.quietHoursStart} error={errors?.quiet} onChange={(e) => onChange({ quietHoursStart: e.target.value })} />
              <Input label="Até" type="time" value={block.quietHoursEnd} onChange={(e) => onChange({ quietHoursEnd: e.target.value })} />
            </div>
          ) : null}
        </Fold>
      </div>
    </section>
  )
}

/** Escolhe a pessoa e confirma na mesma janela: o destinatário fica escrito antes do botão. */
function TestModal({ groupId, kind, members, onSent, onClose }) {
  const [q, setQ] = useState('')
  const [who, setWho] = useState(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const digits = q.replace(/\D/g, '')
  const found = members.filter((m) => m.status !== 'saiu' && (!q.trim() || matches(m.name, q) || (digits && String(m.phone || '').includes(digits))))
  const nameOf = (m) => m.name || showPhone(m.phone) || 'Sem nome'
  async function send() {
    setSending(true)
    setError('')
    try {
      const { data } = await testGroupX1(groupId, { kind, participantJid: who.participantJid || who.id })
      if (data?.delivery?.status === 'failed') throw { response: { data: { message: data.delivery.error } } }
      onSent(nameOf(who))
    } catch (err) {
      setError(errText(err?.response?.data?.message ? err : { ...err, response: err?.response && { data: { ...err.response.data, message: err.response.data?.delivery?.error } } }, 'O teste não saiu.'))
      setSending(false)
    }
  }
  return (
    <Modal
      isOpen
      onClose={sending ? () => {} : onClose}
      title={`Testar ${KINDS[kind].title.toLowerCase()}`}
      footer={<><Button variant="ghost" onClick={onClose} disabled={sending}>Cancelar</Button><Button onClick={send} disabled={!who} loading={sending}>Enviar agora</Button></>}
    >
      <Input icon={Search} type="search" aria-label="Buscar participante" placeholder="Quem recebe o teste" value={q} onChange={(e) => setQ(e.target.value)} />
      <ul role="radiogroup" aria-label="Quem recebe" className="mt-2 h-60 overflow-y-auto vg-scrollbar">
        {found.slice(0, 40).map((m) => (
          <li key={m.id}>
            <button type="button" role="radio" aria-checked={who?.id === m.id} onClick={() => setWho(m)} className={`flex min-h-12 w-full items-center gap-3 rounded-lg px-2 text-left text-sm focus-visible:-outline-offset-2 ${who?.id === m.id ? 'bg-sel shadow-[inset_0_0_0_1px_var(--v-go)]' : 'hover:bg-s2'}`}>
              <UserAvatar name={m.name} src={m.avatar} size="sm" autoFetch={false} />
              <span className="min-w-0 flex-1 truncate font-semibold">{nameOf(m)}</span>
              <span className="v-num shrink-0 text-xs text-ink3">{showPhone(m.phone)}</span>
            </button>
          </li>
        ))}
        {found.length ? null : <li className="py-6 text-center text-sm text-ink2">Ninguém com esse nome ou telefone.</li>}
      </ul>
      <p className="mt-3 min-h-5 text-sm" aria-live="polite">{who ? `Vai para ${nameOf(who)}, no privado, agora.` : <span className="text-ink2">Escolha uma pessoa. A mensagem é enviada de verdade.</span>}</p>
      {error ? <p role="alert" className="mt-2 text-sm text-err">{error}</p> : null}
    </Modal>
  )
}

const DELIVERY = { sent: 'Enviada', pending: 'Na fila', processing: 'Enviando', failed: 'Falhou', skipped: 'Não enviada' }

function Deliveries({ groupId }) {
  const log = useResource(() => getGroupX1Deliveries(groupId, 30).then((r) => r.data.deliveries || []))
  if (log.error && !log.data) return <ErrorState onRetry={log.reload} className="!py-6" />
  if (!log.data) return <ListSkeleton rows={4} avatar={false} />
  return (
    <>
      {log.data.length ? (
        <ul>
          {log.data.map((d) => (
            <li key={d.id} className="border-b border-line py-2.5 text-sm">
              <div className="flex items-baseline gap-3">
                <b className="min-w-0 flex-1 truncate font-semibold">{d.participantName || showPhone(d.phone || String(d.participantJid || '').split('@')[0]) || 'Sem nome'}</b>
                <span className="v-num shrink-0 text-xs text-ink3">{whenText(d.sentAt || d.createdAt)}</span>
              </div>
              <p className="text-ink2"><span className={d.status === 'failed' ? 'text-err' : ''}>{DELIVERY[d.status] || 'Na fila'}</span>, {d.kind === 'leave' ? 'saída' : 'entrada'}{d.source === 'test' ? ', teste' : ''}{d.mediaType && d.mediaType !== 'none' ? `, ${(MEDIA_LABEL[d.mediaType] || 'arquivo').toLowerCase()}` : ''}</p>
              {d.error ? <p className="text-ink2">{d.error}</p> : d.bodyPreview || d.body ? <p className="truncate text-ink3">{d.bodyPreview || d.body}</p> : null}
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-ink2">Nenhuma mensagem enviada ainda.</p>}
      <Button variant="ghost" onClick={log.reload} loading={log.loading}>Atualizar</Button>
    </>
  )
}

export function DirectMessages({ groupId, following, onFollow, followBusy, direct, setDirect, errors, dirty, members, onTested, toast }) {
  const fold = useFolds()
  const [testing, setTesting] = useState(null)
  const [sent, setSent] = useState(0)
  const change = (kind, patch) =>
    setDirect((d) => {
      const { templates, ...rest } = patch
      return { ...d, [kind]: { ...d[kind], ...rest, ...(templates && { templates: templates(d[kind].templates) }) } }
    })
  return (
    <div className="pt-3">
      {following ? null : (
        <Notice title="Este grupo não está sendo acompanhado" action={<Button variant="secondary" onClick={onFollow} loading={followBusy}>Acompanhar</Button>}>
          Acompanhe para ligar as mensagens de entrada e saída.
        </Notice>
      )}
      {['join', 'leave'].map((kind) => (
        <KindBlock
          key={kind}
          kind={kind}
          block={direct[kind]}
          on={following && direct[KINDS[kind].flag]}
          disabled={!following}
          errors={errors[kind]}
          fold={fold(kind)}
          onFlag={(v) => setDirect((d) => ({ ...d, [KINDS[kind].flag]: v }))}
          onChange={(p) => change(kind, p)}
          onTest={() => (dirty ? toast.info('Salve antes de testar. O teste usa a mensagem salva.') : setTesting(kind))}
        />
      ))}
      <Fold title="Mensagens enviadas" summary="Últimas 30" {...fold('log')}>
        <Deliveries key={sent} groupId={groupId} />
      </Fold>
      {testing ? (
        <TestModal
          groupId={groupId}
          kind={testing}
          members={members}
          onClose={() => setTesting(null)}
          onSent={(name) => {
            onTested(testing, name)
            setTesting(null)
            setSent((n) => n + 1)
            toast.success(`Teste enviado para ${name}.`)
          }}
        />
      ) : null}
    </div>
  )
}
