import { isLostStage } from '../../common/Trilho.jsx'

export const NO_STAGE = '__none__'
export const STAGE_COLORS = ['#38bdf8', '#60a5fa', '#a78bfa', '#f472b6', '#fb923c', '#facc15', '#34d399', '#f87171', '#94a3b8']
export const nameKey = (n) => String(n || '').trim().toLowerCase()
export const isQualifiedTag = (tag) => nameKey(tag?.name) === 'qualificado'
export const plural = (n, one, many) => `${Number(n).toLocaleString('pt-BR')} ${n === 1 ? one : many}`

/** Mensagem do servidor com as palavras da tela (o servidor ainda fala "estágio", "Kanban", "lead"). */
export function serverMessage(err, fallback) {
  const data = err?.response?.data
  if (!err?.response) return `${fallback} Confira a internet e tente de novo.`
  if (data?.error === 'LAST_STAGE') return 'O quadro precisa ter pelo menos uma etapa.'
  const msg = String(data?.message || '')
  if (!msg) return `${fallback} Tente de novo.`
  return msg
    .replace(/estágio/g, 'etapa')
    .replace(/Estágio/g, 'Etapa')
    .replace(/\bno Kanban\b/gi, 'no funil')
    .replace(/\bKanban\b/gi, 'funil')
    .replace(/\bleads\b/gi, 'contatos')
    .replace(/\blead\b/gi, 'contato')
}

/** Soma da coluna: vendas registradas ou orçamentos abertos, o que for maior. */
export function columnMoney(cards) {
  let sales = 0
  let quotes = 0
  for (const c of cards) {
    if (c.contact?.purchase) sales += Number(c.contact.purchase.amount) || 0
    else quotes += Number(c.contact?.quote?.amount) || 0
  }
  return { sales, quotes, gold: sales > 0 && sales >= quotes, value: sales >= quotes ? sales : quotes }
}

export function groupByStage(stages, conversations, withUnstaged) {
  const map = new Map(stages.map((s) => [s.id, []]))
  const unstaged = []
  for (const c of conversations) (map.get(c.kanbanStageId) || unstaged).push(c)
  const columns = stages.map((s) => ({ ...s, cards: map.get(s.id), lost: isLostStage(s.name) }))
  if (withUnstaged && unstaged.length) columns.unshift({ id: NO_STAGE, name: 'Sem etapa', color: null, cards: unstaged, lost: false })
  return columns
}

export function move(list, from, to) {
  if (from < 0 || to < 0 || from === to || to >= list.length) return list
  const next = [...list]
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}
