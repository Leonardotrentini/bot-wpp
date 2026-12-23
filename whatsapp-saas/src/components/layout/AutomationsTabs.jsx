import { useNavigate } from 'react-router-dom'
import { Tabs } from '../common/Tabs.jsx'

const TABS = [
  { id: 'fluxos', label: 'Conversas', to: '/dashboard/crm?tab=fluxos' },
  { id: 'grupos', label: 'Grupos', to: '/dashboard/automations' },
  { id: 'prontas', label: 'Mensagens prontas', to: '/dashboard/automations/library' },
  { id: 'sequencias', label: 'Sequências', to: '/dashboard/automations/cadences' },
  { id: 'agendadas', label: 'Agendadas', to: '/dashboard/crm?tab=agendados' },
]

/** As cinco abas da área Automações, iguais em todas as telas dela. */
export function AutomationsTabs({ active }) {
  const navigate = useNavigate()
  return <Tabs label="Automações" tabs={TABS} active={active} onChange={(id) => navigate(TABS.find((t) => t.id === id).to)} />
}
