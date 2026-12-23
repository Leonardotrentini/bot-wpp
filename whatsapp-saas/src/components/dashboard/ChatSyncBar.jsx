import { useState } from 'react'
import { AlertTriangle, Clock, History } from 'lucide-react'
import { Button } from '../common/Button.jsx'
import { Modal } from '../common/Modal.jsx'
import { Segmented } from '../common/Tabs.jsx'
import { CutBar } from '../common/Trilho.jsx'
import { dayTime, hhmm } from '../../lib/relativeTime.js'

const ESTIMATE = { 7: '15 a 45 minutos', 30: '30 minutos a 2 horas', 90: '1 a 4 horas', 180: '2 a 6 horas' }
const DAYS = [7, 30, 90, 180].map((d) => ({ value: d, label: `${d} dias` }))

function eta(seconds) {
  if (!seconds || seconds <= 0) return ''
  if (seconds < 3600) return `, falta cerca de ${Math.max(1, Math.ceil(seconds / 60))} min`
  return `, falta cerca de ${Math.floor(seconds / 3600)} h ${Math.ceil((seconds % 3600) / 60)} min`
}

/** Janela para trazer conversas antigas do WhatsApp. */
export function ImportHistoryModal({ isOpen, onClose, onStart, starting, job }) {
  const [days, setDays] = useState(30)
  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Importar conversas antigas"
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={starting}>
            Cancelar
          </Button>
          <Button
            loading={starting}
            onClick={async () => {
              if (await onStart(days)) onClose()
            }}
          >
            {starting ? 'Começando' : 'Importar'}
          </Button>
        </>
      }
    >
      <p className="mb-3 text-sm text-ink2">Traz mensagens, nomes e fotos do WhatsApp conectado. As mensagens novas já chegam sozinhas.</p>
      <Segmented label="Período" options={DAYS} value={days} onChange={setDays} className="w-full" />
      <p className="mt-3 text-sm text-ink2">
        Tempo previsto: <span className="font-medium text-ink">{ESTIMATE[days]}</span>.
      </p>
      <p className="mt-3 text-sm text-ink3">Pode levar de minutos a horas. Pode fechar a tela: a importação continua.</p>
      {job?.finishedAt ? (
        <p className="mt-3 text-sm text-ink3">
          Última importação: {dayTime(job.finishedAt)}, {job.doneChats || 0} conversas.
        </p>
      ) : null}
    </Modal>
  )
}

/** Faixa na lista só enquanto importa ou quando deu erro. */
export function ChatSyncBar({ job, onCancelSync, syncCancelling, onRetry }) {
  if (!job) return null
  const running = ['running', 'rate_limited', 'pending', 'queued'].includes(job.status)
  const empty = job.discoveryStatus === 'empty_store'
  if (!running && job.status !== 'error' && !empty) return null
  if (!running) {
    return (
      <div className="flex shrink-0 items-center gap-2.5 border-b border-line px-4 py-2 text-sm" role="status">
        <AlertTriangle size={18} strokeWidth={1.6} className="shrink-0 text-warn" aria-hidden />
        <span className="min-w-0 flex-1 text-ink2">{empty ? 'O WhatsApp não entregou conversas antigas.' : 'A importação parou antes do fim.'}</span>
        <Button size="sm" variant="ghost" onClick={onRetry}>
          Tentar de novo
        </Button>
      </div>
    )
  }
  const limited = job.status === 'rate_limited'
  const Icon = limited ? Clock : History
  return (
    <div className="shrink-0 border-b border-line px-4 py-2" role="status">
      <div className="flex items-center gap-2.5 text-sm">
        <Icon size={18} strokeWidth={1.6} className={`shrink-0 ${limited ? 'text-warn' : 'text-go'}`} aria-hidden />
        <span className="v-num min-w-0 flex-1 text-ink2">
          {limited
            ? `O WhatsApp pediu uma pausa. Volta ${job.retryAfter ? `às ${hhmm(job.retryAfter)}` : 'em breve'}.`
            : job.totalChats
              ? `Importando ${job.doneChats || 0} de ${job.totalChats} conversas${eta(job.etaSeconds)}`
              : 'Procurando conversas antigas'}
        </span>
        <Button size="sm" variant="ghost" onClick={onCancelSync} disabled={syncCancelling}>
          {syncCancelling ? 'Parando' : 'Parar'}
        </Button>
      </div>
      {limited ? null : <CutBar value={job.doneChats || 0} max={job.totalChats || 1} className="mt-1.5 h-[3px]" />}
    </div>
  )
}
