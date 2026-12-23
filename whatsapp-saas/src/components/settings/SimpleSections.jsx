import { Columns3, LayoutGrid, Megaphone, MessageSquareText, Package, Smartphone, Tag } from 'lucide-react'
import { useState } from 'react'
import { useAttention } from '../../contexts/AttentionContext.jsx'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { updateProfile } from '../../services/api.js'
import { Toggle } from '../common/Toggle.jsx'
import { errorText } from './helpers.js'
import { LinkRow, Row, RowList, SectionHead } from './parts.jsx'
import { useApplyUser } from './useProfileForm.js'

export function ChatPrefsSection() {
  const toast = useToast()
  const { user } = useAuth()
  const applyUser = useApplyUser()
  const [saving, setSaving] = useState(false)
  const change = async (on) => {
    setSaving(true)
    try {
      await updateProfile({ showReadReceipts: on })
      applyUser({ showReadReceipts: on })
      toast.success(on ? 'A leitura aparece nas conversas.' : 'A leitura não aparece mais.')
    } catch (err) {
      toast.error(errorText(err, 'Não deu para salvar. Tente de novo.'))
    } finally {
      setSaving(false)
    }
  }
  return (
    <section>
      <SectionHead>Conversas</SectionHead>
      <RowList>
        <Row title="Mostrar quando a mensagem foi lida" detail="Os dois risquinhos nas mensagens que você envia">
          <Toggle checked={user?.showReadReceipts !== false} disabled={saving} onChange={change} ariaLabel="Mostrar quando a mensagem foi lida" />
        </Row>
      </RowList>
    </section>
  )
}

const WA = {
  ok: 'Conectado',
  late: 'Mensagens com atraso. Estamos recuperando.',
  off: 'Desconectado. Você não recebe nem envia mensagens.',
  needs_qr: 'O WhatsApp pediu para conectar de novo.',
  stopped: 'Suas mensagens pararam de chegar aqui.',
}
export function WhatsAppSection() {
  const { whatsapp } = useAttention()
  const phone = whatsapp.state === 'ok' && whatsapp.data?.phoneFormatted
  return (
    <section>
      <SectionHead>WhatsApp</SectionHead>
      <RowList>
        <LinkRow to="/dashboard/connect" icon={Smartphone} title={phone || 'Conexão do WhatsApp'} detail={WA[whatsapp.state] || 'Ver a situação da conexão'} />
      </RowList>
    </section>
  )
}

const FUNNEL = [
  { to: 'etapas', icon: Columns3, title: 'Etapas', detail: 'O caminho de um contato até a venda' },
  { to: 'tags', icon: Tag, title: 'Tags', detail: 'Marcas para separar e achar contatos' },
  { to: 'quadros', icon: LayoutGrid, title: 'Quadros', detail: 'Um quadro para cada tipo de atendimento' },
  { to: 'prontas', icon: MessageSquareText, title: 'Mensagens prontas', detail: 'Textos que você usa sempre' },
  { to: 'pacote', icon: Package, title: 'Pacote de automações', detail: 'Levar etapas, tags e fluxos para outra conta' },
]
export function FunnelSection() {
  return (
    <section>
      <SectionHead>Organização do funil</SectionHead>
      <RowList>
        {FUNNEL.map((f) => <LinkRow key={f.to} to={`/dashboard/crm?abrir=${f.to}`} icon={f.icon} title={f.title} detail={f.detail} />)}
      </RowList>
    </section>
  )
}

export function AdsSection() {
  return (
    <section>
      <SectionHead>Anúncios</SectionHead>
      <RowList>
        <LinkRow to="/dashboard/integrations" icon={Megaphone} title="Conexão com a Meta" detail="Saiba quais anúncios trazem vendas" />
      </RowList>
    </section>
  )
}
