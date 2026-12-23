import {
  Bot,
  ChartNoAxesColumn,
  Columns3,
  Contact,
  FileText,
  House,
  ListChecks,
  Megaphone,
  MessageCircle,
  Send,
  ReceiptText,
  ShieldCheck,
  Trophy,
  Video,
  UsersRound,
  Workflow,
} from 'lucide-react'

/** Menu único do painel: menu lateral, barra do celular, tela Mais e Ctrl K leem daqui. */
export const NAV = [
  { id: 'inicio', to: '/dashboard', label: 'Início', icon: House, group: 1 },
  { id: 'checklist', to: '/dashboard/checklist', label: 'Checklist', icon: ListChecks, group: 1, checklist: true },
  { id: 'conversas', to: '/dashboard/chat', label: 'Conversas', icon: MessageCircle, group: 1, bar: true },
  { id: 'funil', to: '/dashboard/crm', label: 'Funil', icon: Columns3, group: 1, bar: true },
  { id: 'contatos', to: '/dashboard/members', label: 'Contatos', icon: Contact, group: 1, bar: true },
  { id: 'vendas', to: '/dashboard/sales', label: 'Vendas', icon: ReceiptText, group: 1, bar: true },
  { id: 'orcamentos', to: '/dashboard/orcamentos', label: 'Orçamentos', icon: FileText, group: 1 },
  { id: 'metas', to: '/dashboard/metas', label: 'Metas', icon: Trophy, group: 1 },
  { id: 'automacoes', to: '/dashboard/crm?tab=fluxos', label: 'Automações', icon: Workflow, group: 2 },
  { id: 'agentes', to: '/dashboard/crm?tab=agentes', label: 'Agentes de IA', icon: Bot, group: 2 },
  { id: 'disparos', to: '/dashboard/disparos', label: 'Disparos', icon: Send, group: 2, disparos: true },
  { id: 'roteiros', to: '/dashboard/roteiros', label: 'Gerador de Roteiro', icon: Video, group: 2 },
  { id: 'grupos', to: '/dashboard/groups', label: 'Grupos', icon: UsersRound, group: 2 },
  { id: 'anuncios', to: '/dashboard/integrations', label: 'Anúncios', icon: Megaphone, group: 2, ownerOnly: true },
  { id: 'analise', to: '/dashboard/analysis', label: 'Análise', icon: ChartNoAxesColumn, group: 3, analysis: true },
  { id: 'admin', to: '/dashboard/admin', label: 'Administração', icon: ShieldCheck, group: 3, admin: true },
]

export function visibleNav({ isOrgOwner, canAccessAnalysis, isAdmin, podeDisparar, temChecklist }) {
  return NAV.filter((i) => (!i.ownerOnly || isOrgOwner) && (!i.analysis || canAccessAnalysis) && (!i.admin || isAdmin) && (!i.disparos || podeDisparar) && (!i.checklist || temChecklist))
}

/** Item aceso: depende da aba do Funil, não só do endereço. */
export function activeNavId(pathname, search) {
  const p = pathname.replace(/\/+$/, '')
  if (p === '/dashboard') return 'inicio'
  if (p === '/dashboard/crm') {
    const tab = new URLSearchParams(search).get('tab')
    if (tab === 'agentes') return 'agentes'
    return tab === 'fluxos' || tab === 'agendados' ? 'automacoes' : 'funil'
  }
  if (p.startsWith('/dashboard/automations')) return 'automacoes'
  if (p.startsWith('/dashboard/settings')) return 'ajustes'
  if (p.startsWith('/dashboard/connect')) return 'whatsapp'
  return NAV.find((i) => i.to !== '/dashboard' && p.startsWith(i.to))?.id || null
}

/** Onde cada pessoa começa: vendedor em Conversas; dono e admin em Início. */
export const homePathFor = (user) => (user?.orgRole === 'SELLER' && user?.role !== 'ADMIN' ? '/dashboard/chat' : '/dashboard')
