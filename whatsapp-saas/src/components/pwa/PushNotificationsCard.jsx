import { useEffect, useState } from 'react'
import { Share } from 'lucide-react'
import { Button } from '../common/Button.jsx'
import { Skeleton } from '../common/Skeleton.jsx'
import { ErrorState } from '../common/States.jsx'
import { Row, RowList, SectionHead } from '../settings/parts.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { resolveUseRealApi } from '../../lib/runtimeEnv.js'
import { disableWebPush, enableWebPush, getPushStatus, isStandalonePwa, pushSupported } from '../../lib/webPushClient.js'

function isIos() {
  if (typeof navigator === 'undefined') return false
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
}
const permissionNow = () => (typeof Notification !== 'undefined' ? Notification.permission : 'default')

export function PushNotificationsCard() {
  const toast = useToast()
  const [status, setStatus] = useState(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const demoMode = !resolveUseRealApi()
  const needsHomeScreen = isIos() && !isStandalonePwa()

  const refresh = async () => {
    if (demoMode) return setStatus({ supported: pushSupported(), configured: false, subscribed: false, permission: permissionNow() })
    setFailed(false)
    try {
      setStatus(await getPushStatus())
    } catch {
      setFailed(true)
    }
    return undefined
  }

  useEffect(() => {
    void refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const turnOn = async () => {
    setBusy(true)
    try {
      await enableWebPush()
      await refresh()
      toast.success('Notificações ligadas neste aparelho.')
    } catch (err) {
      if (err?.code !== 'PERMISSION_DENIED') toast.error('Não deu para ligar as notificações. Tente de novo.')
      setStatus((s) => ({ ...s, permission: permissionNow() }))
    } finally {
      setBusy(false)
    }
  }
  const turnOff = async () => {
    setBusy(true)
    try {
      await disableWebPush()
      await refresh()
      toast.success('Notificações desligadas neste aparelho.')
    } catch {
      toast.error('Não deu para desligar. Tente de novo.')
    } finally {
      setBusy(false)
    }
  }

  if (failed) return <ErrorState onRetry={refresh} />
  const denied = status?.permission === 'denied'
  const why = !status
    ? null
    : demoMode
      ? 'Na demonstração as notificações ficam desligadas.'
      : needsHomeScreen
        ? 'No iPhone, coloque o Vesto na tela de início primeiro.'
        : !status.supported
          ? 'Este navegador não mostra notificações. Tente pelo Chrome.'
          : status.subscribed
            ? 'Ligadas. Você recebe aviso mesmo com o celular bloqueado.'
            : denied
              ? 'Você bloqueou os avisos do Vesto. Libere nas permissões do navegador e volte aqui.'
              : !status.configured
                ? 'As notificações não estão disponíveis agora. Tente mais tarde ou fale com o suporte.'
                : 'Receba aviso de mensagem nova mesmo com o celular bloqueado.'
  const canTurnOn = status && !demoMode && !needsHomeScreen && status.supported && status.configured && !denied

  return (
    <section>
      <SectionHead>Notificações</SectionHead>
      <RowList>
        <Row title="Neste aparelho" detail={why || <Skeleton className="mt-1.5 h-3 w-60 max-w-full" />}>
          {status?.subscribed ? (
            <Button variant="secondary" loading={busy} onClick={turnOff}>Desligar</Button>
          ) : canTurnOn ? (
            <Button loading={busy} onClick={turnOn}>Ligar</Button>
          ) : null}
        </Row>
      </RowList>
      {needsHomeScreen && !demoMode ? (
        <ol className="mt-6 list-decimal space-y-2.5 pl-6 text-sm marker:font-semibold marker:text-go max-lg:text-[15px]">
          <li>No Safari, toque em <b className="font-semibold">Compartilhar</b> <Share size={16} strokeWidth={1.6} className="inline align-[-2px]" aria-hidden />.</li>
          <li>Escolha <b className="font-semibold">Adicionar à Tela de Início</b>.</li>
          <li>Abra o Vesto pelo ícone novo e volte aqui para ligar.</li>
        </ol>
      ) : null}
    </section>
  )
}
