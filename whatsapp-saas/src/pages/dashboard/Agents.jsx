import { AgentsV2Panel } from '../../components/crm/agentsV2/AgentsV2Panel.jsx'
import { useAuth } from '../../contexts/AuthContext.jsx'

/** Agentes de IA (/dashboard/crm?tab=agentes). O editor abre com &agente=<id>. */
export function Agents() {
  const { user, isOrgOwner } = useAuth()
  return <AgentsV2Panel key={user?.id} isOwner={isOrgOwner} />
}
