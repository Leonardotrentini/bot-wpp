// "Esperando a gente": leads a quem um agente prometeu retorno de uma pessoa, e avisos internos que não chegaram.
import { useCallback, useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Card } from '../common/Card.jsx'
import { Button } from '../common/Button.jsx'
import { ConfirmModal } from '../common/Modal.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { getCrmWaiting, closeCrmWaiting, handleCrmFailedAlert } from '../../services/api.js'

const SEM_AVISO = {
  sem_destinatario: 'ninguém cadastrado para receber o aviso',
  sem_aviso: 'nenhum aviso foi enviado no WhatsApp',
  raul_nao_recebeu: 'o Raul não recebeu o pacote do lead',
}
const POR_VEZ = 10

function espera(min) {
  if (min < 60) return `${min} min`
  if (min < 1440) return `${Math.floor(min / 60)} h ${min % 60} min`
  const h = Math.floor((min % 1440) / 60)
  return `${Math.floor(min / 1440)} d${h ? ` ${h} h` : ''}`
}

const quando = (iso) => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })

function ChatLink({ id, children }) {
  return (
    <a href={`/dashboard/chat?c=${encodeURIComponent(id)}`} className="font-medium text-sky-300 hover:underline">
      {children}
    </a>
  )
}

export function WaitingCard({ isOwner }) {
  const toast = useToast()
  const [data, setData] = useState(null)
  const [error, setError] = useState(false)
  const [todos, setTodos] = useState(false)
  const [closing, setClosing] = useState(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await getCrmWaiting()
      setData(res.data)
      setError(false)
    } catch {
      setError(true)
    }
  }, [])

  useEffect(() => {
    load()
    const t = setInterval(() => {
      if (!document.hidden) load()
    }, 60000)
    return () => clearInterval(t)
  }, [load])

  async function run(fn, okMsg) {
    setBusy(true)
    try {
      const { data: out } = await fn()
      if (out?.ok === false) toast.info('Este aviso já mudou de situação. A lista foi atualizada.')
      else toast.success(okMsg)
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Não foi possível concluir. Tente de novo.')
    } finally {
      setBusy(false)
      setClosing(null)
      load()
    }
  }

  const itens = data?.itens || []
  const avisos = data?.avisos || []
  const atrasadas = itens.filter((i) => i.atrasada).length
  const visiveis = todos ? itens : itens.slice(0, POR_VEZ)

  return (
    <Card className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium text-stone-100">
            Esperando a gente{data ? ` (${data.total})` : ''}
            {atrasadas > 0 && <span className="ml-2 text-xs text-red-300">{atrasadas} fora do prazo</span>}
          </p>
          <p className="text-xs text-stone-500">
            Leads que um agente passou para uma pessoa e ainda não tiveram resposta. Saem da lista quando alguém escreve ou encerra.
          </p>
        </div>
        <Button variant="ghost" onClick={load} aria-label="Atualizar lista">
          <RefreshCw className="h-4 w-4" />
        </Button>
      </div>

      {error && <p className="text-xs text-red-300">Não foi possível carregar a lista{data ? '; os dados abaixo podem estar desatualizados' : ''}.</p>}
      {data && itens.length === 0 && <p className="text-xs text-stone-400">Ninguém esperando agora.</p>}

      {itens.length > 0 && (
        <ul className="divide-y divide-white/5">
          {visiveis.map((i) => (
            <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
              <div className="min-w-0 flex-1">
                <p className="text-stone-200">
                  <ChatLink id={i.conversationId}>{i.nome}</ChatLink>{' '}
                  <span className={i.atrasada ? 'text-red-300' : 'text-stone-400'}>há {espera(i.minutos)}</span>
                </p>
                <p className="break-words text-stone-500">
                  {i.motivo} · {i.agente}
                  {i.lembretes > 0 && ` · ${i.lembretes} lembrete(s) enviado(s)`}
                </p>
                {i.semAviso && <p className="text-amber-300">Atenção: {SEM_AVISO[i.semAviso] || 'o aviso não foi enviado'}.</p>}
              </div>
              <Button variant="ghost" disabled={busy} onClick={() => setClosing(i)}>
                Encerrar
              </Button>
            </li>
          ))}
        </ul>
      )}
      {itens.length > POR_VEZ && (
        <button type="button" onClick={() => setTodos((v) => !v)} className="text-xs text-sky-300 hover:underline">
          {todos ? 'Mostrar menos' : `Mostrar todos (${itens.length})`}
        </button>
      )}

      {avisos.length > 0 && (
        <div className="space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          <p className="font-medium">Avisos que não chegaram ao responsável ({avisos.length})</p>
          <ul className="space-y-2">
            {avisos.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-2">
                <p className="min-w-0 flex-1 break-words">
                  <ChatLink id={a.conversationId}>{a.nome}</ChatLink> · {quando(a.criadoEm)} · {a.erro || 'falha no envio'} ·{' '}
                  {a.desistiu ? 'parou de tentar' : a.proximaTentativa ? `tenta de novo às ${quando(a.proximaTentativa)}` : 'reenviando'}
                </p>
                {isOwner && (a.desistiu || a.proximaTentativa) && (
                  <div className="flex gap-1">
                    <Button variant="ghost" disabled={busy} onClick={() => run(() => handleCrmFailedAlert(a.id, 'retry'), 'O aviso será reenviado em instantes.')}>
                      Reenviar
                    </Button>
                    <Button variant="ghost" disabled={busy} onClick={() => run(() => handleCrmFailedAlert(a.id, 'dismiss'), 'Aviso dispensado.')}>
                      Dispensar
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <ConfirmModal
        isOpen={Boolean(closing)}
        onClose={() => setClosing(null)}
        onConfirm={() => run(() => closeCrmWaiting(closing.id), 'Espera encerrada.')}
        title="Encerrar a espera?"
        message={`${closing?.nome || 'O lead'} sai da lista e os lembretes param. O agente não volta a atender e nada é enviado ao lead.`}
        confirmLabel="Encerrar"
        loading={busy}
      />
    </Card>
  )
}
