import { Bell, Bot, CalendarDays, Columns3, Megaphone, MessageCircle, Smartphone, SunMoon, UserRound, UsersRound } from 'lucide-react'

export const SECTIONS = [
  { id: 'perfil', label: 'Meu perfil', icon: UserRound },
  { id: 'aparencia', label: 'Aparência', icon: SunMoon },
  { id: 'notificacoes', label: 'Notificações', icon: Bell },
  { id: 'conversas', label: 'Conversas', icon: MessageCircle },
  { id: 'whatsapp', label: 'WhatsApp', icon: Smartphone },
  { id: 'equipe', label: 'Equipe', icon: UsersRound, owner: true },
  { id: 'ia', label: 'Inteligência artificial', icon: Bot, owner: true },
  { id: 'agenda', label: 'Google Agenda', icon: CalendarDays, owner: true },
  { id: 'funil', label: 'Organização do funil', icon: Columns3 },
  { id: 'anuncios', label: 'Anúncios', icon: Megaphone },
]
