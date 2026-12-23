const nf = new Intl.NumberFormat('pt-BR')
const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })

export const fmtNumber = (n) => (n == null ? '–' : nf.format(n))
/** plural(1, 'venda', 'vendas') → '1 venda' */
export const plural = (n, one, many) => `${fmtNumber(n)} ${n === 1 ? one : many}`
export const fmtMoney = (n) => (n == null ? '–' : money.format(n))
export const fmtDateTime = (iso) =>
  iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '–'
export const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('pt-BR') : '–')
/** 'YYYY-MM-DD' → 'DD/MM', sem passar por fuso. */
export const fmtDay = (day) => `${day.slice(8, 10)}/${day.slice(5, 7)}`

export function fmtAgo(iso) {
  if (!iso) return 'nunca'
  const min = Math.floor((Date.now() - Date.parse(iso)) / 60000)
  if (min < 1) return 'agora'
  if (min < 60) return `há ${min} min`
  const h = Math.floor(min / 60)
  if (h < 24) return `há ${h} h`
  const d = Math.floor(h / 24)
  return d === 1 ? 'há 1 dia' : `há ${d} dias`
}

export const errorMessage = (e, fallback = 'Não foi possível concluir. Tente de novo.') =>
  e?.response?.data?.message || (e?.code === 'ECONNABORTED' ? 'O servidor demorou para responder. Tente de novo.' : e?.message) || fallback

export const isEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)

/** Texto que começa com = + - @ viraria fórmula ao abrir no Excel. */
function csvCell(value) {
  let s = value == null ? '' : String(value)
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return `"${s.replace(/"/g, '""')}"`
}

export function downloadCsv(filename, header, rows) {
  const text = [header, ...rows].map((r) => r.map(csvCell).join(';')).join('\r\n')
  const url = URL.createObjectURL(new Blob(['\ufeff', text], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export const WHATSAPP_STATE = {
  ok: 'Conectado',
  delayed: 'Sem atividade recente',
  dead: 'Sem sincronizar',
  needs_qr: 'Precisa de QR',
  recovering: 'Reconectando',
  disconnected: 'Desconectado',
  conflict: 'Número em outra conta',
}

export const AUDIT_ACTIONS = {
  'conta.entrar': 'Entrou na conta com controle total',
  'conta.visualizar': 'Entrou na conta só para ver',
  'empresa.criar': 'Criou a empresa',
  'empresa.renomear': 'Renomeou a empresa',
  'empresa.excluir': 'Excluiu a empresa',
  'empresa.suspender': 'Suspendeu a empresa',
  'empresa.reativar': 'Reativou a empresa',
  'empresa.membro_adicionar': 'Adicionou à empresa',
  'empresa.membro_papel': 'Mudou o papel na empresa',
  'empresa.membro_remover': 'Removeu da empresa',
  'usuario.criar': 'Criou o usuário',
  'usuario.editar': 'Editou o usuário',
  'usuario.excluir': 'Excluiu o usuário',
  'usuario.suspender': 'Suspendeu o usuário',
  'usuario.reativar': 'Reativou o usuário',
  'usuario.plano': 'Trocou o plano',
  'equipe.adicionar': 'Colocou na equipe',
  'equipe.nivel': 'Mudou o nível de acesso',
  'equipe.remover': 'Tirou da equipe',
  'infra.criar_servidor': 'Criou um servidor',
  'infra.manutencao': 'Rodou manutenção',
}

const FIELD = {
  name: 'nome', email: 'e-mail', papel: 'papel', nivel: 'nível', plano: 'plano', senha: 'senha', motivo: 'motivo',
  empresa: 'empresa', dono: 'dono', contasExcluidas: 'contas excluídas', scannerEnabled: 'Scanner', quadrosHabilitado: 'Quadros',
}
const VALUE = { true: 'ligado', false: 'desligado', OWNER: 'Dono', SELLER: 'Vendedor' }
const showValue = (v) => (v == null || v === '' ? 'nenhum' : VALUE[v] || String(v))

export function describeDetail(detail) {
  return Object.entries(detail || {})
    .map(([k, v]) =>
      v && typeof v === 'object' ? `${FIELD[k] || k}: ${showValue(v.de)} → ${showValue(v.para)}` : `${FIELD[k] || k}: ${showValue(v)}`,
    )
    .join(' · ')
}
