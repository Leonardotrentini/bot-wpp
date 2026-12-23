import { useCallback, useEffect, useState } from 'react'
import { CalendarDays, Unplug } from 'lucide-react'
import { useToast } from '../../contexts/ToastContext.jsx'
import { disconnectGoogleCalendar, getGoogleCalendarStatus, startGoogleCalendarConnect, testGoogleCalendar } from '../../services/api.js'
import { Button } from '../common/Button.jsx'
import { Menu } from '../common/Menu.jsx'
import { ConfirmModal } from '../common/Modal.jsx'
import { ListSkeleton } from '../common/Skeleton.jsx'
import { ErrorState } from '../common/States.jsx'
import { errorText } from './helpers.js'
import { Row, RowList, SectionHead } from './parts.jsx'

export function AgendaSection() {
  const toast = useToast()
  const [status, setStatus] = useState(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState('')
  const [asking, setAsking] = useState(false)

  const load = useCallback(async () => {
    setFailed(false)
    try {
      const { data } = await getGoogleCalendarStatus()
      setStatus(data || {})
    } catch {
      setFailed(true)
    }
  }, [])
  useEffect(() => {
    load()
  }, [load])

  const connect = async () => {
    setBusy('connect')
    try {
      const { data } = await startGoogleCalendarConnect()
      if (!data?.url) throw new Error(data?.message || '')
      window.location.href = data.url
    } catch (err) {
      toast.error(errorText(err, err?.message || 'Não deu para abrir o Google. Tente de novo.'))
      setBusy('')
    }
  }
  const test = async () => {
    setBusy('test')
    try {
      const { data } = await testGoogleCalendar()
      if (data?.ok) toast.success('A agenda está certa. Marcamos um horário de teste e apagamos em seguida.')
      else toast.error('O teste não terminou. Tente de novo.')
    } catch (err) {
      toast.error(errorText(err, 'A agenda não respondeu ao teste. Conecte de novo.'))
    } finally {
      setBusy('')
    }
  }
  const disconnect = async () => {
    setBusy('off')
    try {
      await disconnectGoogleCalendar()
      await load()
      setAsking(false)
      toast.success('Google Agenda desconectada.')
    } catch (err) {
      toast.error(errorText(err, 'Não deu para desconectar. Tente de novo.'))
    } finally {
      setBusy('')
    }
  }

  const ready = status?.oauthConfigured ?? status?.configured
  const account = status?.accountEmail || status?.email
  return (
    <section>
      <SectionHead>Google Agenda</SectionHead>
      {failed && !status ? (
        <ErrorState onRetry={load} />
      ) : !status ? (
        <ListSkeleton rows={1} avatar={false} />
      ) : (
        <RowList>
          <Row
            lead={<CalendarDays size={20} strokeWidth={1.6} className="shrink-0 text-ink2 max-sm:hidden" aria-hidden />}
            title={status.connected ? (account ? `Conectada: ${account}` : 'Conectada') : 'Não conectada'}
            detail={status.connected
              ? 'O atendimento por IA marca horários nesta agenda.'
              : ready === false
                ? 'A Agenda ainda não foi liberada nesta instalação. Fale com o suporte.'
                : 'Conecte para o atendimento por IA marcar horários.'}
            className="max-sm:flex-wrap max-sm:[&>div]:basis-full"
          >
            {status.connected ? (
              <span className="flex items-center gap-1">
                <Button variant="secondary" loading={busy === 'test'} disabled={Boolean(busy)} onClick={test}>{busy === 'test' ? 'Testando' : 'Testar'}</Button>
                <Menu
                  label="Opções da agenda"
                  items={[
                    ready !== false && { label: 'Conectar de novo', icon: CalendarDays, onSelect: connect },
                    { label: 'Desconectar', icon: Unplug, danger: true, onSelect: () => setAsking(true) },
                  ]}
                />
              </span>
            ) : ready === false ? null : (
              <Button loading={busy === 'connect'} onClick={connect}>Conectar</Button>
            )}
          </Row>
        </RowList>
      )}
      <ConfirmModal
        isOpen={asking}
        onClose={() => busy !== 'off' && setAsking(false)}
        onConfirm={disconnect}
        loading={busy === 'off'}
        title="Desconectar a Google Agenda?"
        message="O atendimento por IA para de marcar horários."
        confirmLabel="Desconectar"
        loadingLabel="Desconectando"
      />
    </section>
  )
}
