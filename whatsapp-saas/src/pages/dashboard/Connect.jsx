import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, QrCode, Unplug, RefreshCw, Smartphone } from 'lucide-react'
import { Card } from '../../components/common/Card.jsx'
import { Button } from '../../components/common/Button.jsx'
import { Spinner } from '../../components/common/Spinner.jsx'
import { connectWhatsApp, disconnectWhatsApp, getWhatsAppStatus } from '../../services/api.js'
import { useToast } from '../../contexts/ToastContext.jsx'

/** Mesma regra do backend: BR com DDD; DDI 55 entra sozinho se faltar. */
function normalizeWhatsappDigits(input) {
  let digits = String(input || '').replace(/\D/g, '')
  if (!digits) return ''
  if (digits.length >= 10 && digits.length <= 11 && !digits.startsWith('55')) {
    digits = `55${digits}`
  }
  return digits
}

function isValidWhatsappPhone(input) {
  const digits = normalizeWhatsappDigits(input)
  // BR móvel: 55 + DDD(2) + 9 + 8 dígitos = 13; fixo antigo 12
  if (digits.length < 12 || digits.length > 13) return false
  if (!digits.startsWith('55')) return false
  const local = digits.slice(2)
  if (local.length === 11 && local[2] !== '9') return false
  return true
}

function formatWhatsappHint(input) {
  const digits = normalizeWhatsappDigits(input)
  if (digits.length < 12) return null
  const ddd = digits.slice(2, 4)
  const rest = digits.slice(4)
  if (rest.length === 9) return `+55 (${ddd}) ${rest.slice(0, 5)}-${rest.slice(5)}`
  if (rest.length === 8) return `+55 (${ddd}) ${rest.slice(0, 4)}-${rest.slice(4)}`
  return `+${digits}`
}

export function Connect() {
  const toast = useToast()
  const [status, setStatus] = useState(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(null)
  const [actionLoading, setActionLoading] = useState(false)
  const [mode, setMode] = useState('qr')
  const [phoneInput, setPhoneInput] = useState('')

  const phoneValid = useMemo(() => isValidWhatsappPhone(phoneInput), [phoneInput])
  const phoneHint = useMemo(() => (phoneValid ? formatWhatsappHint(phoneInput) : null), [phoneInput, phoneValid])
  const phoneTouched = String(phoneInput || '').replace(/\D/g, '').length > 0

  async function refresh() {
    setLoading(true)
    setLoadError(null)
    try {
      const { data } = await getWhatsAppStatus()
      setStatus(data)
    } catch (e) {
      const msg = e?.response?.data?.message || e?.message || 'Não foi possível verificar o status do WhatsApp.'
      setLoadError(msg)
      toast.error(msg)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    refresh()
  }, [])

  const connected = status?.connected
  const numberConflict = Boolean(status?.numberConflict)
  const pairingCode = status?.pairingCode || null
  // Camada 3: ok / delayed / dead / needs_qr / recovering
  const syncState = String(status?.syncState || '').toLowerCase()
  const syncStale = Boolean(connected && (status?.stale === true || syncState === 'needs_qr'))
  const syncDead = Boolean(connected && (status?.syncDead === true || syncState === 'dead'))
  const syncDelayed = Boolean(connected && (status?.delayed === true || syncState === 'delayed'))
  const syncHealth = String(status?.syncHealth || '').toUpperCase()
  const recovering = Boolean(
    connected && (status?.recovering === true || syncHealth === 'RECOVERING' || syncState === 'recovering'),
  )
  const statusLabel =
    status?.syncHealthLabel ||
    (syncStale
      ? 'Precisa QR'
      : syncDead
        ? 'Sync morta'
        : recovering
          ? 'CRM atrasado — recuperando'
          : syncDelayed
            ? 'Sync atrasada'
            : connected
              ? 'Conectado'
              : 'Desconectado')

  const waitingLink =
    !connected &&
    !numberConflict &&
    (Boolean(status?.qr) ||
      Boolean(pairingCode) ||
      String(status?.status || '').toUpperCase() === 'CONNECTING')

  useEffect(() => {
    if (!waitingLink && !syncStale && !syncDead && !recovering && !syncDelayed) return undefined
    const timer = window.setInterval(() => {
      getWhatsAppStatus()
        .then(({ data }) => setStatus(data))
        .catch(() => {})
    }, syncStale || syncDead ? 8000 : 5000)
    return () => window.clearInterval(timer)
  }, [waitingLink, syncStale, syncDead, recovering, syncDelayed])

  async function onDisconnect() {
    setActionLoading(true)
    try {
      await disconnectWhatsApp()
      toast.success('WhatsApp desconectado.')
      await refresh()
    } catch (e) {
      const msg =
        e?.response?.data?.message ||
        e?.response?.data?.error ||
        e?.message ||
        'Não foi possível desconectar.'
      toast.error(typeof msg === 'string' ? msg : 'Não foi possível desconectar.')
    } finally {
      setActionLoading(false)
    }
  }

  async function onReconnect() {
    setActionLoading(true)
    try {
      const { data } = await connectWhatsApp()
      setStatus(data)
      setMode('qr')
      // Não mentir: sessão ainda OPEN/connected muitas vezes não devolve QR.
      if (data?.qr) {
        toast.success('QR gerado. Escaneie no seu WhatsApp.')
      } else if (data?.connected) {
        toast.success('Sessão ainda ativa — QR não necessário. Se o CRM estiver atrasado, aguarde a recuperação.')
      } else if (data?.pairingCode) {
        toast.success('Código gerado. Digite no WhatsApp do celular.')
      } else {
        toast.success('Pedido enviado. Aguarde o QR ou o status atualizar.')
      }
    } catch (e) {
      const msg =
        e?.response?.data?.message ||
        e?.response?.data?.error ||
        e?.message ||
        'Falha ao reconectar.'
      toast.error(typeof msg === 'string' ? msg : 'Falha ao reconectar.')
    } finally {
      setActionLoading(false)
    }
  }

  async function onPairByPhone(e) {
    e?.preventDefault?.()
    if (!isValidWhatsappPhone(phoneInput)) {
      toast.error('Informe um WhatsApp válido com DDD (ex.: 11985712645).')
      return
    }
    const digits = normalizeWhatsappDigits(phoneInput)
    setActionLoading(true)
    try {
      const { data } = await connectWhatsApp({ phone: digits })
      setStatus(data)
      setMode('phone')
      if (data?.pairingCode) {
        toast.success('Código gerado. Digite no WhatsApp do celular.')
      } else if (data?.connected) {
        toast.success('WhatsApp já estava conectado.')
      } else {
        toast.error('Não veio código de pareamento. Tente de novo em alguns segundos.')
      }
    } catch (err) {
      const msg =
        err?.response?.data?.message ||
        err?.response?.data?.error ||
        err?.message ||
        'Falha ao gerar código.'
      toast.error(typeof msg === 'string' ? msg : 'Falha ao gerar código.')
    } finally {
      setActionLoading(false)
    }
  }

  const step = useMemo(() => {
    if (loading) {
      return { progress: 15, label: 'Verificando conexão', description: 'Consultando o backend e a Evolution.' }
    }
    if (numberConflict) {
      return {
        progress: 0,
        label: 'Conexão bloqueada',
        description: 'O número escaneado pertence a outra conta da empresa. Use um número exclusivo.',
      }
    }
    if (connected) {
      if (syncStale) {
        return {
          progress: 35,
          label: 'Precisa QR',
          description:
            status?.syncHealthMessage ||
            'A sessão caiu de verdade. Reconecte e escaneie o QR.',
        }
      }
      if (syncDead) {
        return {
          progress: 40,
          label: 'Sync morta',
          description:
            status?.syncHealthMessage ||
            'WhatsApp parece conectado, mas o CRM parou de receber. Não escaneie QR às cegas.',
        }
      }
      if (recovering) {
        return {
          progress: 85,
          label: 'CRM atrasado — recuperando sessão',
          description:
            status?.syncHealthMessage ||
            'Há atraso entre WhatsApp e CRM. Recuperando em segundo plano (sem pedir QR).',
        }
      }
      if (syncDelayed) {
        return {
          progress: 70,
          label: 'Sync atrasada',
          description:
            status?.syncHealthMessage ||
            'Conectado, mas sem mensagem recente no CRM. Se persistir, a sync pode estar parada.',
        }
      }
      const sync = status?.sync
      if (sync?.status === 'SYNCING_GROUPS') {
        return { progress: sync.progress || 75, label: 'Sincronizando grupos', description: sync.message || 'Buscando metadados leves dos grupos.' }
      }
      if (sync?.status === 'RATE_LIMITED') {
        return { progress: sync.progress || 80, label: 'Conectado, em cooldown', description: sync.message || 'WhatsApp limitou consultas temporariamente.' }
      }
      return { progress: 100, label: 'WhatsApp conectado', description: 'Sessão ativa e CRM recebendo. O QR não é mais necessário.' }
    }
    if (pairingCode) {
      return {
        progress: 45,
        label: 'Código pronto',
        description: 'No celular: Aparelhos conectados → Conectar com número de telefone.',
      }
    }
    if (status?.qr) {
      return { progress: 45, label: 'QR pronto para escanear', description: 'Abra Aparelhos conectados no WhatsApp e escaneie o código.' }
    }
    if (actionLoading) {
      return { progress: 30, label: 'Gerando vínculo', description: 'Criando ou recuperando a instância na Evolution.' }
    }
    return { progress: 0, label: 'Aguardando início', description: 'Use QR ou conecte com o número do WhatsApp.' }
  }, [actionLoading, connected, loading, numberConflict, pairingCode, recovering, status, syncStale, syncDead, syncDelayed])

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <Card>
        {loadError && !loading && (
          <div className="mb-4 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200">
            {loadError}
            <button type="button" className="ml-2 underline" onClick={refresh}>
              Tentar novamente
            </button>
          </div>
        )}
        {numberConflict && (
          <div className="mb-4 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200">
            <p className="font-semibold">Número já conectado em outra conta</p>
            <p className="mt-1">
              {status?.phoneFormatted || 'Este WhatsApp'} já está em uso em outra conta do Vesto. A sessão foi encerrada
              aqui para as conversas não se misturarem. Desconecte o número na outra conta (se for o caso) e escaneie com
              um número exclusivo desta conta.
            </p>
          </div>
        )}
        {syncStale && (
          <div className="mb-4 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-100">
            <p className="font-semibold flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              Precisa escanear o QR
            </p>
            <p className="mt-1">
              {status?.syncHealthMessage ||
                'A sessão caiu de verdade. Use Reconectar e escaneie o QR.'}
            </p>
            {status?.lastWebhookAt && (
              <p className="mt-1 text-xs text-amber-200/80">
                Última mensagem recebida pela API: {String(status.lastWebhookAt).replace('T', ' ').slice(0, 19)}
              </p>
            )}
          </div>
        )}
        {!syncStale && syncDead && (
          <div className="mb-4 rounded-xl border border-orange-500/30 bg-orange-500/10 px-4 py-3 text-sm text-orange-100">
            <p className="font-semibold flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              Sync morta
            </p>
            <p className="mt-1">
              {status?.syncHealthMessage ||
                'WhatsApp parece conectado, mas o CRM parou de receber mensagens. Não escaneie QR às cegas.'}
            </p>
          </div>
        )}
        {!syncStale && !syncDead && recovering && (
          <div className="mb-4 rounded-xl border border-sky-500/30 bg-sky-500/10 px-4 py-3 text-sm text-sky-100">
            <p className="font-medium">CRM atrasado — recuperando sessão</p>
            <p className="mt-1 text-sky-200/80">
              {status?.syncHealthMessage ||
                'Há atraso entre WhatsApp e CRM. Recuperando em segundo plano (sem pedir QR).'}
            </p>
          </div>
        )}
        {!syncStale && !syncDead && !recovering && syncDelayed && (
          <div className="mb-4 rounded-xl border border-amber-500/20 bg-amber-500/5 px-4 py-3 text-sm text-amber-100/90">
            <p className="font-medium">Sync atrasada</p>
            <p className="mt-1 text-amber-200/70">
              {status?.syncHealthMessage ||
                'Conectado, mas sem mensagem recente no CRM. Se novas mensagens não aparecerem, a sync pode estar parada.'}
            </p>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-stone-50">Status da conexão</h2>
            <p className="text-sm text-stone-400 mt-1">Última sincronização: {status?.lastSync?.replace('T', ' ') || '—'}</p>
            {connected && status?.phoneFormatted && (
              <p className="text-sm text-stone-400">Número conectado: {status.phoneFormatted}</p>
            )}
          </div>
          {loading ? (
            <Spinner className="h-8 w-8" />
          ) : (
            <div
              className={`flex items-center gap-2 rounded-full border px-4 py-2 text-sm font-medium ${
                syncStale
                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                  : syncDead
                    ? 'border-orange-500/40 bg-orange-500/10 text-orange-200'
                    : recovering || syncDelayed
                      ? 'border-stone-500/40 bg-stone-700/40 text-stone-200'
                      : connected
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                        : 'border-brand-600 bg-brand-800/50 text-stone-400'
              }`}
            >
              {syncStale || syncDead ? (
                <AlertTriangle className="h-4 w-4" />
              ) : connected ? (
                <CheckCircle2 className="h-4 w-4" />
              ) : (
                <Unplug className="h-4 w-4" />
              )}
              {statusLabel}
            </div>
          )}
        </div>
      </Card>

      <Card>
        <div className="mb-6 rounded-2xl border border-brand-700 bg-brand-950/50 p-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-sm font-semibold text-stone-50">{step.label}</p>
              <p className="mt-1 text-xs text-stone-400">{step.description}</p>
            </div>
            <span className="text-sm font-medium text-accent-300">{step.progress}%</span>
          </div>
          <div className="mt-3 h-2 overflow-hidden rounded-full bg-brand-800">
            <div className="h-full rounded-full bg-accent-400 transition-all" style={{ width: `${step.progress}%` }} />
          </div>
        </div>

        {!connected && !numberConflict && (
          <div className="mb-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setMode('qr')}
              className={`rounded-lg border px-3 py-1.5 text-sm ${
                mode === 'qr'
                  ? 'border-accent-400/50 bg-accent-400/10 text-accent-200'
                  : 'border-brand-600 text-stone-400 hover:text-stone-200'
              }`}
            >
              QR Code
            </button>
            <button
              type="button"
              onClick={() => setMode('phone')}
              className={`rounded-lg border px-3 py-1.5 text-sm ${
                mode === 'phone'
                  ? 'border-accent-400/50 bg-accent-400/10 text-accent-200'
                  : 'border-brand-600 text-stone-400 hover:text-stone-200'
              }`}
            >
              Código por número
            </button>
          </div>
        )}

        {mode === 'phone' && !connected ? (
          <>
            <h3 className="text-md font-semibold text-stone-50 mb-4 flex items-center gap-2">
              <Smartphone className="h-5 w-5 text-accent-400" /> Conectar com número
            </h3>
            <form onSubmit={onPairByPhone} className="space-y-4">
              <div>
                <label
                  className={`mb-1.5 block text-xs ${phoneValid ? 'text-emerald-300' : 'text-stone-400'}`}
                  htmlFor="wa-phone"
                >
                  Número do WhatsApp (com DDD)
                </label>
                <div className="relative">
                  <input
                    id="wa-phone"
                    type="tel"
                    inputMode="numeric"
                    autoComplete="tel"
                    placeholder="11985712645"
                    value={phoneInput}
                    onChange={(ev) => setPhoneInput(ev.target.value)}
                    disabled={actionLoading}
                    aria-invalid={phoneTouched && !phoneValid}
                    className={`w-full rounded-xl border bg-brand-950 px-3 py-2.5 pr-10 text-sm text-stone-100 outline-none transition-colors max-lg:min-h-11 max-lg:text-base ${
                      phoneValid
                        ? 'border-emerald-500/70 bg-emerald-500/5 text-emerald-50 focus:border-emerald-400'
                        : phoneTouched
                          ? 'border-amber-500/50 focus:border-amber-400/70'
                          : 'border-brand-600 focus:border-accent-400/60'
                    }`}
                  />
                  {phoneValid ? (
                    <CheckCircle2 className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-emerald-400" />
                  ) : null}
                </div>
                {phoneValid ? (
                  <p className="mt-1.5 flex items-center gap-1.5 text-xs text-emerald-300">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                    Número aceito{phoneHint ? ` · ${phoneHint}` : ''}
                  </p>
                ) : phoneTouched ? (
                  <p className="mt-1.5 text-xs text-amber-200/90">
                    Formato incompleto. Use DDD + número (ex.: 11 98571-2645).
                  </p>
                ) : (
                  <p className="mt-1.5 text-xs text-stone-500">
                    Use o mesmo chip que deve conectar nesta conta. O DDI 55 é adicionado automaticamente.
                  </p>
                )}
              </div>

              {pairingCode ? (
                <div className="rounded-2xl border border-accent-400/30 bg-accent-400/5 px-4 py-6 text-center">
                  <p className="text-xs uppercase tracking-wide text-stone-400">Código no celular</p>
                  <p className="mt-2 break-all font-mono text-2xl font-semibold tracking-[0.2em] text-stone-50 sm:text-3xl sm:tracking-[0.35em]">
                    {pairingCode}
                  </p>
                  {status?.pairingPhone && (
                    <p className="mt-2 text-xs text-stone-500">Para o número …{String(status.pairingPhone).slice(-4)}</p>
                  )}
                </div>
              ) : null}

              <ol className="list-decimal space-y-2 pl-5 text-sm text-stone-400">
                <li>Abra o WhatsApp → Aparelhos conectados.</li>
                <li>Toque em Conectar um aparelho → Conectar com número de telefone.</li>
                <li>Digite o código acima (não precisa escanear QR).</li>
                <li>Aguarde o status mudar para Conectado.</li>
              </ol>

              <div className="flex flex-wrap gap-3">
                <Button type="submit" disabled={actionLoading || !phoneValid} className="gap-2">
                  <Smartphone className={`h-4 w-4 ${actionLoading ? 'animate-pulse' : ''}`} />
                  {actionLoading ? 'Gerando código...' : pairingCode ? 'Gerar novo código' : 'Gerar código'}
                </Button>
              </div>
            </form>
          </>
        ) : (
          <>
            <h3 className="text-md font-semibold text-stone-50 mb-4 flex items-center gap-2">
              <QrCode className="h-5 w-5 text-accent-400" /> QR Code
            </h3>
            <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-start">
              <div className="flex h-[min(18rem,calc(100vw-4rem))] w-[min(18rem,calc(100vw-4rem))] max-w-full shrink-0 items-center justify-center rounded-xl border-2 border-dashed border-brand-600 bg-white">
                {connected ? (
                  <span className="text-xs text-stone-500 text-center px-6">Sessão ativa — QR não necessário</span>
                ) : status?.qr ? (
                  <img src={status.qr} alt="QR Code do WhatsApp" className="h-[90%] w-[90%] max-h-64 max-w-64 rounded-md bg-white p-3" />
                ) : (
                  <div className="text-center p-2">
                    <QrCode className="h-16 w-16 mx-auto text-stone-600 mb-2" />
                    <span className="text-xs text-stone-500">Clique em Reconectar para gerar QR</span>
                  </div>
                )}
              </div>
              <ol className="list-decimal space-y-2 pl-5 text-sm text-stone-400 flex-1">
                <li>Abra o WhatsApp no celular e vá em Aparelhos conectados.</li>
                <li>Toque em Conectar um aparelho.</li>
                <li>Escaneie o QR Code exibido aqui (quando desconectado).</li>
                <li>Aguarde a confirmação — o status mudará para Conectado.</li>
              </ol>
            </div>
            <div className="mt-6 flex flex-wrap gap-3">
              {connected ? (
                <>
                  {/* QR só quando a API realmente pediu needs_qr (sessão caída). Sync morta ≠ QR. */}
                  {syncStale && !syncDead ? (
                    <Button onClick={onReconnect} disabled={actionLoading} className="gap-2">
                      <RefreshCw className={`h-4 w-4 ${actionLoading ? 'animate-spin' : ''}`} />
                      {actionLoading ? 'Gerando QR...' : 'Reconectar agora'}
                    </Button>
                  ) : null}
                  <Button variant="danger" onClick={onDisconnect} disabled={actionLoading}>
                    {actionLoading ? '...' : 'Desconectar'}
                  </Button>
                </>
              ) : (
                <Button onClick={onReconnect} disabled={actionLoading} className="gap-2">
                  <RefreshCw className={`h-4 w-4 ${actionLoading ? 'animate-spin' : ''}`} />
                  {actionLoading ? 'Conectando...' : 'Reconectar'}
                </Button>
              )}
            </div>
          </>
        )}
      </Card>
    </div>
  )
}
