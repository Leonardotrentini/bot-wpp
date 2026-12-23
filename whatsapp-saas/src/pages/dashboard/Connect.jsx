import { useCallback, useEffect, useRef, useState } from 'react'
import { CircleCheck, Clock3, QrCode, RotateCcw, Smartphone, Unplug } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { Button } from '../../components/common/Button.jsx'
import { Menu } from '../../components/common/Menu.jsx'
import { ConfirmModal } from '../../components/common/Modal.jsx'
import { Skeleton } from '../../components/common/Skeleton.jsx'
import { ErrorState, Notice } from '../../components/common/States.jsx'
import { Trilho } from '../../components/common/Trilho.jsx'
import { Page } from '../../components/layout/Page.jsx'
import { PairByPhone, Steps, Waiting } from '../../components/settings/PairByPhone.jsx'
import { normalizeWhatsappDigits } from '../../components/settings/waPhone.js'
import { useSidebar } from '../../contexts/SidebarContext.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { useMediaQuery } from '../../hooks/useMediaQuery.js'
import { ago, fullDate } from '../../lib/relativeTime.js'
import { connectWhatsApp, disconnectWhatsApp, getWhatsAppStatus } from '../../services/api.js'

const NO_SERVER = 'Não deu para falar com o servidor de conexão. Tente em 1 minuto.'
const PAUSED = 'O WhatsApp pediu para esperar. Tentamos de novo sozinhos.'
/** O WhatsApp troca o QR a cada minuto no máximo. Parado além disso, já venceu. */
const QR_LIFE = 75_000

function problemText(err) {
  const status = err?.response?.status
  if (status === 429) return 'O WhatsApp pediu para esperar. Tente de novo em alguns minutos.'
  if (status === 400) return 'Confira o número e tente de novo.'
  return NO_SERVER
}

/** Traduz a resposta do servidor em uma situação só. */
function readState(s) {
  if (!s) return 'loading'
  if (s.numberConflict) return 'conflict'
  if (!s.connected) return 'off'
  const sync = String(s.syncState || '').toLowerCase()
  if (s.stale === true || sync === 'needs_qr') return 'needs_qr'
  if (s.syncDead === true || sync === 'dead') return 'stopped'
  if (s.recovering === true || sync === 'recovering' || String(s.syncHealth || '').toUpperCase() === 'RECOVERING') return 'late'
  if (s.delayed === true || sync === 'delayed') return 'late'
  if (s.sync?.status === 'RATE_LIMITED') return 'paused'
  return 'ok'
}

function QrBox({ qr, expired, busy, first, onGenerate }) {
  const frame = 'aspect-square w-[304px] max-w-full shrink-0 rounded-xl'
  if (qr && !expired) {
    return <div className={`${frame} bg-[#fff] p-5`}><img src={qr} alt="QR Code para conectar o WhatsApp" className="h-full w-full object-contain" /></div>
  }
  return (
    <div className={`${frame} flex flex-col items-center justify-center gap-4 border border-line bg-s1 p-6 text-center`}>
      <QrCode size={40} strokeWidth={1.4} className="text-ink3" aria-hidden />
      <p role="status" className="text-sm text-ink2">{busy ? 'Preparando o QR…' : expired ? 'O código venceu.' : 'O QR aparece aqui.'}</p>
      <Button onClick={onGenerate} loading={busy}>
        {expired ? 'Gerar outro' : first ? 'Conectar' : 'Reconectar'}
      </Button>
    </div>
  )
}

export function Connect() {
  const toast = useToast()
  const navigate = useNavigate()
  const { isMobile } = useSidebar()
  const tablet = useMediaQuery('(min-width: 700px) and (max-width: 1023px)')
  const [status, setStatus] = useState(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [busy, setBusy] = useState('')
  const [problem, setProblem] = useState('')
  const [picked, setPicked] = useState(null)
  const [asking, setAsking] = useState(false)
  const [expired, setExpired] = useState(false)
  const lastRef = useRef(null)

  const state = readState(status)
  const linking = state === 'off' || state === 'conflict' || state === 'needs_qr'
  const mode = picked || (isMobile ? 'phone' : 'qr')

  /** Guarda a resposta e avisa o resto do painel quando a situação muda. */
  const apply = useCallback(
    (data) => {
      const next = readState(data)
      const before = lastRef.current
      lastRef.current = next
      setStatus(data)
      if (before && before !== next) {
        window.dispatchEvent(new CustomEvent('vesto:whatsapp', { detail: data }))
        if (before === 'off' && data.connected) {
          setPicked(null)
          setProblem('')
          toast.success('WhatsApp conectado.')
        }
      }
    },
    [toast],
  )

  const load = useCallback(async () => {
    setLoadFailed(false)
    try {
      const { data } = await getWhatsAppStatus()
      apply(data)
    } catch {
      setLoadFailed(true)
    }
  }, [apply])
  useEffect(() => {
    load()
  }, [load])

  const waitingLink = state === 'off' && (Boolean(status?.qr) || Boolean(status?.pairingCode) || String(status?.status || '').toUpperCase() === 'CONNECTING')
  const watch = waitingLink || ['needs_qr', 'stopped', 'late', 'paused'].includes(state)
  const every = state === 'needs_qr' || state === 'stopped' ? 8000 : 5000
  useEffect(() => {
    if (!watch) return undefined
    const timer = window.setInterval(() => {
      getWhatsAppStatus().then(({ data }) => apply(data)).catch(() => {})
    }, every)
    return () => window.clearInterval(timer)
  }, [watch, every, apply])

  const qr = status?.qr || null
  useEffect(() => {
    setExpired(false)
    if (!qr) return undefined
    const timer = window.setTimeout(() => setExpired(true), QR_LIFE)
    return () => window.clearTimeout(timer)
  }, [qr])

  const startQr = async () => {
    setBusy('qr')
    setProblem('')
    try {
      const { data } = await connectWhatsApp()
      apply(data)
      setExpired(false)
      if (data?.connected && !data?.qr) toast.info('A conexão já está ativa. Não precisa ler o QR.')
      else if (!data?.qr) setProblem('O QR ainda não ficou pronto. Ele aparece aqui sozinho em alguns segundos.')
    } catch (err) {
      setProblem(problemText(err))
    } finally {
      setBusy('')
    }
  }
  const startPhone = async (phone) => {
    setBusy('phone')
    setProblem('')
    try {
      const { data } = await connectWhatsApp({ phone: normalizeWhatsappDigits(phone) })
      apply(data)
      return data?.pairingCode || data?.connected ? '' : 'O código não veio. Tente de novo em alguns segundos.'
    } catch (err) {
      return problemText(err)
    } finally {
      setBusy('')
    }
  }
  const disconnect = async () => {
    setBusy('off')
    try {
      await disconnectWhatsApp()
      const { data } = await getWhatsAppStatus()
      apply(data)
      setAsking(false)
      toast.success('WhatsApp desconectado.')
    } catch (err) {
      toast.error(problemText(err))
      setAsking(false)
      load()
    } finally {
      setBusy('')
    }
  }

  const first = !status?.lastSync && !status?.lastWebhookAt && !status?.phone
  const last = status?.lastWebhookAt || (state === 'ok' ? status?.lastSync : null)
  const lastLine = last ? <span title={fullDate(last)}>Última mensagem {ago(last)}</span> : null
  const options = (
    <Menu
      label="Opções da conexão"
      align="start"
      trigger={(props) => <Button variant="secondary" loading={busy === 'qr'} {...props}>Opções da conexão</Button>}
      items={[
        { label: 'Reconectar', icon: RotateCcw, onSelect: startQr },
        { label: 'Desconectar', icon: Unplug, danger: true, onSelect: () => setAsking(true) },
      ]}
    />
  )
  const notices = linking ? (
    <>
      {state === 'conflict' ? (
        <Notice tone="err" title="Este número já está em outra conta do Vesto.">
          Desconecte lá ou use outro número.{status?.phoneFormatted ? ` Número: ${status.phoneFormatted}.` : ''}
        </Notice>
      ) : null}
      {state === 'needs_qr' ? (
        <Notice title="O WhatsApp pediu para conectar de novo.">
          {lastLine ? <>{lastLine}.</> : 'Leia o código outra vez para voltar a receber mensagens.'}
        </Notice>
      ) : null}
      {problem ? <Notice tone={problem === NO_SERVER ? 'err' : 'info'} icon={problem === NO_SERVER ? undefined : Clock3}>{problem}</Notice> : null}
    </>
  ) : null

  const qrView = (
    <div className={`grid items-center gap-14 ${isMobile ? 'justify-items-center gap-6' : 'grid-cols-[304px_minmax(0,1fr)]'}`}>
      <QrBox qr={qr} expired={expired} busy={busy === 'qr'} first={first} onGenerate={startQr} />
      <div className="w-full space-y-7">
        {qr && !expired ? <Waiting>Esperando a leitura do código</Waiting> : null}
        <Steps>
          <li>No celular, abra o WhatsApp e toque em <b className="font-semibold">Aparelhos conectados</b>.</li>
          <li>Toque em <b className="font-semibold">Conectar um aparelho</b>.</li>
          <li>Aponte a câmera para este código.</li>
        </Steps>
        {tablet ? null : (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setPicked('phone')}><Smartphone size={18} strokeWidth={1.6} aria-hidden /> Usar código por número</Button>
            {qr && !expired ? (
              <Button variant="ghost" loading={busy === 'qr'} onClick={startQr}>
                <RotateCcw size={18} strokeWidth={1.6} aria-hidden /> {busy === 'qr' ? 'Preparando' : 'Gerar outro'}
              </Button>
            ) : null}
          </div>
        )}
        <p className="text-sm text-ink3">Suas conversas continuam no celular. Você pode desconectar quando quiser.</p>
      </div>
    </div>
  )
  const phoneView = <PairByPhone code={status?.connected ? null : status?.pairingCode} pairedPhone={status?.pairingPhone} busy={busy === 'phone'} onGenerate={startPhone} />

  let body
  if (loadFailed && !status) {
    body = <ErrorState title="Não deu para ver a conexão" onRetry={load}>{NO_SERVER}</ErrorState>
  } else if (!status) {
    body = (
      <div role="status" aria-label="Carregando" className="mx-auto mt-10 max-w-[520px] space-y-4 lg:mt-[110px]">
        <Skeleton className="h-[3px]" /><Skeleton className="h-8 w-48" /><Skeleton className="h-4 w-72 max-w-full" /><Skeleton className="h-9 w-44" />
      </div>
    )
  } else if (linking) {
    body = (
      <div className={`mx-auto max-w-[860px] ${isMobile ? '' : 'mt-[110px]'}`}>
        <div className="mb-8 space-y-3 empty:hidden max-lg:mb-5">{notices}</div>
        {tablet ? (
          <div className="grid grid-cols-2 gap-10">
            {qrView}
            <div>{phoneView}</div>
          </div>
        ) : mode === 'qr' ? (
          qrView
        ) : (
          <div className="mx-auto max-w-[440px]">
            {phoneView}
            <div className="mt-10 text-center">
              <Button variant="ghost" onClick={() => setPicked('qr')}>
                <QrCode size={18} strokeWidth={1.6} aria-hidden /> {isMobile ? 'Usar QR em outro aparelho' : 'Usar QR Code'}
              </Button>
            </div>
          </div>
        )}
      </div>
    )
  } else {
    const stopped = state === 'stopped'
    body = (
      <div className="mx-auto mt-6 max-w-[520px] space-y-6 lg:mt-[110px]">
        {stopped ? (
          <Notice title="Suas mensagens pararam de chegar aqui." icon={Unplug}>O WhatsApp do celular continua funcionando.</Notice>
        ) : (
          <Trilho total={3} index={2} label="Conectado" />
        )}
        <div>
          <h2 className="v-title flex items-center gap-2.5 text-2xl leading-8">
            {state === 'ok' ? <><CircleCheck size={24} strokeWidth={1.8} className="text-go" aria-hidden /> Tudo certo</> : stopped ? 'Conexão parada' : 'Conectado'}
          </h2>
          {status.phoneFormatted ? <p className="v-num mt-2 text-base">{status.phoneFormatted}</p> : null}
          {lastLine ? <p className="mt-0.5 text-sm text-ink2 max-lg:text-[15px]">{lastLine}</p> : null}
        </div>
        {state === 'late' ? <Notice icon={Clock3} title="Mensagens com atraso.">Estamos recuperando. Não precisa ler o QR de novo.</Notice> : null}
        {state === 'paused' ? <Notice tone="info" icon={Clock3}>{PAUSED}</Notice> : null}
        {status.sync?.status === 'SYNCING_GROUPS' ? <p role="status" className="text-sm text-ink2">Buscando os seus grupos…</p> : null}
        {problem ? <Notice tone="err">{problem}</Notice> : null}
        <div className="flex flex-wrap gap-2">
          {stopped ? <Button loading={busy === 'qr'} onClick={startQr}>Reconectar</Button> : null}
          {options}
        </div>
      </div>
    )
  }

  return (
    <Page title={linking ? 'Conectar WhatsApp' : 'WhatsApp'} back={isMobile && linking ? () => (window.history.state?.idx > 0 ? navigate(-1) : navigate('/dashboard/mais')) : undefined}>
      {body}
      <ConfirmModal
        isOpen={asking}
        onClose={() => busy !== 'off' && setAsking(false)}
        onConfirm={disconnect}
        loading={busy === 'off'}
        title="Desconectar o WhatsApp?"
        message="Você para de receber e enviar mensagens por aqui até conectar de novo. O histórico continua salvo."
        confirmLabel="Desconectar"
        loadingLabel="Desconectando"
      />
    </Page>
  )
}
