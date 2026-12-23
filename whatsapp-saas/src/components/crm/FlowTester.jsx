import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight, Play, Search } from 'lucide-react'
import { Button } from '../common/Button.jsx'
import { Input } from '../common/Input.jsx'
import { Modal } from '../common/Modal.jsx'
import { ErrorState } from '../common/States.jsx'
import { ListSkeleton } from '../common/Skeleton.jsx'
import { UserAvatar } from '../common/UserAvatar.jsx'
import { FlowPreview } from './FlowPreview.jsx'
import { serverMessage } from './funnel/funnelHelpers.js'
import { contactSubtitle, contactTitle } from '../../lib/contactDisplay.js'
import { buildFlowApiPayload } from '../../lib/flowMedia.js'
import { getCrmConversations, testCrmFlow, testCrmFlowDraft } from '../../services/api.js'

const DONE = { send_message: 'mensagem enviada', add_tag: 'tag posta', remove_tag: 'tag tirada', move_stage: 'conversa movida', assign_ai: 'atendimento por IA ligado', set_status: 'situação mudada', stop_flows: 'fluxos parados' }
const doneText = (detail) => {
  const seen = (detail || []).map((d) => {
    const [type, extra] = String(d).split(':')
    return DONE[type] ? (extra === 'queued' ? `${DONE[type]} (na fila)` : DONE[type]) : ''
  })
  const text = seen.filter(Boolean).join(', ')
  return text ? `${text.charAt(0).toUpperCase()}${text.slice(1)}.` : ''
}

/** Escolher a conversa, confirmar para quem vai e enviar o teste de verdade. */
export function FlowTestModal({ isOpen, onClose, ...rest }) {
  return isOpen ? <TestDialog onClose={onClose} {...rest} /> : null
}

function TestDialog({ onClose, flow, flowId, payload, ctx, waConnected = true }) {
  const [query, setQuery] = useState('')
  const [list, setList] = useState({ state: 'loading', rows: [] })
  const [round, setRound] = useState(0)
  const [target, setTarget] = useState(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)

  useEffect(() => {
    if (!waConnected) return undefined
    let live = true
    const q = query.trim()
    const timer = setTimeout(
      () => {
        getCrmConversations({ limit: 30, includeTotal: 0, ...(q ? { q } : null) })
          .then(({ data }) => live && setList({ state: 'ready', rows: data?.conversations || [] }))
          .catch(() => live && setList((l) => ({ ...l, state: 'error' })))
      },
      q ? 300 : 0,
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [query, round, waConnected])

  const name = target ? contactTitle(target.contact) : ''
  const send = async () => {
    setSending(true)
    setError('')
    try {
      const { data } = payload || !flowId ? await testCrmFlowDraft(payload || buildFlowApiPayload(flow), target.id) : await testCrmFlow(flowId, target.id)
      setResult(data || {})
    } catch (err) {
      setError(serverMessage(err, 'Não deu para enviar o teste.'))
    } finally {
      setSending(false)
    }
  }

  if (!waConnected) {
    return (
      <Modal isOpen onClose={onClose} title="Testar fluxo" size="sm" footer={<Link to="/dashboard/connect" className="inline-flex h-9 items-center rounded-lg bg-primary px-3.5 text-sm font-semibold text-on-primary hover:bg-primary-hover max-lg:h-11">Conectar WhatsApp</Link>}>
        <p className="text-sm text-ink2 max-lg:text-base">Conecte o WhatsApp para testar.</p>
      </Modal>
    )
  }
  if (result) {
    return (
      <Modal
        isOpen
        onClose={onClose}
        title={result.detail && !result.detail.length ? 'Nada foi enviado' : 'Teste enviado'}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>Fechar</Button>
            <Link to={`/dashboard/chat?c=${encodeURIComponent(result.conversationId || target.id)}`} className="inline-flex h-9 items-center rounded-lg bg-primary px-3.5 text-sm font-semibold text-on-primary hover:bg-primary-hover max-lg:h-11 max-lg:text-[15px]">
              Abrir conversa
            </Link>
          </>
        }
      >
        <p role="status" className="text-sm text-ink2 max-lg:text-base">{result.detail && !result.detail.length ? result.message || 'Nenhum passo rodou. Confira se o fluxo tem mensagem.' : <>Confira na conversa com {name}. {doneText(result.detail)}</>}</p>
      </Modal>
    )
  }
  if (target) {
    return (
      <Modal
        isOpen
        onClose={sending ? () => {} : onClose}
        dismissible={!sending}
        title={`Enviar teste para ${name}?`}
        size="sm"
        footer={
          <>
            <Button variant="ghost" disabled={sending} onClick={() => { setTarget(null); setError('') }}>Voltar</Button>
            <Button loading={sending} onClick={send}>{sending ? 'Enviando' : 'Enviar teste'}</Button>
          </>
        }
      >
        <p className="text-sm text-ink2 max-lg:text-base">Envia mensagens de verdade para <b className="font-semibold text-ink">{name}</b> agora, mesmo que a pessoa não se encaixe nas regras do fluxo.</p>
        <div className="mt-4"><FlowPreview flow={payload || flow} {...ctx} /></div>
        {error ? <p role="alert" className="mt-3 text-sm text-err">{error}</p> : null}
      </Modal>
    )
  }
  return (
    <Modal isOpen onClose={onClose} title="Testar em qual conversa?" size="md">
      <Input icon={Search} aria-label="Buscar conversa" placeholder="Buscar por nome ou telefone" data-autofocus="" value={query} onChange={(e) => setQuery(e.target.value)} />
      <div className="mt-3 min-h-[280px]">
        {list.state === 'error' ? (
          <ErrorState title="Não deu para carregar as conversas" onRetry={() => { setList({ state: 'loading', rows: [] }); setRound((n) => n + 1) }} />
        ) : list.state === 'loading' ? (
          <ListSkeleton rows={5} avatar />
        ) : list.rows.length ? (
          <ul>
            {list.rows.map((c) => (
              <li key={c.id} className="border-t border-line first:border-t-0">
                <button type="button" onClick={() => setTarget(c)} className="flex min-h-14 w-full items-center gap-3 rounded-lg px-1 py-2 text-left hover:bg-s2 focus-visible:-outline-offset-2">
                  <UserAvatar name={contactTitle(c.contact)} src={c.contact?.avatarUrl} size="sm" autoFetch={false} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold max-lg:text-base">{contactTitle(c.contact)}</span>
                    <span className="block truncate text-sm text-ink2">{contactSubtitle(c.contact) || c.lastMessagePreview || 'Sem mensagens'}</span>
                  </span>
                  <ChevronRight size={18} strokeWidth={1.6} className="shrink-0 text-ink3" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="py-12 text-center text-sm text-ink2">{query.trim() ? 'Nenhuma conversa com esse nome.' : 'Nenhuma conversa ainda.'}</p>
        )}
      </div>
    </Modal>
  )
}

/** Botão que abre o teste. `testDraft` usa o que está no formulário, mesmo sem salvar. */
export function FlowTester({ flow, flowId, waConnected = true, testDraft = false }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        <Play size={18} strokeWidth={1.6} aria-hidden /> Testar
      </Button>
      <FlowTestModal isOpen={open} onClose={() => setOpen(false)} flow={flow} flowId={testDraft ? null : flowId} waConnected={waConnected} />
    </>
  )
}
