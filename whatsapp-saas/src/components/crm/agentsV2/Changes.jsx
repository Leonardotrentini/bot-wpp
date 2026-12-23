// "O que muda": mostra diferenças de configuração em português, sem JSON na tela.
import { alertLabel, groupOf, GROUPS } from './groups.js'

const NAMES = {
  nome: 'Nome', empresa: 'Empresa', apresentacao: 'Como se apresenta', tom: 'Tom de voz', instrucoes: 'Instruções', emoji: 'Emoji', maxBaloes: 'Mensagens por resposta',
  intervaloMinSeg: 'Espera mínima entre mensagens (s)', intervaloMaxSeg: 'Espera máxima entre mensagens (s)', debounceMinSeg: 'Espera mínima do cliente (s)', debounceMaxSeg: 'Espera máxima do cliente (s)',
  contas: 'Contas que atende', piloto: 'Só números de teste', telefones: 'Números', telefonesBloqueados: 'Números que não responde', cutoverAfter: 'Só conversas criadas depois de',
  modelo: 'Modelo', modeloReserva: 'Modelo se o principal falhar', modeloInterno: 'Modelo de tarefas internas', esforco: 'Quanto pensar', tokens: 'Tamanho máximo da resposta', tokensFu: 'Tamanho máximo ao retomar', contexto: 'Mensagens que relê', timeoutSeg: 'Tempo máximo (s)',
  texto: 'Texto', documentos: 'Documentos', regras: 'Regras comerciais', pedidoMinimo: 'Pedido mínimo', faixas: 'Faixas e descontos', pagamento: 'Pagamento', frete: 'Frete', prazos: 'Prazos', outras: 'Outras regras',
  catalogo: 'Catálogo', slug: 'Endereço do catálogo', link: 'Link', ultimaSync: 'Última atualização', totalProdutos: 'Total de produtos', produtos: 'Produtos', preco: 'Preço', cores: 'Cores', tamanhos: 'Tamanhos', descricao: 'Descrição', categoria: 'Categoria', origem: 'Origem',
  faq: 'Perguntas frequentes', pergunta: 'Pergunta', resposta: 'Resposta', objecoes: 'Objeções', objecao: 'Objeção', ofertas: 'Ofertas com validade', titulo: 'Título', validaDe: 'Vale a partir de', validaAte: 'Vale até', ofertasRoteiro: 'Ofertas com roteiro', links: 'Links', url: 'Endereço', quando: 'Quando usar',
  abertura: 'Primeira mensagem', variantes: 'Versões da primeira mensagem', conversao: 'Funcionou quando', baloes: 'Mensagens', passagem: 'Mensagem ao passar para uma pessoa', padrao: 'Mensagem padrão', porGatilho: 'Por motivo', reserva: 'Se a IA falhar', foraHorario: 'Fora do horário', frasesAnuncio: 'Frases de anúncio', frase: 'Frase', instrucao: 'O que fazer',
  quadroId: 'Quadro do Funil', estagioInicial: 'Começa em', estagios: 'Etapas da conversa', etapaId: 'Etapa no Funil', etapaNome: 'Nome da etapa no Funil', quemAtua: 'Quem atende', objetivo: 'O que precisa conseguir', criterioSaida: 'Quando avançar', proximo: 'Próxima etapa', mensagemEntrada: 'Mensagem ao entrar', aoSair: 'Ao sair', addTags: 'Pôr as tags', removeTags: 'Tirar as tags',
  followUp: 'Retomar contato', toques: 'Mensagens', apos: 'Depois de', unidade: 'Unidade de tempo', angulo: 'O que dizer', ultimo: 'Depois da última', estagio: 'Etapa', janela: 'Horário', inicio: 'Início', fim: 'Fim', distribuirMin: 'Espalhar na abertura (min)', maxSemResposta: 'Parar depois de', diasSemMensagem: 'Não retomar depois de (dias)', responderForaJanela: 'Responder fora do horário', marcos: 'Datas combinadas',
  qualificado: 'Cliente qualificado', criterio: 'Critério', tag: 'Tag', tagPrimeiraResposta: 'Tag na primeira resposta', posVenda: 'Pós-venda',
  gatilhos: 'Regras para chamar uma pessoa', palavras: 'Palavras que ajudam', acao: 'O que faz', tags: 'Tags', mensagem: 'Mensagem ao cliente', alertaTipo: 'Tipo de aviso', parar: 'Parar o agente',
  destinatarios: 'Quem recebe os avisos', telefone: 'WhatsApp', tipos: 'Recebe', instanciaUserId: 'Enviar pelo WhatsApp de', sla: 'Prazo sem resposta', minutos: 'Minutos', maxRealertas: 'Máximo de avisos', template: 'Texto do aviso',
  permitidas: 'Permitidas', tagsDesligam: 'Tags que desligam', tagsBloqueiamFu: 'Tags sem retomada', etapasBloqueiamFu: 'Etapas sem retomada', pausaHumanaHoras: 'Pausa quando alguém responde (h)', maxSemRespostaReativo: 'Parar se o cliente não responder', fluxosSuprimidos: 'Fluxos que não rodam junto',
  audio: 'Áudio', imagem: 'Imagem', voz: 'Voz', limiteConversaDia: 'Limite por conversa por dia', vozId: 'Voz escolhida', vozNome: 'Nome da voz', velocidade: 'Velocidade', maxCaracteres: 'Tamanho máximo',
  responsavel: 'Responsável', horarios: 'Horário da equipe', proibicoes: 'Proibições', naoInventar: 'Nunca inventar', antiInjecao: 'Ignorar quem tenta mudar as regras', campos: 'Ficha', campoKey: 'Campo do contato', label: 'O que anotar', validarTrecho: 'Só anotar o que foi dito', relatorio: 'Relatório diário', hora: 'Hora', key: 'Código',
  seg: 'Segunda', ter: 'Terça', qua: 'Quarta', qui: 'Quinta', sex: 'Sexta', sab: 'Sábado', dom: 'Domingo',
  add_tag: 'Adicionar tag', remove_tag: 'Tirar tag', move_stage: 'Mudar de etapa', escalar_humano: 'Passar para uma pessoa', alertar_responsavel: 'Avisar o responsável', agendar_follow_up: 'Combinar uma data', anotar_contato: 'Anotar no contato', enviar_atalho: 'Enviar atalho', enviar_link_catalogo: 'Enviar link do catálogo', transcrever_audio: 'Ouvir áudio', ler_imagem: 'Ler imagem', consultar_produto: 'Consultar produto',
}
const VALUES = { agente: 'O agente', humano: 'Uma pessoa', encerrado: 'Ninguém', min: 'minutos', h: 'horas', d: 'dias', nunca: 'Nunca', pouco: 'Pouco', livre: 'À vontade' }
/** Nomes de blocos que não ajudam quem lê: "Identidade › Nome" vira "Nome". */
const SKIP = new Set(['identidade', 'cerebro', 'conhecimento', 'escopo', 'mensagens', 'funil', 'humano', 'alertas', 'convivencia', 'midia', 'equipe', 'seguranca', 'ficha', 'ferramentas', 'ativo'])

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v)
const idOf = (x, i) => x.id || x.key || x.nome || x.titulo || x.pergunta || x.objecao || x.frase || x.url || x.telefone || String(i)
const titleOf = (x, i) => x.nome || x.label || x.titulo || x.pergunta || x.objecao || x.frase || x.angulo || x.telefone || x.key || `item ${i + 1}`
const word = (k) => NAMES[k] || (/^\d+$/.test(k) ? `${Number(k) + 1}º` : k.replace(/_/g, ' '))

/** Quebra uma mudança grande (lista inteira) nas linhas que mudaram de verdade. */
function expand(trail, before, after, out) {
  if (same(before, after)) return
  if (isObj(before) && isObj(after)) {
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) expand(SKIP.has(k) ? trail : [...trail, word(k)], before[k], after[k], out)
    return
  }
  if (Array.isArray(before) && Array.isArray(after) && [...before, ...after].every(isObj)) {
    const old = new Map(before.map((x, i) => [idOf(x, i), x]))
    const now = new Map(after.map((x, i) => [idOf(x, i), x]))
    let n = 0
    after.forEach((x, i) => {
      const o = old.get(idOf(x, i))
      if (!o) out.push({ label: [...trail, titleOf(x, i)], add: true }), n++
      else if (!same(o, x)) expand([...trail, titleOf(x, i)], o, x, out), n++
    })
    before.forEach((x, i) => !now.has(idOf(x, i)) && (out.push({ label: [...trail, titleOf(x, i)], del: true }), n++))
    if (!n) out.push({ label: trail, note: 'A ordem mudou.' })
    return
  }
  out.push({ label: trail, before, after })
}

export function changeRows(changes = []) {
  const out = []
  for (const c of changes) {
    const trail = String(c.path)
      .split('.')
      .filter((k) => !SKIP.has(k))
      .map(word)
    const rows = []
    expand(trail, c.antes, c.depois, rows)
    const group = GROUPS.find((g) => g.key === groupOf(c.path))?.label
    rows.forEach((r) => out.push({ ...r, group, label: (r.label.length ? r.label : [group]).join(', ') }))
  }
  return out
}

function show(v, names) {
  if (v === true) return 'Ligado'
  if (v === false) return 'Desligado'
  if (v == null || v === '' || (Array.isArray(v) && !v.length)) return 'Vazio'
  if (Array.isArray(v)) return v.map((x) => (isObj(x) ? titleOf(x, 0) : show(x, names))).join('\n')
  if (isObj(v)) return Object.entries(v).filter(([, x]) => x != null && x !== '').map(([k, x]) => `${word(k)}: ${show(x, names)}`).join('\n')
  return names?.get(v) || VALUES[v] || String(v)
}

/** Diferença linha a linha (LCS). Devolve [{ type: 'same'|'add'|'del', text }]. */
export function lineDiff(before, after) {
  const a = String(before ?? '').replace(/\r\n/g, '\n').split('\n')
  const b = String(after ?? '').replace(/\r\n/g, '\n').split('\n')
  const n = a.length
  const m = b.length
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i -= 1) for (let j = m - 1; j >= 0; j -= 1) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  const out = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ type: 'same', text: a[i] })
      i += 1
      j += 1
    } else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ type: 'del', text: a[i++] })
    else out.push({ type: 'add', text: b[j++] })
  }
  while (i < n) out.push({ type: 'del', text: a[i++] })
  while (j < m) out.push({ type: 'add', text: b[j++] })
  return out
}

export function TextDiff({ before, after }) {
  const [a, b] = [String(before ?? ''), String(after ?? '')]
  if (!a.includes('\n') && !b.includes('\n') && a.length + b.length < 90) {
    return (
      <p className="break-words text-sm text-ink2">
        <span className="sr-only">Antes: </span>
        <s>{a}</s> <span aria-hidden>→</span> <span className="sr-only">Agora: </span>
        <span className="text-ink">{b}</span>
      </p>
    )
  }
  const rows = lineDiff(a, b)
  const moved = (r) => Boolean(r) && r.type !== 'same'
  const keep = rows.map((r, i) => moved(r) || moved(rows[i - 1]) || moved(rows[i + 1]))
  return (
    <div className="max-h-72 overflow-auto rounded-lg bg-s2 px-3 py-2 text-sm leading-[21px]">
      {rows.map((r, i) =>
        keep[i] ? (
          <div key={i} className="flex gap-2">
            <span className={`w-3 shrink-0 text-center ${r.type === 'add' ? 'text-go' : 'text-ink3'}`} aria-label={{ add: 'Entrou', del: 'Saiu' }[r.type]}>
              {{ add: '+', del: '−', same: '' }[r.type]}
            </span>
            <span className={`min-w-0 flex-1 whitespace-pre-wrap break-words ${r.type === 'add' ? 'text-ink' : r.type === 'del' ? 'text-ink2 line-through' : 'text-ink2'}`}>{r.text || ' '}</span>
          </div>
        ) : i > 0 && keep[i - 1] ? (
          <div key={i} className="pl-5 text-ink3">
            …
          </div>
        ) : null,
      )}
    </div>
  )
}

/** names: id → nome (contas, etapas, fluxos), para nunca mostrar código. */
export function ChangeList({ changes, names, max = 200 }) {
  const rows = changeRows(changes)
  return (
    <ul className="divide-y divide-line border-y border-line">
      {rows.slice(0, max).map((r, i) => (
        <li key={i} className="space-y-1 py-2.5">
          <p className="break-words text-sm font-semibold text-ink">
            {r.label}
            {r.group && r.group !== r.label ? <span className="ml-2 text-xs font-normal text-ink3">{r.group}</span> : null}
          </p>
          {r.add || r.del || r.note ? <p className="text-sm text-ink2">{r.note || (r.add ? 'Entrou na lista.' : 'Saiu da lista.')}</p> : <TextDiff before={show(r.before, names)} after={show(r.after, names)} />}
        </li>
      ))}
      {rows.length > max && <li className="py-2.5 text-sm text-ink3">E mais {rows.length - max}.</li>}
    </ul>
  )
}

export const metaNames = (meta) =>
  new Map([
    ...(meta?.accounts || []).map((a) => [a.userId, a.name]),
    ...(meta?.stages || []).map((s) => [s.id, s.name]),
    ...(meta?.flows || []).map((f) => [f.id, f.name]),
    ...(meta?.quadros || []).map((q) => [q.id, q.nome]),
    ...(meta?.quickReplies || []).map((q) => [q.id, `/${q.shortcut}`]),
    ...(meta?.models || []).map((m) => [m.id, m.label]),
    ...(meta?.alertTypes || []).map((t) => [t.key, alertLabel(t)]),
  ])
