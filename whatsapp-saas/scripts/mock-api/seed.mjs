// Dados iniciais do CRM: contas, quadros, etapas, tags, contatos, conversas, mensagens, vendas e lembretes.
// Nomes, lojas e telefones são inventados (55119 0000-xxxx não existe).
import { EMPTY, MIN, HOUR, DAY, NOW, rnd, int, pick, chance, sample, iso, ago, ahead, brl, workTime, avatarUri, productImage, voiceNote, pdfDoc } from './util.mjs'

export const users = [
  { id: 'u1', name: 'Carlos Mendes', email: 'carlos@lumiatacado.test', phone: '5511900000001', avatar: null, role: 'ADMIN', orgRole: 'OWNER' },
  { id: 'u2', name: 'Juliana Prado', email: 'juliana.vendedor@lumiatacado.test', phone: '5511900000002', avatar: avatarUri('Juliana Prado', 2), role: 'USER', orgRole: 'SELLER' },
  { id: 'u3', name: 'Rafael Nogueira', email: 'rafael.vendedor@lumiatacado.test', phone: '5511900000003', avatar: null, role: 'USER', orgRole: 'SELLER' },
  { id: 'u4', name: 'Beatriz Amaral', email: 'beatriz.vendedor@lumiatacado.test', phone: '5511900000004', avatar: avatarUri('Beatriz Amaral', 4), role: 'USER', orgRole: 'SELLER' },
]
export const org = { id: 'o1', name: 'Lumi Atacado de Moda', createdAt: ago(412 * DAY) }
export const plan = { id: 'plan-pro', name: 'Pro', slug: 'pro', maxGroups: 50 }

const at = (d) => ago(d * DAY)
export const quadros = [
  { id: 'qd1', nome: 'Vendas', ordem: 0, padrao: true, entradaDeLeads: true, arquivado: false, createdAt: at(300), updatedAt: at(4) },
  { id: 'qd2', nome: 'Pós-venda', ordem: 1, padrao: false, entradaDeLeads: false, arquivado: false, createdAt: at(120), updatedAt: at(9) },
  { id: 'qd3', nome: 'Personalizados', ordem: 2, padrao: false, entradaDeLeads: false, arquivado: false, createdAt: at(60), updatedAt: at(2) },
]
export const equipes = {
  qd2: [{ userId: 'u2', naEquipe: true, permissao: 'usar', recebeLeads: false }, { userId: 'u3', naEquipe: false, permissao: 'usar', recebeLeads: false }, { userId: 'u4', naEquipe: true, permissao: 'editar_etapas', recebeLeads: false }],
  qd3: [{ userId: 'u2', naEquipe: false, permissao: 'usar', recebeLeads: false }, { userId: 'u3', naEquipe: true, permissao: 'editar_etapas', recebeLeads: true }, { userId: 'u4', naEquipe: true, permissao: 'usar', recebeLeads: false }],
}
const st = (id, name, color, sortOrder, quadroId = 'qd1', isDefault = false) => ({ id, name, color, sortOrder, isDefault, quadroId })
export const stages = [
  st('s1', 'Novo lead', '#38bdf8', 0, 'qd1', true), st('s2', 'Qualificação', '#a78bfa', 1), st('s3', 'Catálogo enviado', '#f472b6', 2),
  st('s4', 'Negociação', '#fbbf24', 3), st('s5', 'Orçamento', '#fb923c', 4), st('s6', 'Venda realizada', '#34d399', 5), st('s7', 'Sem interesse', '#94a3b8', 6),
  st('s8', 'Pedido separado', '#38bdf8', 0, 'qd2'), st('s9', 'Enviado', '#a78bfa', 1, 'qd2'), st('s10', 'Entregue', '#34d399', 2, 'qd2'), st('s11', 'Recompra', '#fbbf24', 3, 'qd2'),
  st('s12', 'Briefing', '#f472b6', 0, 'qd3'), st('s13', 'Arte em aprovação', '#fbbf24', 1, 'qd3'), st('s14', 'Produção', '#fb923c', 2, 'qd3'), st('s15', 'Finalizado', '#34d399', 3, 'qd3'),
]
export const tags = EMPTY ? [] : [
  ['t1', 'QUALIFICADO', '#22c55e'], ['t2', 'Lojista', '#38bdf8'], ['t3', 'Revendedora', '#f472b6'], ['t4', 'Plus size', '#a78bfa'], ['t5', 'Jeans', '#6366f1'],
  ['t6', 'Fitness', '#14b8a6'], ['t7', 'Orçamento enviado', '#fb923c'], ['t8', 'VIP', '#eab308'], ['t9', 'Feira de julho', '#94a3b8'], ['t10', 'ATENDIMENTO HUMANO', '#ef4444'],
  ['t11', 'Primeira compra', '#84cc16'], ['t12', 'Veio de anúncio com nome de campanha comprido', '#0ea5e9'],
].map(([id, name, color]) => ({ id, name, color }))

const PEOPLE = [
  'Mariana Ribeiro · Bella Moda', 'Loja Encanto Feminino', 'Patrícia Lemos', 'Ateliê Dona Flor', 'Rogério Batista', 'Vitrine 21 Multimarcas', 'Camila Teixeira', null,
  'Boutique Maria Bonita', 'Simone Duarte', 'Armazém do Jeans Premium e Acessórios de Santa Cruz do Capibaribe', 'Tati', 'Helena Moura', 'Nova Era Store', 'Jéssica Freitas', 'Casa da Moda Plus',
  'Fernanda Queiroz', null, 'Estilo & Cia', 'Bruno Tavares', 'Cláudia Fontes', 'Garagem 47', 'Rosana Vieira', 'Mundo Fitness', 'Luana Castilho', 'D’Lua Boutique', 'Aline Barreto', 'Zé', 'Sacoleira da Vila', 'Gabriela Nunes',
  'Ponto Chique', null, 'Renata Sampaio', 'Trama Urbana', 'Daniela Coelho', 'Império das Blusas', 'Priscila Andrade', 'Closet da Nanda', 'Marcos Paulo Figueiredo', 'Flor de Lis Moda Íntima',
  'Viviane Rocha', 'Outlet Avenida', 'Sandra Meireles', 'Kelly Monteiro', 'Ana Beatriz de Albuquerque Cavalcanti', 'Moda Center Lojinha 12', 'Tereza Campos', null, 'Oficina do Vestido', 'Isabela Porto',
  'Loja Primavera', 'Cristiane Belmonte', 'Passarela Popular', 'Débora Lins', 'Edson Guimarães', 'Boutique Aurora', 'Natália Brito', 'Vestiário 8', 'Lorena Pacheco', 'Rede Mais Estilo',
  'Michele Farias', null, 'Atelier Oliva', 'Joana Siqueira', 'Brechó Chic', 'Raquel Dornelles', 'Loja da Dedé', 'Fábio Sarmento', 'Moda Praia Maré Alta', 'Elaine Couto', 'Espaço Mulher', 'Tamires Leal', 'Conceito M', 'Wanda Pires', 'Lojas Cristal', 'Yasmin Aragão',
]
const CAMPAIGNS = ['Atacado · Coleção Verão', 'Lookalike lojistas SP', 'Remarketing catálogo', 'Jeans · clique no WhatsApp']
export const PRODUCTS = ['vestido midi canelado', 'blusa ombro só', 'calça wide leg jeans', 'conjunto fitness sem costura', 'cropped de linho', 'macacão pantalona', 'saia plissada', 'camisa oversized']
const NOTES = ['Loja física no centro, compra a cada 20 dias. Prefere receber grade fechada P ao G.', 'Pediu para falar só depois das 14h.', 'Já comprou com a Juliana na feira. Gosta de tons terrosos.', 'CNPJ em abertura. Avisar quando a coleção nova chegar.', 'Duas lojas (matriz e shopping). Decide junto com a sócia.\n\nPagamento: PIX com 5% ou 3x no cartão.']

export const contacts = []
export const conversations = []
export const messages = {} // conversationId → [mensagem]
export const media = {} // messageId → { kind, mimetype, base64 }
export const activities = {} // contactId → [atividade]
export const reminders = []

let mid = 0
export const makeMessage = (c, o = {}) => {
  const id = o.id || `m${++mid}`
  return {
    id, conversationId: c.id, messageId: `WA${id}`, fromMe: false, senderJid: c.remoteJid, type: 'text', mediaKind: null, hasMedia: false, body: '', mediaMime: null, mediaName: null,
    status: o.fromMe ? 'read' : 'received', source: o.fromMe ? 'app' : 'webhook', timestamp: iso(NOW), deleted: false, edited: false, quoted: null, ...o,
  }
}
export const previewOf = (m) => {
  if (!m) return ''
  if (m.deleted) return 'Mensagem apagada'
  const icon = { image: '📷 Imagem', video: '🎬 Vídeo', audio: '🎤 Áudio', document: '📄 Documento' }[m.mediaKind]
  return icon ? (m.body ? `${icon} · ${m.body}` : icon) : m.body
}
export const addActivity = (contactId, type, label, payload = {}, when = Date.now()) => {
  const a = { id: `a${++mid}`, type, label, payload, at: iso(when) }
  ;(activities[contactId] ||= []).unshift(a)
  activities[contactId].sort((x, y) => (x.at < y.at ? 1 : -1))
  return a
}

// ── roteiros de conversa: [quem, texto] (c = cliente, v = vendedor) ──
const OPEN = [
  [['c', 'Oi, boa tarde! Vi o anúncio de vocês, trabalham com atacado?'], ['v', 'Oi, boa tarde! Trabalhamos sim 😊 Você compra pra loja ou revende?'], ['c', 'Tenho loja física e vendo no Instagram também'], ['v', 'Que ótimo! De qual cidade você fala?'], ['c', 'Campinas, interior de SP']],
  [['c', 'Bom dia, quero o catálogo'], ['v', 'Bom dia! Claro. É pra revenda?'], ['c', 'isso, revendo pra amigas e pelo status'], ['v', 'Perfeito. Você procura mais vestido, jeans ou fitness?'], ['c', 'Vestido e blusinha']],
  [['c', 'Olá'], ['c', 'Qual o pedido mínimo?'], ['v', 'Olá! O mínimo é de 12 peças, pode misturar modelos e tamanhos.'], ['c', 'Ah que bom, achei que era por modelo'], ['v', 'Não não, sortido mesmo. Já tem ideia do que quer levar?']],
]
const MID = [
  (p) => [['v', `Esse aqui é o ${p}, saiu demais essa semana. No atacado fica R$ 42,90 a partir de 12 peças e R$ 38,90 a partir de 30.`], ['c', 'Lindo!! Tem em quais cores?'], ['v', 'Preto, off white, terracota, verde oliva e azul marinho.'], ['c', 'Terracota eu amo'], ['c', 'Tem G e GG?'], ['v', 'Tem do P ao GG. Quer que eu separe uma grade sortida pra você ver o total?'], ['c', 'Pode ser, umas 20 peças']],
  (p) => [['c', `Tem ${p}?`], ['v', 'Tem sim! Chegou reposição ontem.'], ['c', 'Me passa o valor por favor'], ['v', 'R$ 54,90 unidade no atacado. Acima de 30 peças cai pra R$ 49,90.'], ['c', 'Hmm achei um pouco alto, no outro fornecedor pago 47'], ['v', 'Entendo! O nosso é tecido com elastano e costura reforçada, a troca por defeito é na hora. Se você levar 30 eu consigo ajudar no frete. O que acha?'], ['c', 'Vou ver com a minha sócia e te falo']],
  (p) => [['v', `Separei ${p} em três cores pra você ver.`], ['c', 'Esse do meio tem transparência?'], ['v', 'Não, é forrado. Posso te mandar um vídeo mostrando o caimento, quer?'], ['c', 'Quero sim!'], ['c', 'E o prazo pra chegar aqui?'], ['v', 'Despachamos em até 2 dias úteis depois do pagamento. Me passa seu CEP que eu já calculo o frete?'], ['c', '13000-000']],
]
const CLOSE = [
  [['v', 'Fechou 24 peças: total de R$ 1.029,60 + frete de R$ 48,00. Prefere PIX ou cartão?'], ['c', 'PIX tem desconto?'], ['v', 'Tem 5%! Fica R$ 978,12 nas peças.'], ['c', 'Fechado, manda a chave'], ['c', 'Paguei agora, vou te mandar o comprovante'], ['v', 'Recebido, muito obrigado! Assim que despachar te mando o rastreio 📦']],
  [['v', 'Conseguiu falar com a sua sócia?'], ['c', 'Ainda não, essa semana tá corrida'], ['v', 'Tranquilo! A promoção de 5% vai até sexta. Quer que eu deixe a grade reservada até lá?'], ['c', 'Pode deixar por favor']],
  [['c', 'Consegue parcelar?'], ['v', 'Consigo em até 3x sem juros no cartão. Mando o link?'], ['c', 'Manda, por favor'], ['v', 'Prontinho, é só abrir e escolher as parcelas 😊']],
]
const LONG = 'Oi! Desculpa a demora, aqui na loja hoje foi uma loucura. Então, conversei com a minha irmã que cuida da parte financeira e a gente decidiu montar o pedido assim: 6 vestidos midi (2 P, 2 M, 2 G) em terracota e off white, 8 blusas ombro só sortidas, 4 calças wide leg na lavagem clara (38, 40, 42 e 44) e, se ainda tiver, 6 conjuntos fitness na cor preta.\n\nSobre o envio, da última vez veio pela transportadora e demorou 6 dias, será que dá pra mandar por outro caminho? Eu preciso que chegue antes do dia 10, porque vamos fazer uma live de lançamento com as clientes do grupo. Se der certo eu já quero deixar combinado um pedido por mês com vocês.'

/** Monta uma conversa. rich = inclui mídia, citação, apagada, editada e todos os status de entrega. */
const buildThread = (conv, idx, count, endMs, rich) => {
  const p = PRODUCTS[idx % PRODUCTS.length]
  let script = [...OPEN[idx % 3], ...MID[idx % 3](p), ...CLOSE[idx % 3]]
  for (let k = 1; script.length < count; k++) script = [...script, ...MID[(idx + k) % 3](PRODUCTS[(idx + k) % PRODUCTS.length]), ...CLOSE[(idx + k) % 3]]
  script = script.slice(0, count)
  const list = []
  let t = endMs
  const gaps = script.map((_, i) => (i % 11 === 10 ? int(9, 28) * HOUR : int(1, 14) * MIN))
  for (const g of gaps) t -= g
  script.forEach(([who, body], i) => {
    t += gaps[i]
    const fromMe = who === 'v'
    list.push(makeMessage(conv, { fromMe, body, timestamp: iso(t), ...(fromMe && conv.aiEnabled ? { source: 'ai' } : fromMe && i === 1 && idx % 4 === 1 ? { source: 'flow' } : {}) }))
  })
  if (rich) {
    const n = list.length
    const attach = (i, m, extra) => { media[list[i].id] = m; Object.assign(list[i], { type: m.kind, mediaKind: m.kind, hasMedia: true, mediaMime: m.mimetype, mediaName: null, ...extra }) }
    const free = (from, me) => list.findIndex((m, i) => i >= from && m.fromMe === me && m.type === 'text' && !m.quoted)
    attach(free(5, true), productImage(p, idx), {})
    attach(free(9, true), productImage(PRODUCTS[(idx + 3) % 8], idx + 3), { body: '' })
    attach(free(7, false), voiceNote(5 + (idx % 6)), { body: '' })
    attach(free(13, true), voiceNote(9), { body: '' })
    attach(free(11, false), productImage('Print da cliente', idx + 1), { body: 'Queria nesse estilo aqui' })
    attach(free(15, true), pdfDoc('Catalogo Lumi Atacado'), { body: '', mediaName: 'Catálogo Lumi — Verão.pdf' })
    let i = free(14, false); list[i].body = LONG
    i = free(17, true); list[i].body = 'O link do catálogo completo é https://catalogo.lumiatacado.test/verao?cor=terracota — dá pra montar o pedido por lá.'
    i = free(12, true); list[i].quoted = { messageId: list[i - 3].messageId, fromMe: list[i - 3].fromMe, body: previewOf(list[i - 3]) }
    i = free(16, false); list[i].quoted = { messageId: list[i - 2].messageId, fromMe: list[i - 2].fromMe, body: previewOf(list[i - 2]) }
    i = free(18, true); Object.assign(list[i], { deleted: true, type: 'deleted', body: '' })
    i = free(19, true); list[i].edited = true
    if (n > 24) { i = free(20, false); Object.assign(list[i], { deleted: true, type: 'deleted', body: '' }) }
    // Status de entrega nas últimas mensagens enviadas.
    const mine = list.filter((m) => m.fromMe && !m.deleted).slice(-5)
    ;['failed', 'read', 'delivered', 'sent', 'pending'].slice(-mine.length).forEach((s, k) => { mine[k].status = s })
  }
  return list
}

const STAGE_PLAN = [['s4', 10], ['s1', 14], ['s2', 11], ['s3', 9], ['s5', 7], ['s6', 9], ['s7', 4], ['s8', 2], ['s9', 2], ['s10', 1], ['s11', 1], ['s12', 2], ['s13', 1], ['s14', 1], ['s15', 1], [null, 1]]
const stageList = STAGE_PLAN.flatMap(([id, n]) => Array(n).fill(id))
// Intercala para os dez primeiros não caírem todos na mesma etapa.
const stageAt = (i) => (i < 10 ? ['s4', 's2', 's5', 's3', 's1', 's6', 's4', 's1', 's13', 's9'][i] : stageList[(i * 7) % stageList.length])

if (!EMPTY) {
  const lastGap = (i) => (i < 6 ? int(1, 9) * MIN + i * 7 * MIN : i < 18 ? i * 32 * MIN : (i - 16) * 9 * HOUR + int(0, 200) * MIN)
  PEOPLE.forEach((name, i) => {
    const n = String(i + 1).padStart(4, '0')
    const phone = `551190000${String(1000 + i)}`
    const isLid = i === 47
    const stage = stageAt(i)
    const createdAt = NOW - lastGap(i) - (i < 18 ? int(1, 25) : int(2, 80)) * DAY
    const contact = {
      id: `ct${i + 1}`, userId: ['u1', 'u2', 'u3', 'u4', 'u2'][i % 5], remoteJid: isLid ? `90000000${n}@lid` : `${phone}@s.whatsapp.net`,
      name: name || (isLid ? '' : phone), savedName: name && i % 3 ? name : null, pushName: name ? name.split(' · ')[0] : null, phone: isLid ? null : phone,
      avatarUrl: name && i % 3 === 0 ? avatarUri(name, i) : null, isLid, needsIdentification: isLid, notes: i % 6 === 0 ? NOTES[(i / 6) % NOTES.length] : '', instagram: i % 7 === 0 && name ? `@${name.toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '').slice(0, 18)}` : '',
      archived: i >= 73, archivedAt: i >= 73 ? ago(6 * DAY) : null, createdAt: iso(createdAt), quote: null, purchase: null, lastSeenAt: null,
      tagIds: [...new Set([...(i % 9 === 0 ? ['t8'] : []), ...sample(['t2', 't3', 't4', 't5', 't6', 't9', 't11'], int(0, 3)), ...(['s4', 's5', 's6'].includes(stage) ? ['t1'] : []), ...(stage === 's5' ? ['t7'] : []), ...(i === 2 ? ['t10', 't12', 't4', 't5'] : [])])],
      attribution: i % 4 === 0 ? { source: pick(['ctwa', 'ctwa', 'lp', 'both']), campaign: CAMPAIGNS[(i / 4) % 4] } : null,
    }
    contacts.push(contact)
    const conv = {
      id: i === 0 ? 'mock-c1' : `mock-c${i + 1}`, userId: contact.userId, remoteJid: contact.remoteJid, contactId: contact.id, status: contact.archived ? 'archived' : i % 13 === 5 ? 'pending' : i % 11 === 7 ? 'resolved' : 'open',
      unreadCount: [0, 2, 0, 5, 0, 1, 0, 0, 12, 0][i % 10] && i < 45 ? [0, 2, 0, 5, 0, 1, 0, 0, 12, 0][i % 10] : 0, assignedTo: 'human', aiEnabled: [1, 4, 11, 19, 26].includes(i), aiAgentId: null, kanbanStageId: stage, kanbanOrder: i, syncStatus: 'DONE', oldestSyncedAt: iso(createdAt), createdAt: iso(createdAt),
    }
    if (conv.aiEnabled) Object.assign(conv, { assignedTo: 'ai', aiAgentId: 'ag1' })
    const thread = buildThread(conv, i, i < 10 ? [58, 34, 46, 29, 25, 41, 31, 38, 27, 52][i] : int(3, 9), NOW - lastGap(i), i < 10)
    // Quem tem não lidas precisa terminar em mensagem do cliente.
    if (conv.unreadCount) thread.push(makeMessage(conv, { body: pick(['Oi, conseguiu ver pra mim?', 'Ainda tem esse modelo?', 'Me manda mais fotos por favor', 'Qual o valor do frete pra cá?']), timestamp: iso(NOW - lastGap(i) + 20_000) }))
    messages[conv.id] = thread
    conversations.push(conv)

    addActivity(contact.id, 'lead_created', contact.attribution ? `Lead criado · ${contact.attribution.campaign}` : 'Lead criado', {}, createdAt)
    if (contact.savedName) addActivity(contact.id, 'contact_named', `Contato salvo como ${contact.savedName}`, { name: contact.savedName }, createdAt + 2 * HOUR)
    contact.tagIds.forEach((t, k) => addActivity(contact.id, 'tag_added', `Tag adicionada: ${tags.find((x) => x.id === t).name}`, { tagId: t }, createdAt + (k + 3) * HOUR))
    const s = stages.find((x) => x.id === stage)
    if (s && stage !== 's1') addActivity(contact.id, 'stage_changed', `Movido para ${s.name}`, { stageId: stage }, Math.min(createdAt + 20 * HOUR, NOW - 2 * MIN))
    if (['s5', 's6', 's8', 's9', 's10'].includes(stage) || i % 8 === 3) {
      const amount = int(38, 420) * 10 + 0.9
      const when = Math.max(createdAt, NOW - lastGap(i) - int(1, 40) * HOUR)
      contact.quote = { amount, currency: 'BRL', savedAt: iso(when), tagName: 'Orçamento enviado' }
      addActivity(contact.id, 'quote_saved', `Orçamento salvo: ${brl(amount)}`, { amount }, when)
    }
  })
  // 60 vendas em 60 dias: clientes que voltam aparecem mais de uma vez.
  const buyers = contacts.filter((c, i) => c.name && !c.archived && (['s6', 's8', 's9', 's10', 's11'].includes(conversations[i].kanbanStageId) || i % 3 === 0))
  const seen = new Set()
  for (let k = 59; k >= 0; k--) {
    const c = buyers[(k * 5 + int(0, 3)) % buyers.length]
    const amount = Math.round(int(42, 560) * 10 + rnd() * 9) + 0.9
    const customerType = k % 17 === 0 ? null : seen.has(c.id) ? 'returning' : chance(0.75) ? 'new' : 'returning'
    seen.add(c.id)
    addSale(c, { amount, customerType, ticket: `PED-${2210 - k}` }, workTime(k))
  }
  const rem = (i, note, when) => reminders.push({ id: `r${reminders.length + 1}`, contactId: `ct${i}`, note, scheduledAt: iso(when), status: 'pending', dismissed: false })
  rem(1, 'Confirmar se o pedido chega antes da live do dia 10', NOW - 3 * HOUR); rem(3, 'Ligar para fechar a grade de jeans', NOW - 26 * HOUR); rem(12, 'Enviar tabela nova', NOW - 4 * DAY); rem(6, 'Cobrar comprovante do PIX', NOW - 25 * MIN)
  rem(1, 'Oferecer reposição de terracota', NOW + 5 * DAY); rem(2, 'Retomar conversa sobre frete', NOW + 2 * HOUR); rem(5, 'Mandar vídeo do caimento', NOW + 20 * HOUR); rem(9, 'Perguntar da aprovação da arte', NOW + 2 * DAY); rem(21, 'Oferecer coleção nova', NOW + 9 * DAY); rem(34, '', NOW + 3 * DAY)
}

export function addSale(contact, { amount, customerType = null, ticket = '' }, when = Date.now()) {
  contact.purchase = { amount, ticket: ticket || null, customerType, currency: 'BRL', confirmedAt: iso(when) }
  const kind = customerType === 'new' ? ' · Cliente novo' : customerType === 'returning' ? ' · Cliente antigo' : ''
  return addActivity(contact.id, 'purchase_confirmed', `Compra confirmada: ${brl(amount)}${kind}`, { amount, ticket: ticket || null, customerType }, when)
}

const listed = (rows) => (EMPTY ? [] : rows())
export const quickReplies = listed(() => [
  ['boasvindas', 'Boas-vindas', 'Oi! Seja bem-vinda à Lumi Atacado 😊 Me conta: você compra pra loja ou revende?'], ['minimo', 'Pedido mínimo', 'Nosso pedido mínimo é de 12 peças, podendo misturar modelos, cores e tamanhos.'],
  ['pagamento', 'Formas de pagamento', 'Trabalhamos com PIX (5% de desconto), cartão em até 3x sem juros e boleto para CNPJ.'], ['frete', 'Frete e prazo', 'Despachamos em até 2 dias úteis. Me passa seu CEP que eu calculo o frete agora?'],
  ['catalogo', 'Catálogo de verão', 'Segue o catálogo completo da coleção 👇', 'document'], ['foto', 'Foto do mais vendido', 'Esse é o campeão da semana!', 'image'], ['troca', 'Política de troca', 'Trocas por defeito em até 7 dias após o recebimento, sem custo de frete.'],
].map(([shortcut, title, body, mediaType], i) => ({ id: `qr${i + 1}`, shortcut, title, body, mediaType: mediaType || 'none', mediaMime: mediaType === 'image' ? 'image/svg+xml' : mediaType ? 'application/pdf' : null, mediaName: mediaType === 'image' ? 'vestido.svg' : mediaType ? 'Catálogo verão.pdf' : null, hasMedia: Boolean(mediaType) })))

const flow = (id, name, enabled, trigger, conditions, actions, extra = {}) => ({ id, name, enabled, enabledAt: enabled ? at(12) : null, trigger, conditions, actions, cooldownPerContactHours: 24, quietHours: null, cancelIfHumanReplies: true, createdAt: at(40), ...extra })
const say = (body, extra = {}) => ({ type: 'send_message', body, bodyVariants: [], mediaType: 'none', ...extra })
export const flows = listed(() => [
  flow('f1', 'Boas-vindas para lead novo', true, { type: 'new_conversation' }, [], [say('Oi! Aqui é da Lumi Atacado 😊 Você compra pra loja ou revende?', { bodyVariants: ['Olá! Que bom ter você aqui. É pra revenda?'] }), { type: 'add_tag', tagId: 't2' }]),
  flow('f2', 'Pediu catálogo', true, { type: 'keyword', keywords: ['catálogo', 'catalogo', 'tabela'], matchMode: 'contains' }, [{ type: 'not_has_tag', value: 't10' }], [say('Prontinho, esse é o nosso catálogo atualizado 👇'), { type: 'move_stage', stageId: 's3' }]),
  flow('f3', 'Sem resposta há 24 horas', true, { type: 'no_reply', delayUnit: 'hours', delayValue: 24, hours: 24 }, [{ type: 'stage_is', value: 's4' }], [say('Oi! Conseguiu dar uma olhada? Posso separar sua grade se quiser.')], { quietHours: { enabled: true, start: '20:00', end: '08:00' } }),
  flow('f4', 'Agradecer a compra', true, { type: 'stage_change', stageId: 's6' }, [], [say('Muito obrigado pela compra! Assim que despachar eu te mando o rastreio 📦'), { type: 'set_status', value: 'resolved' }]),
  flow('f5', 'Lead VIP vai para atendimento humano', false, { type: 'tag_added', tagId: 't8', tagIds: ['t8'] }, [], [{ type: 'add_tag', tagId: 't10' }, { type: 'stop_flows' }]),
  flow('f6', 'Ativar agente de IA no primeiro contato com quem chegou pelo anúncio de jeans', false, { type: 'keyword', keywords: ['anúncio', 'jeans'], matchMode: 'contains' }, [], [{ type: 'assign_ai', agentId: '' }], { cooldownPerContactHours: 72 }),
])
export const flowRuns = Object.fromEntries(flows.map((f, i) => [f.id, f.enabled ? Array.from({ length: 14 - i * 3 }, (_, k) => ({ id: `${f.id}-run${k}`, conversationId: conversations[(k * 4 + i) % conversations.length].id, status: k % 6 === 4 ? 'error' : k % 5 === 3 ? 'skipped' : 'ok', detail: k % 6 === 4 ? 'WhatsApp desconectado no momento do envio.' : k % 5 === 3 ? 'Contato já recebeu este fluxo nas últimas 24 h.' : 'Mensagem enviada.', createdAt: ago(k * 7 * HOUR + int(3, 90) * MIN) })) : []]))

export const scheduled = listed(() => Array.from({ length: 14 }, (_, i) => {
  const c = contacts[(i * 5 + 2) % 70]
  const status = i < 7 ? 'pending' : i < 11 ? 'sent' : i === 11 ? 'failed' : 'canceled'
  const sendAt = i < 7 ? NOW + (i * 5 + 1) * HOUR : NOW - (i - 6) * 19 * HOUR
  return { id: `sch${i + 1}`, batchId: i % 3 === 0 ? null : `lote-${i < 7 ? 'reposicao' : 'feira'}`, conversationId: `mock-c${c.id.slice(2)}`, body: pick(['Oi! Chegou reposição do vestido midi que você gostou. Quer que eu separe?', 'Passando pra lembrar que a condição de 5% no PIX vai até sexta 😊', 'Sua grade já está separada aqui. Posso fechar o pedido?']), sendAt: iso(sendAt), status, error: status === 'failed' ? 'Número sem WhatsApp.' : null, sentAt: status === 'sent' ? iso(sendAt + 9000) : null, createdAt: ago(3 * DAY + i * HOUR), createdBy: pick(users).name, contactName: c.name, contactPhone: c.phone }
}))

export const waiting = listed(() => [
  [3, 184, true, 'Pronto para orçamento', 'Ana', 2, null], [9, 47, true, 'Pediu vídeo do produto', 'Ana', 1, null], [15, 22, false, 'Dúvida sobre golpe / confiança', 'Ana', 0, null], [22, 380, true, 'Pedido de desconto fora da tabela', 'Bia', 0, 'sem_destinatario'], [30, 8, false, 'Interesse em personalizado', 'Ana', 0, null], [38, 61, true, 'Reclamação de troca', 'Bia', 1, 'sem_aviso'],
].map(([i, minutos, atrasada, motivo, agente, lembretes, semAviso], k) => ({ id: `w${k + 1}`, conversationId: `mock-c${i}`, nome: contacts[i - 1].name, since: NOW - minutos * MIN, atrasada, motivo, agente, lembretes, semAviso })))
export const waitingAlerts = listed(() => [
  { id: 'wa1', conversationId: 'mock-c22', nome: contacts[21]?.name, criadoEm: ago(6 * HOUR), erro: 'Nenhum responsável com WhatsApp conectado.', desistiu: true, proximaTentativa: null },
  { id: 'wa2', conversationId: 'mock-c38', nome: contacts[37]?.name, criadoEm: ago(55 * MIN), erro: 'Tempo esgotado ao enviar o aviso.', desistiu: false, proximaTentativa: ahead(5 * MIN) },
])
export const importBatches = listed(() => [
  { id: 'lote-1', batchId: 'lote-1', fileName: 'clientes-feira-julho.csv', tagLote: 'Feira de julho', etapaPadrao: 'Novo lead', total: 48, matchedCount: 11, createdCount: 34, invalidCount: 2, duplicateCount: 1, status: 'committed', undoneAt: null, createdAt: ago(18 * DAY), createdBy: 'Carlos Mendes' },
  { id: 'lote-2', batchId: 'lote-2', fileName: 'revendedoras.xlsx', tagLote: '', etapaPadrao: 'Qualificação', total: 12, matchedCount: 0, createdCount: 12, invalidCount: 0, duplicateCount: 0, status: 'undone', undoneAt: ago(39 * DAY), createdAt: ago(40 * DAY), createdBy: 'Beatriz Amaral' },
])
