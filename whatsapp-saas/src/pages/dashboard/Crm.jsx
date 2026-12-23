import { lazy } from 'react'
import { useSearchParams } from 'react-router-dom'

const page = (load, name) => lazy(() => load().then((m) => ({ default: m[name] })))
const Funnel = page(() => import('./Funnel.jsx'), 'Funnel')
const Flows = page(() => import('./Flows.jsx'), 'Flows')
const Scheduled = page(() => import('./Scheduled.jsx'), 'Scheduled')
const Agents = page(() => import('./Agents.jsx'), 'Agents')

/** /dashboard/crm guarda quatro telas; `?tab=` diz qual, para o menu e o Voltar funcionarem. */
const SCREENS = { fluxos: Flows, agendados: Scheduled, agentes: Agents }

export function Crm() {
  const [params] = useSearchParams()
  const Screen = SCREENS[params.get('tab')] || Funnel
  return <Screen />
}
