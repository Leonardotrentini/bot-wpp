import { useEffect, useState } from 'react'
import { Share, Smartphone, SquarePlus } from 'lucide-react'
import { Modal } from '../common/Modal.jsx'
import { Button } from '../common/Button.jsx'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { resolveUseRealApi } from '../../lib/runtimeEnv.js'
import {
  enableWebPush,
  getPushStatus,
  isStandalonePwa,
  pushSupported,
} from '../../lib/webPushClient.js'

function dismissKey(userId) {
  return `vg_push_prompt_dismissed_${userId || 'anon'}`
}

function isIos() {
  if (typeof navigator === 'undefined') return false
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
}

function wasDismissedRecently(userId) {
  try {
    const raw = localStorage.getItem(dismissKey(userId))
    if (!raw) return false
    const at = Number(raw)
    if (!Number.isFinite(at)) return true
    // Reaparece depois de 7 dias se o usuário adiou.
    return Date.now() - at < 7 * 24 * 60 * 60 * 1000
  } catch {
    return false
  }
}

function markDismissed(userId) {
  try {
    localStorage.setItem(dismissKey(userId), String(Date.now()))
  } catch {
    /* ignore */
  }
}

/** Após login: pede permissão de push no aparelho (celular incluso). */
export function PushEnablePrompt() {
  const { user, isImpersonating } = useAuth()
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const ios = isIos()
  const standalone = isStandalonePwa()
  const needsHomeScreen = ios && !standalone

  useEffect(() => {
    if (!user?.id || isImpersonating || !resolveUseRealApi()) {
      setOpen(false)
      return
    }
    if (wasDismissedRecently(user.id)) return

    let cancelled = false
    const check = async () => {
      try {
        const status = await getPushStatus()
        if (cancelled) return
        if (status.subscribed) return
        if (status.permission === 'granted' && status.subscribed) return
        // Sem suporte e não é iOS aguardando PWA → não mostra.
        if (!status.supported && !needsHomeScreen) return
        // Servidor sem VAPID ainda.
        if (status.supported && status.configured === false && !needsHomeScreen) return
        setOpen(true)
      } catch {
        /* ignore */
      }
    }
    // Só depois da primeira resposta enviada ou do primeiro lembrete criado.
    window.addEventListener('vesto:push-moment', check)

    return () => {
      cancelled = true
      window.removeEventListener('vesto:push-moment', check)
    }
  }, [user?.id, isImpersonating, needsHomeScreen])

  const onClose = () => {
    markDismissed(user?.id)
    setOpen(false)
  }

  const onEnable = async () => {
    setBusy(true)
    try {
      await enableWebPush()
      toast.success('Pronto. Os avisos chegam neste aparelho.')
      markDismissed(user?.id)
      setOpen(false)
    } catch (err) {
      if (err?.code === 'PERMISSION_DENIED') {
        toast.error('O navegador bloqueou os avisos. Libere nas configurações do aparelho.')
        markDismissed(user?.id)
        setOpen(false)
      } else {
        toast.error('Não deu para ligar os avisos agora. Tente de novo.')
      }
    } finally {
      setBusy(false)
    }
  }

  if (!open) return null

  return (
    <Modal
      isOpen={open}
      onClose={onClose}
      title="Receber avisos neste aparelho?"
      size="sm"
      footer={
        needsHomeScreen ? (
          <Button variant="secondary" onClick={onClose}>
            Entendi
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose} disabled={busy}>
              Agora não
            </Button>
            <Button onClick={onEnable} disabled={busy || !pushSupported()}>
              {busy ? 'Ativando…' : 'Permitir avisos'}
            </Button>
          </>
        )
      }
    >
      <div className="space-y-3 text-ink2 max-lg:text-base">
        <p>Receba um aviso quando chegar mensagem, mesmo com o Vesto fechado ou o celular bloqueado.</p>
        {needsHomeScreen ? (
          <>
            <p className="font-semibold text-ink">No iPhone, primeiro ponha o Vesto na Tela de Início:</p>
            <ol className="space-y-2.5">
              {[[Share, 'No Safari, toque em Compartilhar.'], [SquarePlus, 'Escolha Adicionar à Tela de Início.'], [Smartphone, 'Abra o Vesto pelo ícone novo e permita os avisos.']].map(([Icon, text]) => (
                <li key={text} className="flex items-center gap-3"><Icon size={20} strokeWidth={1.6} className="shrink-0 text-go" aria-hidden />{text}</li>
              ))}
            </ol>
          </>
        ) : (
          <p>O navegador vai pedir sua confirmação em seguida.</p>
        )}
      </div>
    </Modal>
  )
}
