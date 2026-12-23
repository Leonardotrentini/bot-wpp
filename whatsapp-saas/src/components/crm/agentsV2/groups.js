// Os seis grupos do editor e a tradução das mensagens do servidor.
import { under } from './ui.jsx'

/** Ordem e dono de cada caminho do rascunho. O primeiro grupo que casar com o caminho é o dono do erro. */
export const GROUPS = [
  { key: 'quem', label: 'Quem é', hint: 'Nome, tom e jeito de falar', paths: ['identidade', 'midia.voz'] },
  { key: 'sabe', label: 'O que sabe', hint: 'Preços, prazos, documentos', paths: ['conhecimento', 'mensagens'] },
  { key: 'vende', label: 'Como vende', hint: 'Etapas e retomada', paths: ['funil', 'followUp', 'posVenda'] },
  { key: 'pessoa', label: 'Quando chama uma pessoa', hint: 'Pedidos, dúvidas, avisos', paths: ['humano', 'alertas'] },
  { key: 'onde', label: 'Onde atende', hint: 'Contas e horário', paths: ['escopo', 'equipe'] },
  { key: 'avancado', label: 'Avançado', hint: 'Modelo, limites, ferramentas', paths: ['cerebro', 'midia', 'ferramentas', 'convivencia', 'seguranca', 'ficha', 'relatorio'] },
]

export const groupOf = (path) => (GROUPS.find((g) => g.paths.some((p) => under(path, p))) || GROUPS.at(-1)).key

/** O servidor ainda fala em estágio, gatilho e lead. A tela fala em etapa, regra e cliente. */
const WORDS = [
  [/Nenhuma conta escolhida: o agente não atende ninguém/g, 'Sem conta escolhida, ele não atende ninguém'],
  [/Modo piloto ligado sem telefones: o agente não responde ninguém/g, 'Só números de teste está ligado e sem nenhum número: ele não responde ninguém'],
  [/Estágio "([^"]+)" sem etapa do Kanban mapeada/g, 'A etapa "$1" não está ligada ao Funil'],
  [/Gatilhos de humano ligados sem destinatário de alerta/g, 'Ninguém foi escolhido para receber os avisos'],
  [/Sem link de catálogo cadastrado/g, 'Falta o link do catálogo'],
  [/enviar_atalho ligado sem atalhos permitidos/g, 'Pode enviar mensagens prontas, mas nenhuma foi escolhida'],
  [/Publique uma versão antes de ligar/g, 'Publique a primeira versão'],
  [/Falta a chave (\w+) da empresa \(modelo principal [^)]+\)/g, 'Falta conectar a chave $1'],
  [/Falta a chave (\w+) para o modelo de tarefas internas \([^)]+\)/g, 'Falta conectar a chave $1'],
  [/Transcrição de áudio ligada sem chave OpenAI da empresa/g, 'Para ouvir áudios, falta conectar a chave OpenAI'],
  [/\bnúmeros do piloto\b/g, 'números de teste'],
  [/Com o piloto desligado/g, 'Com eles desligados'],
  [/ o SLA geral não vale/g, ' o prazo geral não vale'],
  [/o lead fica no vácuo/g, 'o cliente fica sem resposta'],
  [/tipo de alerta/g, 'tipo de aviso'],
  [/Nenhuma conta no escopo/g, 'Escolha as contas que ele atende'],
  [/Uma conta do escopo é atendida pelo SDR Vesto v2/g, 'Uma das contas já usa o atendimento do sistema'],
  [/Este estágio não tem mais toques de follow-up/g, 'Nesta etapa não há mais retomada de contato'],
  [/ainda não sai toque/g, 'ele ainda não retoma o contato'],
  [/Debounce inválido/g, 'Espera inválida'],
  [/Chave do estágio/g, 'Código da etapa'],
  [/Estágio repetido/g, 'Etapa repetida'],
  [/Estágio sem nome/g, 'Etapa sem nome'],
  [/Estágio inicial/g, 'A etapa inicial'],
  [/Próximo estágio/g, 'A próxima etapa'],
  [/pelo menos um estágio/g, 'pelo menos uma etapa'],
  [/ainda não tem etapa no CRM/g, 'ainda não está ligada a uma etapa do Funil'],
  [/\bO estágio/g, 'A etapa'],
  [/\bo estágio/g, 'a etapa'],
  [/\b([nd])o estágio/g, '$1a etapa'],
  [/\bum estágio/g, 'uma etapa'],
  [/Estágio/g, 'A etapa'],
  [/estágio/g, 'etapa'],
  [/Tempo do toque/g, 'O tempo da retomada'],
  [/Chave do gatilho inválida/g, 'Código da regra inválido'],
  [/Gatilho repetido/g, 'Regra repetida'],
  [/Descreva o gatilho para o modelo/g, 'Descreva quando a regra vale'],
  [/Slug do catálogo/g, 'Endereço do catálogo'],
  [/\bo lead\b/g, 'o cliente'],
  [/\blead\b/g, 'cliente'],
  [/\bKanban\b/g, 'Funil'],
  [/follow-ups?/gi, 'retomada de contato'],
]
// Os tipos de aviso chegam com o nome que o servidor usa.
const ALERT_LABELS = {
  humano: 'Passou para uma pessoa (qualquer regra)',
  reclamacao: 'Reclamação, troca ou pedido pago',
  confianca: 'Golpe ou confiança',
  sla: 'Prazo sem resposta',
}
export const alertLabel = (t) => ALERT_LABELS[t.key] || t.label

export const friendly = (msg) => WORDS.reduce((s, [re, to]) => s.replace(re, to), String(msg || ''))

const UNLINKED = /^A etapa "([^"]+)" não está ligada ao Funil\.?$/

/** Vários avisos do servidor: sem repetir, e as etapas soltas numa linha só. */
export function friendlyList(list = []) {
  const all = [...new Set(list.map((m) => friendly(m).trim()).filter(Boolean))]
  const names = all.map((m) => UNLINKED.exec(m)?.[1]).filter(Boolean)
  if (names.length < 2) return all
  const at = all.findIndex((m) => UNLINKED.test(m))
  const rest = all.filter((m) => !UNLINKED.test(m))
  rest.splice(at, 0, `${names.length} etapas não estão ligadas ao Funil: ${names.join(', ')}.`)
  return rest
}

/** Uma mensagem com várias frases, sem frase repetida. */
export const friendlyText = (msg) => friendlyList((String(msg || '').match(/[^.]+(?:\.(?!\s|$)[^.]*)*\.?/g) || [])).join(' ')
