import { Eye, Unplug } from 'lucide-react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { useAttention } from '../../contexts/AttentionContext.jsx'
import { resolveUseRealApi } from '../../lib/runtimeEnv.js'
import { Button } from '../common/Button.jsx'

const WA = {
  off: ['WhatsApp desconectado', 'Você não recebe nem envia mensagens.', 'Conectar'],
  needs_qr: ['O WhatsApp pediu para conectar de novo', '', 'Conectar'],
  stopped: ['Suas mensagens pararam de chegar aqui', 'O WhatsApp do celular continua funcionando.', 'Ver conexão'],
}

function Strip({ icon: Icon, tone, title, text, action }) {
  return (
    <div role="status" className={`flex min-h-12 items-center gap-3 border-b px-8 py-1.5 max-lg:px-4 ${tone === 'warn' ? 'border-warn/35 bg-warn-bg' : 'border-line bg-s1'}`}>
      {Icon ? <Icon size={20} strokeWidth={1.6} className={`shrink-0 ${tone === 'warn' ? 'text-warn' : 'text-ink2'}`} aria-hidden /> : null}
      <p className="min-w-0 flex-1 text-sm">
        <b className="font-semibold">{title}</b>
        {text ? <span className="ml-1.5 text-ink2 max-lg:ml-0 max-lg:block">{text}</span> : null}
      </p>
      {action}
    </div>
  )
}

/** Faixas que valem no painel inteiro: conta de outra pessoa, WhatsApp fora do ar, demonstração. */
export function StatusStrips({ onlyImpersonation = false }) {
  const { isImpersonating, impersonation, exitImpersonation, isReadOnly } = useAuth()
  const { whatsapp } = useAttention()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const wa = !onlyImpersonation && !pathname.startsWith('/dashboard/connect') ? WA[whatsapp.state] : null
  return (
    <>
      {isImpersonating ? (
        <Strip
          icon={Eye}
          title={`Você está vendo a conta de ${impersonation?.name}`}
          text={isReadOnly ? 'Só para ver. Nada pode ser alterado.' : 'O que fizer aqui vale de verdade.'}
          action={
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                exitImpersonation()
                navigate('/dashboard/admin')
              }}
            >
              Voltar ao admin
            </Button>
          }
        />
      ) : null}
      {wa ? (
        <Strip
          icon={Unplug}
          tone="warn"
          title={wa[0]}
          text={wa[1]}
          action={<Button size="sm" variant="secondary" onClick={() => navigate('/dashboard/connect')}>{wa[2]}</Button>}
        />
      ) : null}
      {!resolveUseRealApi() && !onlyImpersonation ? <Strip title="Modo demonstração" text="Os dados desta tela são inventados." /> : null}
    </>
  )
}
