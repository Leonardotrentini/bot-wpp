// Quem pediu uma pessoa: contatos que um agente passou para a equipe, e avisos internos que não chegaram.
import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Hand } from 'lucide-react'
import { Button } from '../common/Button.jsx'
import { ConfirmModal, Modal } from '../common/Modal.jsx'
import { Notice } from '../common/States.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { useAttention } from '../../contexts/AttentionContext.jsx'
import { dayTime, sinceMinutes } from '../../lib/relativeTime.js'
import { getCrmWaiting, closeCrmWaiting, handleCrmFailedAlert } from '../../services/api.js'

const SEM_AVISO = {
  sem_destinatario: 'ninguém cadastrado para receber o aviso',
  sem_aviso: 'nenhum aviso foi enviado no WhatsApp',
  raul_nao_recebeu: 'o Raul não recebeu o resumo do contato',
}
const POR_VEZ = 10

const espera = (min) => (min < 1 ? 'agora' : `há ${sinceMinutes(min)}`)
const chatUrl = (id) => `/dashboard/chat?c=${encodeURIComponent(id)}`

function ChatLink({ id, children }) {
  return (
    <Link to={chatUrl(id)} className="font-semibold text-ink underline decoration-line underline-offset-4 hover:decoration-current">
      {children}
    </Link>
  )
}

export function WaitingCard({ isOwner }) {
  const toast = useToast()
  const navigate = useNavigate()
  const { waitingFailed } = useAttention()
  const [data, setData] = useState(null)
  const [error, setError] = useState(false)
  const [open, setOpen] = useState(false)
  const [todos, setTodos] = useState(false)
  const [closing, setClosing] = useState(null)
  const [busy, setBusy] = useState(null)

  const load = useCallback(async () => {
    try {
      const res = await getCrmWaiting()
      setData(res.data)
      setError(false)
    } catch (err) {
      // 403/404: esta conta não tem o recurso.
      setError(![403, 404].includes(err?.response?.status))
    }
  }, [])

  useEffect(() => {
    load()
    const t = setInterval(() => {
      if (!document.hidden) load()
    }, 60000)
    return () => clearInterval(t)
  }, [load])

  async function run(key, fn, okMsg) {
    setBusy(key)
    try {
      const { data: out } = await fn()
      if (out?.ok === false) toast.info('Este aviso já mudou de situação. A lista foi atualizada.')
      else toast.success(okMsg)
      window.dispatchEvent(new Event('vesto:attention'))
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Não deu para concluir. Tente de novo.')
    } finally {
      setBusy(null)
      setClosing(null)
      load()
    }
  }

  const itens = data?.itens || []
  const avisos = data?.avisos || []
  const visiveis = todos ? itens : itens.slice(0, POR_VEZ)
  const falhou = error || (waitingFailed && !data)

  if (!itens.length && !avisos.length && !falhou) return null

  const resumo = itens.slice(0, 2).map((i) => `${i.nome}, ${espera(i.minutos)}.`).join(' ') + (itens.length > 2 ? ` E mais ${itens.length - 2}.` : '')
  // Um pedido só, sem nada a resolver: vai direto para a conversa.
  const atender = () => (itens.length === 1 && !avisos.length && !itens[0].semAviso ? navigate(chatUrl(itens[0].conversationId)) : setOpen(true))

  return (
    <div className="space-y-2.5">
      {falhou && (
        <Notice tone="neutral" action={<Button size="sm" variant="secondary" onClick={load}>Tentar de novo</Button>}>
          Não deu para atualizar quem está esperando. A lista pode estar antiga.
        </Notice>
      )}
      {(itens.length > 0 || avisos.length > 0) && (
        <Notice
          icon={Hand}
          title={itens.length ? (itens.length === 1 ? '1 cliente pediu uma pessoa' : `${itens.length} clientes pediram uma pessoa`) : avisos.length === 1 ? '1 aviso não chegou ao responsável' : `${avisos.length} avisos não chegaram ao responsável`}
          action={
            <Button variant="secondary" onClick={atender}>
              {itens.length ? 'Atender' : 'Ver'}
            </Button>
          }
        >
          {itens.length ? resumo : 'Confira se o número de quem recebe está certo.'}
        </Notice>
      )}

      <Modal isOpen={open && (itens.length > 0 || avisos.length > 0)} onClose={() => setOpen(false)} title="Quem pediu uma pessoa" size="lg">
        <p className="text-sm text-ink2">Sai da lista quando alguém da equipe responde ou encerra o pedido.</p>
        {itens.length > 0 && (
          <ul className="mt-3 divide-y divide-line border-y border-line">
            {visiveis.map((i) => (
              <li key={i.id} className="flex items-center gap-3 py-3">
                <div className="min-w-0 flex-1 text-sm">
                  <p className="text-ink2">
                    <ChatLink id={i.conversationId}>{i.nome}</ChatLink>
                    <span className="v-num">, {espera(i.minutos)}</span>
                    {i.atrasada ? <span className="font-semibold text-warn"> (passou do prazo)</span> : null}
                  </p>
                  <p className="break-words text-ink2">{i.motivo}</p>
                  <p className="text-xs text-ink3">
                    {i.agente}
                    {i.lembretes > 0 && `, ${i.lembretes === 1 ? '1 lembrete enviado' : `${i.lembretes} lembretes enviados`}`}
                  </p>
                  {i.semAviso && <p className="text-xs text-warn">Atenção: {SEM_AVISO[i.semAviso] || 'o aviso não foi enviado'}.</p>}
                </div>
                <Button size="sm" variant="ghost" disabled={Boolean(busy)} onClick={() => setClosing(i)}>
                  Encerrar
                </Button>
                <Button size="sm" variant="secondary" className="max-lg:hidden" onClick={() => navigate(chatUrl(i.conversationId))}>
                  Abrir conversa
                </Button>
              </li>
            ))}
          </ul>
        )}
        {itens.length > POR_VEZ && (
          <Button size="sm" variant="ghost" className="mt-2" onClick={() => setTodos((v) => !v)}>
            {todos ? 'Mostrar menos' : `Mostrar todos (${itens.length})`}
          </Button>
        )}
        {avisos.length > 0 && (
          <section className="mt-6">
            <h3 className="text-base font-semibold text-ink">Avisos que não chegaram ao responsável</h3>
            <ul className="mt-2 divide-y divide-line border-y border-line">
              {avisos.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3">
                  <div className="min-w-0 flex-1 basis-60 text-sm">
                    <p className="text-ink2">
                      <ChatLink id={a.conversationId}>{a.nome}</ChatLink>, {dayTime(a.criadoEm)}
                    </p>
                    <p className="break-words text-ink2">{a.erro || 'Falha no envio'}</p>
                    <p className="text-xs text-ink3">{a.desistiu ? 'Parou de tentar' : a.proximaTentativa ? `Tenta de novo ${dayTime(a.proximaTentativa)}` : 'Reenviando'}</p>
                  </div>
                  {isOwner && (a.desistiu || a.proximaTentativa) && (
                    <div className="flex gap-1">
                      <Button size="sm" variant="ghost" disabled={Boolean(busy)} onClick={() => run(`d${a.id}`, () => handleCrmFailedAlert(a.id, 'dismiss'), 'Aviso dispensado.')}>
                        Dispensar
                      </Button>
                      <Button size="sm" variant="secondary" disabled={Boolean(busy)} loading={busy === `r${a.id}`} onClick={() => run(`r${a.id}`, () => handleCrmFailedAlert(a.id, 'retry'), 'O aviso será reenviado em instantes.')}>
                        Reenviar
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
      </Modal>

      <ConfirmModal
        isOpen={Boolean(closing)}
        onClose={() => setClosing(null)}
        onConfirm={() => run('close', () => closeCrmWaiting(closing.id), 'Pedido encerrado.')}
        title="Encerrar o pedido"
        message={`${closing?.nome || 'O cliente'} sai da lista e os lembretes param. O agente não volta a atender e nada é enviado.`}
        confirmLabel="Encerrar pedido"
        loadingLabel="Encerrando"
        loading={busy === 'close'}
      />
    </div>
  )
}
