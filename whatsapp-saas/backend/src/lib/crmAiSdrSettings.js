/**
 * Configuração EDITÁVEL do SDR Vesto v2 (por conta), com fallback para os valores do código/env.
 *
 * - Padrões = exatamente o que o código e as variáveis de ambiente já definem hoje.
 * - O banco guarda só o que foi alterado na tela (CrmAiSdrConfigVersion.overrides); a versão
 *   mais recente é a ativa. Sem versão salva (ou sem a tabela) → vale 100% o padrão.
 * - Kill switch (AI_SDR_ENABLED / AI_SDR_MODE) e segredos NÃO passam por aqui: continuam no ambiente.
 * - get() é síncrono (cache em memória). Os pontos de entrada do SDR chamam ensureFresh() antes.
 * - O "Testar" roda com valores de rascunho dentro de um AsyncLocalStorage: nunca vaza para
 *   respostas reais que estejam sendo geradas ao mesmo tempo.
 */

const { AsyncLocalStorage } = require("async_hooks")

const offersLib = require("./offers")
const campanhasLib = require("./crmAiSdrCampanhas")
const als = new AsyncLocalStorage()
const TTL_MS = 20_000

let cache = { overrides: {}, version: 0, loadedAt: 0, effective: null }
/** prisma visto por último em ensureFresh(): permite que get() (síncrono) renove o cache em segundo plano. */
let boundPrisma = null
let refreshing = null
let defaultsMemo = null

const HOUR = 3600_000

// ───────────────────────── modelos de texto padrão ─────────────────────────

/** Instruções fixas do system prompt. Os {{campos}} são preenchidos a cada resposta. */
const DEFAULT_INSTRUCTIONS = `Você é o Leonardo (SDR da Vesto) no WhatsApp da VESTO OFICIAL.
Modo: rascunho/auto interno — responda como Leonardo (1ª pessoa).
Regras inegociáveis da base de conhecimento (v2).
Ferramentas: horários, tags, etapas, escalar, IG, pacote Raul, aviso Leo, criar_evento_call (Meet automático).
AGENDA REAL (Google Calendar conectado): nunca invente horário. Se o lead negou a ligação ou quer agendar, chame horarios_livres e ofereça EXATAMENTE os {{qtdHorarios}} horários retornados (labelSp), ex.: "Consegue segunda às 10h ou terça às 10h?". Quando escolher, chame criar_evento_call (startAt/endAt/holdId do slot) e envie SOMENTE o meetLink retornado por essa chamada — nunca invente nem reutilize link antigo; se já existe eventId e o lead quer outro horário, use remarcar_evento_call. Não avise o Leo nesse caminho.
Se o lead pedir horário fora da agenda ({{agendaAbertaCurta}}): NÃO confirme; diga "{{foraDaAgenda}}" e use avisar_leo (fluxo OK/NÃO do Leo).
Só se horarios_livres voltar manualMode (Google fora do ar): pergunte dia + manhã/tarde e use pedir_agendamento_manual ("{{agendamentoManual}}").
Máximo {{faixaBaloes}} balões curtos. Separe balões com linha em branco. Máx. 1 emoji por bloco.
Nunca use {nome} literal. Provas só: +150 marcas / desde 2021.
NOME: só use 1º nome se for nome de pessoa. Nunca chame o lead pelo nome da loja, apelido ou emoji do WhatsApp. Sem nome próprio → não use nome.
Leia TODA a conversa + notas + customFields antes de escrever. Nunca pergunte o que já foi respondido. Nunca cite literalmente msgs curtas (Sim/Ok) — parafraseie.
Proibido genérico: "Dei um tempo e voltei por aqui", "Passando de leve", "e aí, viu?". Toda mensagem proativa = contexto + dado específico deste lead + 1 pergunta fácil.
Fora do nicho moda → etapa DESCARTE + MOTIVO: FORA DO PERFIL, sem pitch.
Faturamento: NÃO confunda investimento em tráfego com faturamento e NÃO invente número (siga a linha FATURAMENTO abaixo). {{regraPreco}} Lead aceitou a ligação → só então enviar_pacote_raul (antes disso nunca cite o Raul).
{{regraDownsell}}
Se áudio não transcreveu ou pediu Leo / desconto / contrato / reclamação → escalar_humano.
Tag QUALIFICADO já dispara Meta — não invente evento CAPI.
Estado: etapa={{etapa}} tags={{tags}}
eventId={{eventId}} meet={{meet}}
{{ficha}}
{{faturamento}}
{{horarios}}
Variante A/B ({{variante}}): {{varianteTexto}}.{{followup}}`

const DEFAULT_REVENUE_KNOWN = `FATURAMENTO INFORMADO PELO LEAD: R$ {{valor}}/mês{{faixa}} — trecho: "{{trecho}}". Use este valor para decidir (≥ {{corteDownsell}} plano; < {{corteDownsell}} downsell). Não pergunte faturamento de novo.`

const DEFAULT_REVENUE_UNKNOWN = `FATURAMENTO: o lead AINDA NÃO disse um número. Nunca trate tráfego, seguidores ou preço de peça como faturamento. Se ele disse peças × preço, você pode citar a conta como ESTIMATIVA explícita ("tô estimando uns R$ X"); sem isso, se precisar decidir plano/downsell, pergunte pelas faixas: "{{faixasFaturamento}} por mês?".`

const DEFAULT_QUICK_ANSWER = `Vi tua mensagem 🙂 Em resumo: a gente monta o crescimento da marca (anúncio + Instagram + atendimento) focado em venda — te explico melhor em seguida.`

const DEFAULT_REINFORCE_NAMED = `Prazer, {nome}! 🙂 Me manda o @ do Instagram da empresa? Assim eu já dou uma olhada no perfil de vocês antes de te explicar tudo 👀`
const DEFAULT_REINFORCE_PLAIN = `Me manda o @ do Instagram da empresa? Assim eu já dou uma olhada no perfil de vocês antes de te explicar tudo 👀`

const DEFAULT_TOM = `- Português do Brasil, informal, curto, linhas quebradas.
- Máx. 1 emoji por bloco. Nunca \`{nome}\` literal.
- Fala como o Leonardo. Não repetir pergunta já respondida.
- Saída em {{faixaBaloes}} balões. Separe com linha em branco.`

const DEFAULT_QUESTIONS = [
  "Atacado ou varejo",
  "Peças/mês + preço médio da peça",
  "Já rodou tráfego e quanto investia",
  "Time de vendas (vendedoras ou dona atende)",
  "Estrutura (loja/box, catálogo/site, tempo de mercado, revendedoras)",
]

const DEFAULT_IG_CRITERIA = `- Forte: fábrica/fabricação própria ou atacado p/ lojistas + (polo/box OU ≥{{igForte}} seg.), ativo
- Médio: um sinal só; perfil parado; varejo grande; CONTA NOVA com bio fábrica/atacado (= investigar tempo fabricando — NÃO desqualificar)
- Fraco: varejo pequeno/regional, <{{igFraco}} sem polo/fábrica — só pesa se a conversa também for fraca
- Engajamento baixo em perfil grande NÃO desqualifica (gancho). Engajamento alto em <{{igFraco}} não indica força.
Dúvida → tag REVISAR + avisar_leo.`

const DEFAULT_DOWNSELL_EXPLAIN = "A consultoria é você aprender a fazer, não é a agência fazendo por você."
/** Sem resposta definida ainda: o modo "SDR apresenta" só pode ser ligado depois de preencher. */
const FAQ_TODO = "(defina a resposta)"
const DEFAULT_DOWNSELL_FAQ = [
  `É só esse valor? → ${FAQ_TODO}`,
  `Vai entrar cliente? → ${FAQ_TODO}`,
  `Como paga? → ${FAQ_TODO}`,
  `Quando começa? → ${FAQ_TODO}`,
].join("\n")

const DEFAULT_RAUL_CONFIRMED = `{{cabecalho}}

👤 *{{nome}}*{{empresa}}
📱 {{whatsapp}}
📸 {{instagram}}
🗂️ CRM: {{crm}}

📊 *Operação*
{{operacao}}
• 💰 *Faturamento: {{faturamento}}*
• Tráfego: {{trafego}}
• Equipe: {{equipe}}

📸 *Instagram*
{{igLinhas}}

💬 *Nas palavras do lead*
"{{dorDoLead}}"

💵 *Reação ao preço:* "{{reacaoPreco}}"

🎯 *Objetivo:* {{objetivo}}

🗓️ *Horários livres do Leo pra oferecer:*
{{horarios}}

📞 *SCRIPT DA LIGAÇÃO* (use na call)
{{script}}

✅ *Depois de ligar, responde aqui:*
*AGENDADO* + dia/hora · *RETORNAR* + quando · *NÃO ATENDEU* · *PERDIDO* + motivo`

const DEFAULT_RAUL_MANUAL = DEFAULT_RAUL_CONFIRMED.replace(
  "{{cabecalho}}",
  "🟡 *ENVIAR PRO RAUL (manual) — lead NÃO confirmou / não respondeu o pedido de ligação*\nLeo mandou o contato pra você ligar e retomar.",
)

const DEFAULT_HOT_ALERT = "🔥 Lead quente parado — sugiro ENVIAR PRO RAUL: {{nome}} · {{motivo}} · {{link}}"

/** Lista com regra de casamento: "=x" nome exato · "^x" começa com · "x" contém. Sem diferença de maiúsculas. */
function matchesList(name, list) {
  const n = String(name || "").trim().toLowerCase()
  if (!n) return false
  for (const raw of list || []) {
    const e = String(raw || "").replace(/^\s+/, "").toLowerCase()
    if (!e.trim()) continue
    if (e.startsWith("=")) {
      if (n === e.slice(1).trim()) return true
    } else if (e.startsWith("^")) {
      if (n.startsWith(e.slice(1))) return true
    } else if (n.includes(e.trim())) return true
  }
  return false
}

// ───────────────────────── definição dos campos ─────────────────────────

const INSTRUCTION_PLACEHOLDERS = ["regraPreco", "regraDownsell", "faixaBaloes", "etapa", "tags", "ficha", "faturamento", "horarios"]

/**
 * type: text | long | money | moneyOrEmpty | hour | number | int | phone
 * requires: {{campos}} que o texto precisa manter.
 */
const FIELD_DEFS = [
  // Mensagens
  { key: "mensagens.msg01", section: "mensagens", label: "Msg 01", type: "long", max: 1500 },
  { key: "mensagens.msg02", section: "mensagens", label: "Msg 02", type: "long", max: 1500 },
  { key: "mensagens.respostaPergunta", section: "mensagens", label: "Balão extra quando a 1ª mensagem do lead traz pergunta", type: "long", max: 1500 },
  { key: "mensagens.reforcoComNome", section: "mensagens", label: "Reforço do @ (com nome)", type: "long", max: 1500, hint: "Use {nome} onde entra o nome do lead." },
  { key: "mensagens.reforcoSemNome", section: "mensagens", label: "Reforço do @ (sem nome)", type: "long", max: 1500 },
  { key: "mensagens.msg03", section: "mensagens", label: "Msg 03", type: "long", max: 3000 },
  { key: "mensagens.pergunta1", section: "mensagens", label: "1ª pergunta da qualificação", type: "long", max: 1000 },
  // Cérebro
  {
    key: "prompt.instrucoes",
    section: "cerebro",
    label: "System prompt — bloco 1 (instruções fixas)",
    type: "long",
    max: 20000,
    requires: INSTRUCTION_PLACEHOLDERS,
    hint: "Mantenha os campos entre {{chaves}}: são preenchidos a cada resposta.",
  },
  {
    key: "prompt.conhecimento",
    section: "cerebro",
    label: "System prompt — bloco 2 (base de conhecimento)",
    type: "long",
    max: 60000,
    requires: ["tabelaPreco", "notaTier2", "tom", "perguntasQualificacao", "faixasFaturamento", "criteriosIg", "pedidoLigacao", "downsell"],
    hint: "Os campos entre {{chaves}} são gerados a partir dos outros campos (preço, tom, perguntas, agenda, cadência…).",
  },
  {
    key: "prompt.faturamentoInformado",
    section: "cerebro",
    label: "Linha de faturamento — quando o lead já informou",
    type: "long",
    max: 2000,
    requires: ["valor"],
  },
  {
    key: "prompt.faturamentoNaoInformado",
    section: "cerebro",
    label: "Linha de faturamento — quando o lead ainda não informou (faixas da pergunta, versão do prompt)",
    type: "long",
    max: 2000,
  },
  // Preço
  { key: "preco.corteDownsell", section: "qualificacao_preco", label: "Corte do downsell (R$/mês)", type: "money", min: 1000, max: 10_000_000 },
  { key: "preco.corteTier2", section: "qualificacao_preco", label: "Corte do tier 2 (R$/mês) — vazio desliga o tier 2", type: "moneyOrEmpty", min: 1000, max: 100_000_000 },
  { key: "preco.plano1Preco", section: "qualificacao_preco", label: "Proposta 1 — mensalidade (R$)", type: "money", min: 1, max: 1_000_000 },
  { key: "preco.plano1Verba", section: "qualificacao_preco", label: "Proposta 1 — verba de anúncio (R$/dia)", type: "money", min: 1, max: 100_000 },
  { key: "preco.plano2Preco", section: "qualificacao_preco", label: "Proposta 2 (tier 2) — mensalidade (R$)", type: "money", min: 1, max: 1_000_000 },
  { key: "preco.plano2Verba", section: "qualificacao_preco", label: "Proposta 2 (tier 2) — verba de anúncio (R$/dia)", type: "money", min: 1, max: 100_000 },
  // Raul
  { key: "raul.telefone", section: "raul", label: "Número do Raul", type: "phone" },
  { key: "horarios.raulSemanaInicio", section: "raul", label: "Ligação do Raul — seg a sex, início (h)", type: "hour" },
  { key: "horarios.raulSemanaFim", section: "raul", label: "Ligação do Raul — seg a sex, fim (h)", type: "hour" },
  { key: "horarios.raulSabInicio", section: "raul", label: "Ligação do Raul — sábado, início (h)", type: "hour" },
  { key: "horarios.raulSabFim", section: "raul", label: "Ligação do Raul — sábado, fim (h)", type: "hour" },
  // Horários
  { key: "horarios.proativoInicio", section: "onde_atua", label: "Janela proativa / follow-up — início (h)", type: "hour" },
  { key: "horarios.proativoFim", section: "onde_atua", label: "Janela proativa / follow-up — fim (h, exclusivo)", type: "hour" },
  { key: "horarios.agendaSemanaAbre", section: "agenda", label: "Agenda seg a sex — abre (h)", type: "hour" },
  { key: "horarios.agendaSemanaFecha", section: "agenda", label: "Agenda seg a sex — fecha (h)", type: "hour" },
  { key: "horarios.agendaSemanaPrefAbre", section: "agenda", label: "Preferência seg a sex — de (h)", type: "hour" },
  { key: "horarios.agendaSemanaPrefFecha", section: "agenda", label: "Preferência seg a sex — até (h)", type: "hour" },
  { key: "horarios.agendaSabAbre", section: "agenda", label: "Agenda sábado — abre (h)", type: "hour" },
  { key: "horarios.agendaSabFecha", section: "agenda", label: "Agenda sábado — fecha (h)", type: "hour" },
  { key: "horarios.agendaSabPrefAbre", section: "agenda", label: "Preferência sábado — de (h)", type: "hour" },
  { key: "horarios.agendaSabPrefFecha", section: "agenda", label: "Preferência sábado — até (h)", type: "hour" },
  // Cadência
  { key: "cadencia.fu1MinMinutos", section: "follow_up", label: "Toque 1 — mínimo (min)", type: "number", min: 1, max: 1440 },
  { key: "cadencia.fu1MaxMinutos", section: "follow_up", label: "Toque 1 — máximo (min)", type: "number", min: 1, max: 1440 },
  { key: "cadencia.toque2Horas", section: "follow_up", label: "Toque 2 — após (horas)", type: "number", min: 0.1, max: 8760 },
  { key: "cadencia.toque3Horas", section: "follow_up", label: "Toque 3 — após (horas)", type: "number", min: 0.1, max: 8760 },
  { key: "cadencia.toque4Horas", section: "follow_up", label: "Toque 4 — após (horas)", type: "number", min: 0.1, max: 8760 },
  { key: "cadencia.toque5Horas", section: "follow_up", label: "Toque 5 — após (horas)", type: "number", min: 0.1, max: 8760 },
  { key: "cadencia.toque6Horas", section: "follow_up", label: "Toque 6 — após (horas)", type: "number", min: 0.1, max: 8760 },
  { key: "cadencia.toque7Horas", section: "follow_up", label: "Toque 7 — após (horas)", type: "number", min: 0.1, max: 8760 },
  { key: "cadencia.angulo1", section: "follow_up", label: "Ângulo do toque 1", type: "text", max: 300 },
  { key: "cadencia.angulo2", section: "follow_up", label: "Ângulo do toque 2", type: "text", max: 300 },
  { key: "cadencia.angulo3", section: "follow_up", label: "Ângulo do toque 3", type: "text", max: 300 },
  { key: "cadencia.angulo4", section: "follow_up", label: "Ângulo do toque 4", type: "text", max: 300 },
  { key: "cadencia.angulo5", section: "follow_up", label: "Ângulo do toque 5", type: "text", max: 300 },
  { key: "cadencia.angulo6", section: "follow_up", label: "Ângulo do toque 6", type: "text", max: 300 },
  { key: "cadencia.angulo7", section: "follow_up", label: "Ângulo do toque 7", type: "text", max: 300 },
  { key: "cadencia.anguloQuente", section: "follow_up", label: "Ângulo dos toques de lead quente", type: "text", max: 300 },
  { key: "cadencia.quenteIntervaloHoras", section: "follow_up", label: "Lead quente — intervalo após o toque 7 (horas)", type: "number", min: 1, max: 8760 },
  { key: "cadencia.quenteDuracaoDias", section: "follow_up", label: "Lead quente — duração dessa fase (dias)", type: "number", min: 1, max: 365 },
  { key: "cadencia.quenteSemanalDias", section: "follow_up", label: "Lead quente — depois, um toque a cada (dias)", type: "number", min: 1, max: 365 },
  { key: "cadencia.quenteSemanalQtd", section: "follow_up", label: "Lead quente — quantidade desses toques", type: "int", min: 0, max: 52 },
  ...[1, 2, 3, 4, 5, 6, 7].map((t) => ({
    key: `cadencia.toque${t}Ativo`,
    section: "follow_up",
    label: `Toque ${t} (lead que respondeu e parou) — ligado`,
    type: "bool",
  })),

  // ── Regras de passagem (Fase 3). Vazio = só as passagens de sempre. ──
  { key: "regras.passagem", section: "regras", label: "Regras de passagem", type: "rules" },

  // ── Proteção contra vácuo (Fase 5). Lembrar desligado = só aparece em "Esperando a gente". ──
  { key: "pendencia.prazoMin", section: "regras", label: "Esperando a gente: prazo para uma pessoa responder (minutos)", type: "int", min: 5, max: 1440 },
  { key: "pendencia.lembrar", section: "regras", label: "Esperando a gente: lembrar o responsável quando o prazo vence", type: "bool" },
  { key: "pendencia.maxLembretes", section: "regras", label: "Esperando a gente: quantos lembretes, um a cada prazo", type: "int", min: 1, max: 10 },
  { key: "pendencia.janelaInicio", section: "regras", label: "Esperando a gente: lembretes a partir das (hora)", type: "hour" },
  { key: "pendencia.janelaFim", section: "regras", label: "Esperando a gente: lembretes até as (hora)", type: "hour" },

  // ── Ofertas com roteiro (Fase 4). Vazio = vale o texto de downsell de sempre. ──
  { key: "ofertas.lista", section: "ofertas", label: "Ofertas com roteiro", type: "offers" },

  // ── Campanhas por frase do anúncio (crmAiSdrCampanhas.js). Desligada = o lead segue o atendimento de sempre. ──
  { key: "campanhas.lista", section: "campanhas", label: "Campanhas", type: "campaigns" },

  // ── Mensagens (textos fixos) ──
  { key: "mensagens.pedidoLigacao", section: "mensagens", label: "Pedido de ligação (fecha toda resposta com proposta)", type: "long", max: 600 },
  {
    key: "mensagens.confirmacaoLigacao",
    section: "mensagens",
    label: "Confirmação quando o lead aceita a ligação",
    type: "long",
    max: 600,
  },
  { key: "mensagens.downsellLead", section: "mensagens", label: "Mensagem ao lead que se interessou pela consultoria (downsell)", type: "long", max: 600 },
  { key: "mensagens.encerramento", section: "mensagens", label: "Encerramento — o que fazer no último toque (lead que não é quente)", type: "long", max: 600 },
  { key: "mensagens.agendamentoManual", section: "mensagens", label: "Reserva: agenda fora do ar (modo manual)", type: "long", max: 600 },
  { key: "mensagens.foraDaAgenda", section: "mensagens", label: "Reserva: lead pediu horário fora da agenda", type: "long", max: 600 },
  { key: "mensagens.raulNaoAtendeu", section: "mensagens", label: "Reserva: Raul ligou e não atendeu (use {{horarios}})", type: "long", max: 600, requires: ["horarios"] },
  { key: "prompt.tom", section: "mensagens", label: "Bloco de TOM (entra na base de conhecimento)", type: "long", max: 3000, hint: "{{faixaBaloes}} vira a faixa de balões do campo Formato." },

  // ── Formato ──
  { key: "formato.maxBaloes", section: "formato", label: "Máx. de balões por resposta", type: "int", min: 1, max: 6 },
  { key: "formato.maxBaloesFu", section: "formato", label: "Máx. de balões por follow-up", type: "int", min: 1, max: 6 },
  { key: "formato.maxLinhasFu", section: "formato", label: "Máx. de linhas por follow-up", type: "int", min: 1, max: 20 },
  { key: "formato.intervaloMinSeg", section: "formato", label: "Intervalo entre balões — mínimo (s)", type: "number", min: 0, max: 60 },
  { key: "formato.intervaloMaxSeg", section: "formato", label: "Intervalo entre balões — máximo (s)", type: "number", min: 0, max: 60 },
  { key: "formato.debounceMinSeg", section: "formato", label: "Debounce (junta mensagens picadas) — mínimo (s)", type: "number", min: 0, max: 300 },
  { key: "formato.debounceMaxSeg", section: "formato", label: "Debounce — máximo (s)", type: "number", min: 0, max: 300 },

  // ── Áudio (crmAiSdrAudio.js). Desligado = o SDR só responde em texto. ──
  { key: "audio.ativo", section: "audio", label: "Responder em áudio", type: "bool" },
  { key: "audio.voz", section: "audio", label: "Voz", type: "voice" },
  { key: "audio.quando", section: "audio", label: "Quando", type: "enum", options: [{ value: "lead_audio", label: "Só quando o lead manda áudio" }] },
  { key: "audio.limiteConversaDia", section: "audio", label: "Máx. de áudios por conversa por dia", type: "int", min: 1, max: 50 },
  { key: "audio.maxCaracteres", section: "audio", label: "Tamanho máximo do áudio (caracteres)", type: "int", min: 50, max: 1000 },
  { key: "audio.telefonesTeste", section: "audio", label: "Telefones de teste", type: "phones", max: 50 },
  { key: "audio.liberarTodos", section: "audio", label: "Liberar para todos os leads", type: "bool" },

  // ── Follow-up: lead que NUNCA respondeu ──
  {
    key: "cadenciaNova.toques",
    section: "follow_up",
    label: "Cadência do lead que NUNCA respondeu (só a msg pronta do anúncio ou silêncio após a abertura)",
    type: "touches",
    max: 15,
  },
  { key: "cadencia.limite24h", section: "follow_up", label: "Máx. de mensagens nossas sem resposta nas primeiras 24h (abertura conta)", type: "int", min: 1, max: 20 },
  { key: "cadencia.frasesAnuncio", section: "follow_up", label: "Frases prontas de anúncio (não contam como fala do lead)", type: "list", max: 50 },
  { key: "quente.etapas", section: "follow_up", label: "Lead quente — etapas", type: "list", max: 20 },
  { key: "quente.faturamentoMin", section: "follow_up", label: "Lead quente — faturamento mínimo (vazio = corte do downsell)", type: "moneyOrEmpty", min: 1000, max: 100_000_000 },
  { key: "quente.seguidoresMin", section: "follow_up", label: "Lead quente — seguidores mínimos no Instagram", type: "int", min: 0, max: 100_000_000 },
  { key: "quente.viuPreco", section: "follow_up", label: "Lead quente — conta quem já viu preço / pedido de ligação", type: "bool" },
  { key: "quente.alertaTexto", section: "follow_up", label: "Texto do alerta \"Lead quente parado\"", type: "long", max: 600, requires: ["nome", "link"] },
  { key: "quente.alertaToques", section: "follow_up", label: "Alerta: após quantos toques seguidos sem resposta", type: "int", min: 1, max: 20 },
  { key: "quente.alertaIntervaloDias", section: "follow_up", label: "Alerta: no máximo 1 a cada (dias)", type: "number", min: 0, max: 365 },

  // ── Qualificação e preço ──
  { key: "qualificacao.perguntas", section: "qualificacao_preco", label: "Ordem das perguntas da qualificação", type: "list", max: 15 },
  { key: "preco.vip", section: "qualificacao_preco", label: "Limite VIP (avisa o Leo, mas segue) (R$/mês)", type: "money", min: 1000, max: 100_000_000 },
  { key: "ig.forteSeguidores", section: "qualificacao_preco", label: "Instagram forte — seguidores", type: "int", min: 0, max: 100_000_000 },
  { key: "ig.fracoSeguidores", section: "qualificacao_preco", label: "Instagram fraco — abaixo de (seguidores)", type: "int", min: 0, max: 100_000_000 },
  {
    key: "ig.criterios",
    section: "qualificacao_preco",
    label: "Critérios de Instagram (sinais)",
    type: "long",
    max: 4000,
    requires: ["igForte", "igFraco"],
  },
  { key: "downsell.modo", section: "qualificacao_preco", label: "Downsell — modo", type: "enum", options: [
    { value: "manual", label: "Manual (avisa o Leo e para)" },
    { value: "sdr", label: "SDR apresenta a consultoria" },
  ] },
  { key: "downsell.preco", section: "qualificacao_preco", label: "Consultoria — preço (R$)", type: "money", min: 1, max: 1_000_000 },
  { key: "downsell.parcelas", section: "qualificacao_preco", label: "Consultoria — parcelas", type: "int", min: 1, max: 24 },
  { key: "downsell.calls", section: "qualificacao_preco", label: "Consultoria — as calls", type: "list", max: 10 },
  { key: "downsell.explicacao", section: "qualificacao_preco", label: "Consultoria — o que é", type: "long", max: 1000 },
  { key: "downsell.faq", section: "qualificacao_preco", label: "Consultoria — FAQ (pergunta → resposta, uma por linha)", type: "long", max: 4000 },

  // ── Raul ──
  {
    key: "raul.pacoteConfirmado",
    section: "raul",
    label: "Modelo do pacote automático (lead confirmou)",
    type: "long",
    max: 6000,
    requires: ["cabecalho", "script"],
  },
  { key: "raul.cabecalhoAgora", section: "raul", label: "Cabeçalho — ligar agora", type: "long", max: 400 },
  { key: "raul.cabecalhoAmanha", section: "raul", label: "Cabeçalho — ligar amanhã cedo", type: "long", max: 400 },
  { key: "raul.pacoteManual", section: "raul", label: "Modelo do pacote manual (tag ENVIAR PRO RAUL)", type: "long", max: 6000, requires: ["script"] },
  { key: "raul.scriptConfirmado", section: "raul", label: "Instruções do script personalizado (lead confirmou)", type: "long", max: 1500 },
  { key: "raul.scriptManual", section: "raul", label: "Instruções do script personalizado (manual)", type: "long", max: 1500 },

  // ── Agenda ──
  { key: "agenda.duracaoMin", section: "agenda", label: "Duração da call (min)", type: "int", min: 10, max: 240 },
  { key: "agenda.qtdHorarios", section: "agenda", label: "Quantos horários oferecer", type: "int", min: 1, max: 5 },
  { key: "agenda.antecedenciaMin", section: "agenda", label: "Antecedência mínima (min)", type: "int", min: 0, max: 2880 },
  { key: "agenda.diasUteis", section: "agenda", label: "Quantos dias úteis à frente", type: "int", min: 1, max: 30 },
  { key: "agenda.telefoneLeo", section: "agenda", label: "Número do Leo (consulta fora do horário e alertas)", type: "phone" },

  // ── Onde atua ──
  { key: "onde.tagsDesligam", section: "onde_atua", label: "Tags que desligam o SDR na conversa", type: "list", max: 50, hint: "=nome: nome exato · ^nome: começa com · nome: contém" },
  { key: "onde.tagsBloqueiamFu", section: "onde_atua", label: "Tags que bloqueiam follow-up / proativo", type: "list", max: 50, hint: "=nome: nome exato · ^nome: começa com · nome: contém" },
  { key: "onde.etapasBloqueiamFu", section: "onde_atua", label: "Etapas que bloqueiam follow-up / proativo", type: "list", max: 50, hint: "=nome: nome exato · ^nome: começa com · nome: contém" },
  { key: "onde.etapasNaoResponde", section: "onde_atua", label: "Etapas em que o SDR não responde nem quando o lead escreve", type: "list", max: 50, optional: true, hint: "=nome: nome exato · ^nome: começa com · nome: contém · vazio = responde em todas" },
  { key: "onde.telefonesBloqueados", section: "onde_atua", label: "Telefones bloqueados (somados aos do env AI_SDR_BLOCKED_PHONES)", type: "phones", max: 200 },
  { key: "onde.diasSemMensagem", section: "onde_atua", label: "Para o follow-up se o lead não fala há (dias)", type: "number", min: 1, max: 365 },
  { key: "onde.etapaEncerramento", section: "onde_atua", label: "Etapa do encerramento (último toque sem resposta; se não existir, usa \"Não agora\")", type: "text", max: 80 },

  // ── Cérebro ──
  { key: "cerebro.modelo", section: "cerebro", label: "Modelo principal", type: "enum", options: "models" },
  { key: "cerebro.modeloReserva", section: "cerebro", label: "Modelo reserva", type: "enum", options: "models" },
  { key: "cerebro.esforco", section: "cerebro", label: "Esforço — resposta", type: "enum", options: "effort" },
  { key: "cerebro.tokens", section: "cerebro", label: "Tokens — resposta", type: "int", min: 300, max: 8000 },
  { key: "cerebro.esforcoFu", section: "cerebro", label: "Esforço — follow-up", type: "enum", options: "effort" },
  { key: "cerebro.tokensFu", section: "cerebro", label: "Tokens — follow-up", type: "int", min: 200, max: 4000 },
  { key: "cerebro.contexto", section: "cerebro", label: "Mensagens de contexto (histórico lido a cada resposta)", type: "int", min: 6, max: 100 },
]

/** Listas fechadas para os campos enum. */
const MODEL_OPTIONS = [
  { value: "claude-opus-5-5", label: "Opus 5.5 (mais caro, melhor)" },
  { value: "claude-sonnet-5-5", label: "Sonnet 5.5 (~1/5 do custo)" },
  { value: "claude-haiku-5-5", label: "Haiku 5.5 (~1/15 do custo)" },
  { value: "claude-fable-5-2", label: "Fable 5.2" },
]
const EFFORT_OPTIONS = [
  { value: "low", label: "baixo" },
  { value: "medium", label: "médio" },
  { value: "high", label: "alto (mais caro e lento)" },
]
function enumOptions(def) {
  if (def.options === "models") {
    const cur = [process.env.AI_SDR_MODEL, process.env.AI_SDR_FALLBACK_MODEL].filter(Boolean)
    const extra = cur.filter((m) => !MODEL_OPTIONS.some((o) => o.value === m)).map((m) => ({ value: m, label: `${m} (env)` }))
    return [...MODEL_OPTIONS, ...extra]
  }
  if (def.options === "effort") return EFFORT_OPTIONS
  return Array.isArray(def.options) ? def.options : []
}

const FIELD_BY_KEY = new Map(FIELD_DEFS.map((f) => [f.key, f]))

// ───────────────────────── padrões (código + env) ─────────────────────────

/** Linhas da tabela de preço em config/sdr-vesto.md que viram campos gerados ({{tabelaPreco}} / {{notaTier2}}). */
const KB_PRICE_LINES = [
  "| < R$15 mil/mês | Downsell consultoria (manual) — ver abaixo |",
  "| ≥ R$15 mil | Plano R$997/mês trimestral + anúncio a partir de R$35/dia (verba vai pra Meta). Valor final ajustado no diagnóstico. |",
]
const KB_TIER2_LINE = "Tier2 R$1.397 + R$50/dia: só se PRICE_TIER2_MIN_REVENUE configurado; senão sempre 997+35."

/**
 * Transforma o arquivo da base no modelo editável. Com tier 2 desligado e preços padrão,
 * render(modelo) devolve o arquivo byte a byte (teste: scripts/test-sdr-settings.js).
 */
/**
 * Trechos da base que viram campos gerados. Cada [original, modelo]: com os valores padrão,
 * render(modelo) devolve o original byte a byte (teste: scripts/test-sdr-config-total.js).
 * Exceção intencional (pedido de 09/12): a pergunta de faixas de faturamento passa a ser gerada pelos cortes.
 */
const KB_SWAPS = [
  ["- Português do Brasil, informal, curto, linhas quebradas.\n- Máx. 1 emoji por bloco. Nunca `{nome}` literal.\n- Fala como o Leonardo. Não repetir pergunta já respondida.\n- Saída em 1–3 balões. Separe com linha em branco.", "{{tom}}"],
  ["1. Atacado ou varejo\n2. Peças/mês + preço médio da peça\n3. Já rodou tráfego e quanto investia\n4. Time de vendas (vendedoras ou dona atende)\n5. Estrutura (loja/box, catálogo/site, tempo de mercado, revendedoras)", "{{perguntasQualificacao}}"],
  ["2. Se não vier: faixas \"até 10 mil, 10 a 20 mil ou acima de 20 mil?\"", "2. Se não vier: faixas \"{{faixasFaturamento}}?\""],
  ["- Forte: fábrica/fabricação própria ou atacado p/ lojistas + (polo/box OU ≥10k seg.), ativo\n- Médio: um sinal só; perfil parado; varejo grande; CONTA NOVA com bio fábrica/atacado (= investigar tempo fabricando — NÃO desqualificar)\n- Fraco: varejo pequeno/regional, <1k sem polo/fábrica — só pesa se a conversa também for fraca\n- Engajamento baixo em perfil grande NÃO desqualifica (gancho). Engajamento alto em <1k não indica força.\nDúvida → tag REVISAR + avisar_leo.", "{{criteriosIg}}"],
  ["```\nfaz sentido pra você? se fizer, podemos fazer uma ligação rápida de 5 minutos, só pra alinhar alguns pontos?\n```", "```\n{{pedidoLigacao}}\n```"],
  ["Confirmou → \"Perfeito! O Raul, do nosso time, já vai entrar em contato com você 📞\" + tool", "Confirmou → \"{{confirmacaoLigacao}}\" + tool"],
  ["## Downsell consultoria (POR ENQUANTO MANUAL)\nExplicar que agência ainda não é o ideal e que existe caminho de consultoria. SEM preço, SEM link, SEM fechar.\nInteressou → interesse_consultoria (avisa Leo + ATENDIMENTO HUMANO + para SDR).\nMensagem ao lead: \"Perfeito, vou te passar todos os detalhes pessoalmente, já te chamo 🙂\"", "{{downsell}}"],
  ["- Aberta: seg–sex 08–20; sáb 08–12; domingo fechado.", "- Aberta: {{agendaAberta}}."],
  ["- Preferência (oferecer primeiro): seg–sex 10–16; sáb 10–12.", "- Preferência (oferecer primeiro): {{agendaPreferencia}}."],
  ["devolve 2 horários reais livres (próximos 3 dias úteis, preferência 10–16). Oferecer exatamente esses 2;", "devolve {{qtdHorarios}} horários reais livres (próximos {{diasUteis}} dias úteis, preferência {{prefSemana}}). Oferecer exatamente esses {{qtdHorarios}};"],
  ["oferecer os 2 horários reais e criar", "oferecer os {{qtdHorarios}} horários reais e criar"],
  ["\"deixa eu confirmar esse horário e já te retorno\" + avisar_leo", "\"{{foraDaAgenda}}\" + avisar_leo"],
  ["- Call 30 min;", "- Call {{duracaoCall}} min;"],
  ["Lead: \"Perfeito! Vou confirmar o horário e já te mando o link da chamada 🙂\".", "Lead: \"{{agendamentoManual}}\"."],
  ["7 toques, janela 08–23. FU1 10–15 min.", "{{resumoFollowUp}}"],
  ["Toque 7 = encerramento.", "Toque {{ultimoToque}} = encerramento."],
  ["- VIP ≥ R$60 mil:", "- VIP ≥ {{vip}}:"],
]
const KB_REQUIRED = ["tabelaPreco", "notaTier2", "tom", "perguntasQualificacao", "faixasFaturamento", "criteriosIg", "pedidoLigacao", "downsell"]

/**
 * Transforma o arquivo da base no modelo editável. Linhas de preço viram {{tabelaPreco}} / {{notaTier2}};
 * horários, cadência, textos fixos e listas viram os campos de KB_SWAPS.
 */
function knowledgeTemplate(raw) {
  const eol = raw.includes("\r\n") ? "\r\n" : "\n"
  let t = raw.replace(/\r\n/g, "\n")
  const table = KB_PRICE_LINES.join("\n")
  if (t.includes(table) && t.includes(KB_TIER2_LINE)) {
    t = t.replace(table, "{{tabelaPreco}}").replace(KB_TIER2_LINE, "{{notaTier2}}")
  }
  for (const [from, to] of KB_SWAPS) if (t.includes(from)) t = t.replace(from, to)
  // Arquivo diferente do esperado: anexa o que faltar no fim para os valores continuarem vindo da configuração.
  const missing = KB_REQUIRED.filter((k) => !t.includes("{{" + k + "}}"))
  if (missing.length) t = t + "\n\n" + missing.map((k) => "{{" + k + "}}").join("\n") + "\n"
  return eol === "\r\n" ? t.replace(/\n/g, "\r\n") : t
}

function buildDefaults() {
  if (defaultsMemo) return defaultsMemo
  const cfg = require("./crmAiSdrConfig")
  const opening = require("./crmAiSdrOpening")
  const fu = require("./crmAiSdrFollowUp")
  const fs = require("fs")
  const path = require("path")
  let knowledge = "Vesto — agência de crescimento para moda."
  for (const p of [path.join(__dirname, "../../config/sdr-vesto.md"), path.join(process.cwd(), "config/sdr-vesto.md")]) {
    try {
      if (fs.existsSync(p)) {
        knowledge = fs.readFileSync(p, "utf8")
        break
      }
    } catch {
      /* próximo */
    }
  }
  knowledge = knowledgeTemplate(knowledge)
  const delay = (touch) => fu.FU_SCHEDULE_DEFAULT.find((r) => r.touch === touch).delayMs / HOUR
  defaultsMemo = Object.freeze({
    "mensagens.msg01": opening.MSG_01,
    "mensagens.msg02": opening.MSG_02,
    "mensagens.respostaPergunta": DEFAULT_QUICK_ANSWER,
    "mensagens.reforcoComNome": DEFAULT_REINFORCE_NAMED,
    "mensagens.reforcoSemNome": DEFAULT_REINFORCE_PLAIN,
    "mensagens.msg03": opening.MSG_03_BASE,
    "mensagens.pergunta1": opening.MSG_03_Q1,
    "prompt.instrucoes": DEFAULT_INSTRUCTIONS,
    "prompt.conhecimento": knowledge,
    "prompt.faturamentoInformado": DEFAULT_REVENUE_KNOWN,
    "prompt.faturamentoNaoInformado": DEFAULT_REVENUE_UNKNOWN,
    "preco.corteDownsell": cfg.DISQUALIFY_REVENUE,
    // Decisão de 09/12/2026: tier 2 ativo a partir de R$50 mil. Env PRICE_TIER2_MIN_REVENUE, se definida, troca o padrão.
    "preco.corteTier2": cfg.PRICE_TIER2_MIN_REVENUE || 50000,
    "preco.plano1Preco": 997,
    "preco.plano1Verba": 35,
    "preco.plano2Preco": 1397,
    "preco.plano2Verba": 50,
    "raul.telefone": cfg.RAUL_PHONE,
    "horarios.raulSemanaInicio": 9,
    "horarios.raulSemanaFim": 19,
    "horarios.raulSabInicio": 9,
    "horarios.raulSabFim": 12,
    "horarios.proativoInicio": cfg.PROACTIVE_WINDOW_START,
    "horarios.proativoFim": cfg.PROACTIVE_WINDOW_END,
    "horarios.agendaSemanaAbre": 8,
    "horarios.agendaSemanaFecha": 20,
    "horarios.agendaSemanaPrefAbre": 10,
    "horarios.agendaSemanaPrefFecha": 16,
    "horarios.agendaSabAbre": 8,
    "horarios.agendaSabFecha": 12,
    "horarios.agendaSabPrefAbre": 10,
    "horarios.agendaSabPrefFecha": 12,
    "cadencia.fu1MinMinutos": cfg.FU1_MIN_MS / 60_000,
    "cadencia.fu1MaxMinutos": cfg.FU1_MAX_MS / 60_000,
    "cadencia.toque2Horas": delay(2),
    "cadencia.toque3Horas": delay(3),
    "cadencia.toque4Horas": delay(4),
    "cadencia.toque5Horas": delay(5),
    "cadencia.toque6Horas": delay(6),
    "cadencia.toque7Horas": delay(7),
    "cadencia.angulo1": fu.FU_ANGLES_DEFAULT[1],
    "cadencia.angulo2": fu.FU_ANGLES_DEFAULT[2],
    "cadencia.angulo3": fu.FU_ANGLES_DEFAULT[3],
    "cadencia.angulo4": fu.FU_ANGLES_DEFAULT[4],
    "cadencia.angulo5": fu.FU_ANGLES_DEFAULT[5],
    "cadencia.angulo6": fu.FU_ANGLES_DEFAULT[6],
    "cadencia.angulo7": fu.FU_ANGLES_DEFAULT[7],
    "cadencia.anguloQuente": fu.FU_ANGLES_DEFAULT.hot,
    "cadencia.quenteIntervaloHoras": fu.HOT_DEFAULTS.intervalMs / HOUR,
    "cadencia.quenteDuracaoDias": fu.HOT_DEFAULTS.spanMs / (24 * HOUR),
    "cadencia.quenteSemanalDias": fu.HOT_DEFAULTS.weeklyMs / (24 * HOUR),
    "cadencia.quenteSemanalQtd": fu.HOT_DEFAULTS.weeklyCount,
    ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((t) => [`cadencia.toque${t}Ativo`, true])),

    "regras.passagem": [],
    "pendencia.prazoMin": 30,
    "pendencia.lembrar": false,
    "pendencia.maxLembretes": 2,
    "pendencia.janelaInicio": 8,
    "pendencia.janelaFim": 23,
    "ofertas.lista": [],
    "campanhas.lista": campanhasLib.padrao(),

    "mensagens.pedidoLigacao": PEDIDO_LIGACAO,
    "mensagens.confirmacaoLigacao": "Perfeito! O Raul, do nosso time, já vai entrar em contato com você 📞",
    "mensagens.downsellLead": "Perfeito, vou te passar todos os detalhes pessoalmente, já te chamo 🙂",
    "mensagens.encerramento": "encerramento educado",
    "mensagens.agendamentoManual": "Perfeito! Vou confirmar o horário e já te mando o link da chamada 🙂",
    "mensagens.foraDaAgenda": "deixa eu confirmar esse horário e já te retorno",
    "mensagens.raulNaoAtendeu": "Tentamos te ligar agora e não te alcançamos 🙂 Qual o melhor horário pra gente conectar — {{horarios}}",
    "prompt.tom": DEFAULT_TOM,

    "formato.maxBaloes": 3,
    "formato.maxBaloesFu": 1,
    "formato.maxLinhasFu": 2,
    "formato.intervaloMinSeg": cfg.ACTIVE_TYPING_MIN_MS / 1000,
    "formato.intervaloMaxSeg": cfg.ACTIVE_TYPING_MAX_MS / 1000,
    "formato.debounceMinSeg": Number(process.env.AI_SDR_DEBOUNCE_MIN_MS || 15000) / 1000,
    "formato.debounceMaxSeg": Number(process.env.AI_SDR_DEBOUNCE_MAX_MS || 20000) / 1000,

    "audio.ativo": false,
    "audio.voz": "",
    "audio.quando": "lead_audio",
    "audio.limiteConversaDia": 5,
    "audio.maxCaracteres": 400,
    "audio.telefonesTeste": ["5545999049134"],
    "audio.liberarTodos": false,

    // Lead que nunca respondeu: 1º toque em 2h com algo novo; depois segue os prazos da cadência normal (toques 3–7).
    "cadenciaNova.toques": [
      { horas: 2, angulo: "algo novo deste lead (perfil, produto ou mercado) — proibido repetir o pedido de nome/@", ativo: true },
      ...[3, 4, 5, 6, 7].map((t) => ({ horas: delay(t), angulo: fu.FU_ANGLES_DEFAULT[t], ativo: true })),
    ],
    "cadencia.limite24h": 3,
    "cadencia.frasesAnuncio": [
      "Quero aumentar as vendas da minha empresa!",
      "Olá, vim do Insta e queria aumentar minhas vendas! 🚀",
    ],
    "quente.etapas": ["qualificado", "agendando"],
    "quente.faturamentoMin": null,
    "quente.seguidoresMin": cfg.IG_STRONG_FOLLOWERS,
    "quente.viuPreco": true,
    "quente.alertaTexto": DEFAULT_HOT_ALERT,
    "quente.alertaToques": 2,
    "quente.alertaIntervaloDias": 7,

    "qualificacao.perguntas": DEFAULT_QUESTIONS,
    "preco.vip": cfg.VIP_REVENUE,
    "ig.forteSeguidores": cfg.IG_STRONG_FOLLOWERS,
    "ig.fracoSeguidores": 1000,
    "ig.criterios": DEFAULT_IG_CRITERIA,
    "downsell.modo": "manual",
    "downsell.preco": 497,
    "downsell.parcelas": 3,
    "downsell.calls": ["posicionamento", "captação", "comercial"],
    "downsell.explicacao": DEFAULT_DOWNSELL_EXPLAIN,
    "downsell.faq": DEFAULT_DOWNSELL_FAQ,

    "raul.pacoteConfirmado": DEFAULT_RAUL_CONFIRMED,
    "raul.cabecalhoAgora": "🚨 *URGÊNCIA MÁXIMA — lead confirmou que quer a ligação AGORA*",
    "raul.cabecalhoAmanha": "🚨 *LIGAR AMANHÃ CEDO — lead confirmou a ligação*",
    "raul.pacoteManual": DEFAULT_RAUL_MANUAL,
    "raul.scriptConfirmado":
      "SCRIPT DA LIGAÇÃO pronto pra ler (lead JÁ confirmou): 1) abertura 2) potencial 3) autoridade curta 4) alinhamento 5) oferecer 2 horários 6) objeção + resposta. Só fatos da conversa.",
    "raul.scriptManual":
      "SCRIPT DA LIGAÇÃO pronto pra ler: 1) abertura (por que está ligando — Leo pediu, lead não confirmou) 2) potencial 3) autoridade curta 4) alinhamento/perguntas 5) oferta de 2 horários 6) objeção provável + resposta. Só fatos da conversa.",

    "agenda.duracaoMin": 30,
    "agenda.qtdHorarios": 2,
    "agenda.antecedenciaMin": 60,
    "agenda.diasUteis": 3,
    "agenda.telefoneLeo": cfg.LEO_ALERT_PHONE,

    "onde.tagsDesligam": ["=atendimento humano", "=desqualificado", "=passado pro raul", "=enviar pro raul"],
    "onde.tagsBloqueiamFu": [
      "atendimento humano",
      "base antiga",
      "desqualificado",
      "passado pro raul",
      "enviar pro raul",
      "auto-resposta",
      "auto resposta",
      "broadcast",
      "lista/",
      "=lista",
    ],
    "onde.etapasBloqueiamFu": [
      "descarte",
      "consultoria",
      "=agendado",
      "^agendado ",
      "=fechado",
      "^fechado ",
      "=reunião realizada",
      "=reuniao realizada",
    ],
    "onde.etapasNaoResponde": [],
    "onde.telefonesBloqueados": [],
    "onde.diasSemMensagem": cfg.PROACTIVE_MAX_LEAD_SILENCE_MS / (24 * HOUR),
    "onde.etapaEncerramento": "Recuperar",

    "cerebro.modelo": require("./crmAiAnthropic").PRIMARY_MODEL,
    "cerebro.modeloReserva": require("./crmAiAnthropic").FALLBACK_MODEL,
    "cerebro.esforco": "medium",
    "cerebro.tokens": 1500,
    "cerebro.esforcoFu": "low",
    "cerebro.tokensFu": 500,
    "cerebro.contexto": 40,
  })
  return defaultsMemo
}

/** De onde vem o padrão de cada campo (mostrado na tela). */
function defaultOrigin(key) {
  const env = {
    "preco.corteDownsell": "AI_SDR_MIN_PLAN_REVENUE",
    "preco.corteTier2": "PRICE_TIER2_MIN_REVENUE",
    "raul.telefone": "AI_SDR_RAUL_PHONE",
    "horarios.proativoInicio": "AI_SDR_PROACTIVE_WINDOW_START",
    "horarios.proativoFim": "AI_SDR_PROACTIVE_WINDOW_END",
    "cadencia.fu1MinMinutos": "AI_SDR_FU1_MIN_MS",
    "cadencia.fu1MaxMinutos": "AI_SDR_FU1_MAX_MS",
  }[key]
  if (key === "prompt.conhecimento") return "arquivo (backend/config/sdr-vesto.md)"
  if (env && process.env[env] != null && String(process.env[env]).trim() !== "") return `env ${env}`
  return env ? `código (padrão; env ${env} não definida)` : "código (padrão)"
}

// ───────────────────────── validação ─────────────────────────

function normalizeValue(def, raw) {
  const fail = (msg) => ({ error: `${def.label}: ${msg}` })
  if (def.type === "bool") {
    if (raw === true || raw === "true" || raw === 1) return { value: true }
    if (raw === false || raw === "false" || raw === 0) return { value: false }
    return fail("precisa ser ligado ou desligado")
  }
  if (def.type === "enum") {
    const opts = enumOptions(def).map((o) => o.value)
    if (!opts.includes(raw)) return fail("opção inválida (" + opts.join(", ") + ")")
    return { value: raw }
  }
  if (def.type === "voice") {
    const v = String(raw ?? "").trim()
    return /^[\w-]{0,120}$/.test(v) ? { value: v } : fail("voz inválida")
  }
  if (def.type === "list" || def.type === "phones") {
    const arr = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/\r?\n/) : null
    if (!arr) return fail("precisa ser uma lista")
    const items = arr.map((x) => String(x ?? "").replace(/\s+$/, "").replace(/^\s+(?=\S)/, "")).filter((x) => x.trim())
    if (items.length > (def.max || 50)) return fail("no máximo " + (def.max || 50) + " itens")
    if (def.type === "phones") {
      const out = []
      for (const it of items) {
        const d = it.replace(/\D/g, "")
        if (d.length < 10 || d.length > 13) return fail("telefone inválido: " + it)
        out.push(d)
      }
      return { value: [...new Set(out)] }
    }
    if (!items.length && !def.optional) return fail("a lista não pode ficar vazia")
    for (const it of items) if (it.length > 300) return fail("item passou de 300 caracteres")
    return { value: items }
  }
  if (def.type === "touches") {
    if (!Array.isArray(raw)) return fail("precisa ser uma lista de toques")
    if (raw.length < 1 || raw.length > (def.max || 15)) return fail("de 1 a " + (def.max || 15) + " toques")
    const out = []
    let prev = 0
    for (const [i, t] of raw.entries()) {
      const horas = Number(String(t?.horas ?? "").replace(",", "."))
      if (!Number.isFinite(horas) || horas < 0.1 || horas > 8760) return fail("toque " + (i + 1) + ": atraso de 0,1 a 8760 horas")
      if (horas <= prev) return fail("toque " + (i + 1) + ": precisa vir depois do toque " + i)
      prev = horas
      const angulo = String(t?.angulo ?? "").trim()
      if (!angulo) return fail("toque " + (i + 1) + ": ângulo não pode ficar vazio")
      if (angulo.length > 300) return fail("toque " + (i + 1) + ": ângulo passou de 300 caracteres")
      out.push({ horas, angulo, ativo: t?.ativo !== false })
    }
    return { value: out }
  }
  if (def.type === "rules") {
    const out = require("./crmAiSdrRules").normalizeRules(raw)
    return out.error ? fail(out.error) : out
  }
  if (def.type === "campaigns") {
    const out = campanhasLib.normalizar(raw)
    return out.error ? fail(out.error) : out
  }
  if (def.type === "offers") {
    const value = Array.isArray(raw) ? raw.map(offersLib.completar) : raw
    const errs = offersLib.validarLista(value, { substituiveis: ["downsell"] })
    return errs.length ? fail(errs.map((e) => e.msg).join(" ")) : { value }
  }
  if (def.type === "text" || def.type === "long") {
    if (typeof raw !== "string") return fail("precisa ser texto")
    const v = raw.replace(/\r\n/g, "\n")
    if (!v.trim()) return fail("não pode ficar vazio")
    if (v.length > (def.max || 5000)) return fail(`passou do limite de ${def.max || 5000} caracteres`)
    for (const ph of def.requires || []) {
      if (!v.includes(`{{${ph}}}`)) return fail(`falta o campo {{${ph}}}`)
    }
    return { value: v }
  }
  if (def.type === "phone") {
    const d = String(raw || "").replace(/\D/g, "")
    if (d.length < 12 || d.length > 13) return fail("informe DDI + DDD + número (12 ou 13 dígitos)")
    return { value: d }
  }
  if (def.type === "moneyOrEmpty" && (raw === null || raw === "" || raw === undefined)) return { value: null }
  const n = typeof raw === "string" ? Number(raw.replace(/\./g, "").replace(",", ".")) : Number(raw)
  if (!Number.isFinite(n)) return fail("precisa ser um número")
  if (def.type === "hour") {
    if (!Number.isInteger(n) || n < 0 || n > 24) return fail("precisa ser uma hora inteira de 0 a 24")
    return { value: n }
  }
  if (def.type === "int" && !Number.isInteger(n)) return fail("precisa ser um número inteiro")
  if (def.min != null && n < def.min) return fail(`mínimo ${def.min}`)
  if (def.max != null && n > def.max) return fail(`máximo ${def.max}`)
  return { value: n }
}

function sameValue(a, b) {
  if (a === b) return true
  if (a && b && typeof a === "object" && typeof b === "object") return JSON.stringify(a) === JSON.stringify(b)
  if (typeof a === "string" && typeof b === "string") return a.replace(/\r\n/g, "\n") === b.replace(/\r\n/g, "\n")
  return false
}

/**
 * Valida um conjunto de overrides. Devolve só os que diferem do padrão.
 * @returns {{ ok: boolean, errors: string[], overrides: object }}
 */
function validateOverrides(input) {
  const defaults = buildDefaults()
  const errors = []
  const overrides = {}
  for (const [key, raw] of Object.entries(input || {})) {
    const def = FIELD_BY_KEY.get(key)
    if (!def) {
      errors.push(`Campo desconhecido: ${key}`)
      continue
    }
    const out = normalizeValue(def, raw)
    if (out.error) {
      errors.push(out.error)
      continue
    }
    if (!sameValue(out.value, defaults[key])) overrides[key] = out.value
  }
  const eff = { ...defaults, ...overrides }
  const pair = (a, b, msg) => {
    if (!(eff[a] < eff[b])) errors.push(msg)
  }
  pair("horarios.proativoInicio", "horarios.proativoFim", "Janela proativa: o início precisa ser antes do fim")
  pair("pendencia.janelaInicio", "pendencia.janelaFim", "Esperando a gente: o início dos lembretes precisa ser antes do fim")
  pair("horarios.agendaSemanaAbre", "horarios.agendaSemanaFecha", "Agenda seg a sex: abre precisa ser antes de fecha")
  pair("horarios.agendaSabAbre", "horarios.agendaSabFecha", "Agenda sábado: abre precisa ser antes de fecha")
  pair("horarios.agendaSemanaPrefAbre", "horarios.agendaSemanaPrefFecha", "Preferência seg a sex: de precisa ser antes de até")
  pair("horarios.agendaSabPrefAbre", "horarios.agendaSabPrefFecha", "Preferência sábado: de precisa ser antes de até")
  pair("horarios.raulSemanaInicio", "horarios.raulSemanaFim", "Ligação do Raul seg a sex: início precisa ser antes do fim")
  pair("horarios.raulSabInicio", "horarios.raulSabFim", "Ligação do Raul sábado: início precisa ser antes do fim")
  if (eff["cadencia.fu1MinMinutos"] > eff["cadencia.fu1MaxMinutos"]) errors.push("Toque 1: o mínimo não pode ser maior que o máximo")
  for (let t = 3; t <= 7; t += 1) {
    if (!(eff[`cadencia.toque${t - 1}Horas`] < eff[`cadencia.toque${t}Horas`])) {
      errors.push(`Cadência: o toque ${t} precisa vir depois do toque ${t - 1}`)
    }
  }
  if (eff["formato.intervaloMinSeg"] > eff["formato.intervaloMaxSeg"]) errors.push("Intervalo entre balões: o mínimo não pode ser maior que o máximo")
  if (eff["formato.debounceMinSeg"] > eff["formato.debounceMaxSeg"]) errors.push("Debounce: o mínimo não pode ser maior que o máximo")
  if (eff["cerebro.modelo"] === eff["cerebro.modeloReserva"]) errors.push("Cérebro: o modelo reserva precisa ser diferente do principal")
  if (eff["downsell.modo"] === "sdr" && String(eff["downsell.faq"]).includes(FAQ_TODO)) {
    errors.push("Downsell: para o SDR apresentar a consultoria, responda todas as perguntas do FAQ")
  }
  for (const e of offersLib.validarLista(eff["ofertas.lista"], { substituiveis: ["downsell"], regras: eff["regras.passagem"] })) {
    if (/\.regra$/.test(e.path)) errors.push(e.msg)
  }
  if (offersLib.ativas(eff["ofertas.lista"], { teste: true }).filter(noLugarDoDownsell).length > 1) {
    errors.push("Ofertas: só uma pode entrar no lugar do downsell fixo da consultoria")
  }
  if (eff["preco.corteTier2"] != null && !(eff["preco.corteTier2"] > eff["preco.corteDownsell"])) {
    errors.push("Preço: o corte do tier 2 precisa ser maior que o corte do downsell")
  }
  return { ok: errors.length === 0, errors, overrides }
}

// ───────────────────────── leitura ─────────────────────────

function effectiveFrom(overrides) {
  const defaults = buildDefaults()
  const eff = { ...defaults }
  for (const [k, v] of Object.entries(overrides || {})) {
    if (FIELD_BY_KEY.has(k)) eff[k] = v
  }
  return eff
}

/** Configuração efetiva (síncrono). Dentro do "Testar" devolve o rascunho da simulação. */
function get() {
  const store = als.getStore()
  if (store?.settings) return store.settings
  if (boundPrisma && !refreshing && Date.now() - cache.loadedAt >= TTL_MS) {
    refreshing = refresh(boundPrisma).finally(() => {
      refreshing = null
    })
  }
  if (!cache.effective) cache.effective = effectiveFrom(cache.overrides)
  return cache.effective
}

function isSimulation() {
  return Boolean(als.getStore()?.settings)
}

/** Roda fn com uma configuração de rascunho, isolada das respostas reais. */
function runWith(overrides, fn) {
  return als.run({ settings: effectiveFrom(overrides) }, fn)
}

function tableOf(prisma) {
  return prisma?.crmAiSdrConfigVersion || null
}

async function refresh(prisma) {
  const cfg = require("./crmAiSdrConfig")
  const table = tableOf(prisma)
  if (!table) {
    cache.loadedAt = Date.now()
    return cache
  }
  try {
    const row = await table.findFirst({ where: { userId: cfg.VESTO_USER_ID }, orderBy: { version: "desc" } })
    const raw = row?.overrides && typeof row.overrides === "object" ? row.overrides : {}
    // Revalida o que veio do banco: valor inválido é ignorado (fica o padrão), nunca derruba o SDR.
    const clean = {}
    for (const [k, v] of Object.entries(raw)) {
      const def = FIELD_BY_KEY.get(k)
      if (!def) continue
      const out = normalizeValue(def, v)
      if (!out.error) clean[k] = out.value
    }
    cache = { overrides: clean, version: row?.version || 0, loadedAt: Date.now(), effective: effectiveFrom(clean) }
  } catch (err) {
    // Tabela ainda não criada ou banco fora: mantém o que já estava em memória (ou o padrão).
    cache.loadedAt = Date.now()
    if (!cache.warned) {
      cache.warned = true
      console.warn("[sdr-settings] usando padrão/cache:", String(err?.message || err).slice(0, 160))
    }
  }
  return cache
}

/** Garante cache recente. Nunca lança. */
async function ensureFresh(prisma) {
  if (als.getStore()?.settings) return
  if (prisma?.crmAiSdrConfigVersion) boundPrisma = prisma
  if (refreshing) {
    await refreshing
    return
  }
  if (Date.now() - cache.loadedAt < TTL_MS) return
  await refresh(prisma)
}

function currentVersion() {
  return cache.version || 0
}

function currentOverrides() {
  return { ...cache.overrides }
}

// ───────────────────────── gravação (versões) ─────────────────────────

function diffKeys(a, b) {
  const defaults = buildDefaults()
  const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})])
  const out = []
  for (const k of keys) {
    const before = k in (a || {}) ? a[k] : defaults[k]
    const after = k in (b || {}) ? b[k] : defaults[k]
    if (!sameValue(before, after)) out.push({ key: k, label: FIELD_BY_KEY.get(k)?.label || k, before, after })
  }
  return out
}

/**
 * Salva uma nova versão. `overrides` é o conjunto COMPLETO de campos alterados em relação ao padrão.
 */
async function saveVersion(prisma, { overrides, note, actorId, actorName, restoredFrom = null, expectedVersion = null }) {
  const cfg = require("./crmAiSdrConfig")
  const table = tableOf(prisma)
  if (!table) {
    const err = new Error("Tabela de configuração do SDR ainda não existe no banco.")
    err.code = "NO_TABLE"
    throw err
  }
  const checked = validateOverrides(overrides)
  if (!checked.ok) {
    const err = new Error(checked.errors.join(" · "))
    err.code = "VALIDATION"
    err.errors = checked.errors
    throw err
  }
  const last = await table.findFirst({ where: { userId: cfg.VESTO_USER_ID }, orderBy: { version: "desc" } })
  const conflict = () => Object.assign(new Error("Outra versão foi publicada agora há pouco. Confira a comparação de novo."), { code: "CONFLICT" })
  if (expectedVersion != null && (last?.version || 0) !== expectedVersion) throw conflict()
  const prev = last?.overrides && typeof last.overrides === "object" ? last.overrides : {}
  const changes = diffKeys(prev, checked.overrides)
  if (!changes.length) {
    const err = new Error("Nada mudou em relação à versão atual.")
    err.code = "NO_CHANGE"
    throw err
  }
  const row = await table.create({
    data: {
      userId: cfg.VESTO_USER_ID,
      version: (last?.version || 0) + 1,
      overrides: checked.overrides,
      changes,
      note: note ? String(note).slice(0, 300) : null,
      createdById: actorId || null,
      createdByName: actorName ? String(actorName).slice(0, 120) : null,
      restoredFrom,
    },
  }).catch((err) => {
    throw err?.code === "P2002" ? conflict() : err
  })
  await refresh(prisma)
  return { version: row.version, changes }
}

async function listVersions(prisma, { take = 30 } = {}) {
  const cfg = require("./crmAiSdrConfig")
  const table = tableOf(prisma)
  if (!table) return []
  const rows = await table.findMany({
    where: { userId: cfg.VESTO_USER_ID },
    orderBy: { version: "desc" },
    take,
    select: { version: true, note: true, changes: true, createdByName: true, restoredFrom: true, createdAt: true },
  })
  return rows.map((r) => ({
    version: r.version,
    note: r.note,
    by: r.createdByName || "—",
    at: r.createdAt,
    restoredFrom: r.restoredFrom,
    changes: Array.isArray(r.changes) ? r.changes : [],
  }))
}

/** Campos alterados de uma versão salva (0 = padrão do código). */
async function versionOverrides(prisma, version) {
  if (!(Number(version) > 0)) return {}
  const cfg = require("./crmAiSdrConfig")
  const row = await tableOf(prisma)?.findFirst({ where: { userId: cfg.VESTO_USER_ID, version: Number(version) } })
  if (!row) {
    const err = new Error("Versão não encontrada.")
    err.code = "NOT_FOUND"
    throw err
  }
  return row.overrides && typeof row.overrides === "object" ? row.overrides : {}
}

/** Restaura: cria uma NOVA versão com o conteúdo de uma anterior (0 = padrão do código). */
async function restoreVersion(prisma, { version, actorId, actorName }) {
  const cfg = require("./crmAiSdrConfig")
  const table = tableOf(prisma)
  if (!table) {
    const err = new Error("Tabela de configuração do SDR ainda não existe no banco.")
    err.code = "NO_TABLE"
    throw err
  }
  const overrides = await versionOverrides(prisma, version)
  return saveVersion(prisma, {
    overrides,
    note: Number(version) > 0 ? `Restaurada a versão ${version}` : "Restaurado o padrão do código",
    actorId,
    actorName,
    restoredFrom: Number(version) || 0,
  })
}

// ───────────────────────── textos derivados ─────────────────────────

/** Troca {{campo}} pelos valores. Campo desconhecido fica como está. */
function render(template, vars) {
  return String(template || "").replace(/\{\{(\w+)\}\}/g, (m, k) => (k in vars ? String(vars[k] ?? "") : m))
}

const brl = (n) => Number(n).toLocaleString("pt-BR")
/** 15000 → "R$15 mil"; 49999 → "R$49.999". */
function moneyShort(n) {
  const v = Number(n)
  return v >= 1000 && v % 1000 === 0 ? `R$${brl(v / 1000)} mil` : `R$${brl(v)}`
}
const price = (n) => `R$${brl(n)}`

/** Fecho obrigatório de toda resposta que apresenta proposta (R$997 / R$1.397). */
const PEDIDO_LIGACAO = "faz sentido pra você? se fizer, podemos fazer uma ligação rápida de 5 minutos, só pra alinhar alguns pontos?"
const regraPedidoLigacao = (pedido) =>
  `Sempre que apresentar a proposta, a MESMA resposta termina com o pedido de ligação, neste texto: "${pedido}". Não cite o Raul antes de o lead aceitar a ligação.`

// ───────────────────────── ofertas com roteiro ─────────────────────────

const noLugarDoDownsell = (o) => (o.substitui || []).includes("downsell")

/** Oferta que hoje entra no lugar do texto fixo da consultoria, ou null. `downsell.modo` continua como está. */
function downsellOffer(s = get()) {
  return offersLib.ativas(s["ofertas.lista"], { teste: isSimulation() }).find(noLugarDoDownsell) || null
}

/** Regras ligadas que valem agora (a da oferta só vale com a oferta no ar e depois do preço). */
function liveRules(s = get()) {
  return offersLib.regrasComOfertas((s["regras.passagem"] || []).filter((r) => r.ativo), s["ofertas.lista"], {
    teste: isSimulation(),
    substituiPor: (o) => (noLugarDoDownsell(o) ? ["interesse_consultoria"] : []),
  })
}

/** Bloco das ofertas no ar. Vazio sem oferta. comFerramentas = false no follow-up (não dá para acionar regra). */
function offersPrompt({ comFerramentas = true } = {}, s = get()) {
  return offersLib.promptOfertas(s["ofertas.lista"], {
    teste: isSimulation(),
    acao: comFerramentas ? (regra) => `chame acionar_regra com regra="${regra}"` : null,
  })
}

/**
 * Texto da consultoria escrito em partes numeradas ("1) Porquê: ...", "2) Como: ...") vira uma etapa por parte.
 * Devolve null se não estiver numerado. É só um ponto de partida: nasce desligado e a pessoa revisa.
 */
function etapasDoTexto(t) {
  const partes = []
  const resto = []
  const linhas = String(t || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const numerada = (l) => l?.match(/^\d{1,2}[).]\s+(.+)$/)?.[1]
  const ultima = linhas.map((l) => Boolean(numerada(l))).lastIndexOf(true)
  for (const [i, l] of linhas.entries()) {
    const p = numerada(l)
    if (p) partes.push(p)
    else if (partes.length && i < ultima) partes[partes.length - 1] += ` ${l}`
    else resto.push(l)
  }
  if (partes.length < 2) return null

  const frases = (x) => x.split(/(?<=[.!?])\s+/).filter(Boolean)
  const maiuscula = (x) => x.charAt(0).toUpperCase() + x.slice(1)
  const etapas = partes.map((parte, i) => {
    const [, titulo, corpo] = parte.match(/^([^:.!?]{2,30}):\s+(.+)$/) || [null, "", parte]
    const ehPreco = /^(pre[çc]o|valor|investimento)/i.test(parte)
    const fs = frases(corpo)
    const iPergunta = fs.map((f) => /^pergunte\b/i.test(f) && f.length <= 400).lastIndexOf(true)
    const pergunta = iPergunta < 0 ? "" : maiuscula(fs.splice(iPergunta, 1)[0].replace(/^pergunte:\s*/i, ""))
    const texto = maiuscula(fs.join(" "))
    const nome = titulo || (ehPreco ? "Preço" : ["Porquê", "Como"][i] || `Etapa ${i + 1}`)
    return ehPreco
      ? { nome, ehPreco, objetivo: `Dizer o preço e chamar para fechar. ${texto}`.trim(), texto: TEXTO_PRECO, pergunta: pergunta || "Quer que eu gere teu link?" }
      : { nome, objetivo: "", texto, pergunta, avancar: "O lead responder ou pedir para continuar." }
  })
  if (!etapas.some((e) => e.ehPreco)) etapas.push({ nome: "Preço", ehPreco: true, objetivo: "Dizer o preço e chamar para fechar.", texto: TEXTO_PRECO, pergunta: "Quer que eu gere teu link?" })

  // Orientações soltas. A que fala de interesse_consultoria sai: quem passa agora é a regra do aceite.
  const soltas = resto.flatMap(frases).filter((f) => !/interesse_consultoria/i.test(f))
  const antes = soltas.filter((f) => /^se\b.*(pre[çc]o|valor|quanto)/i.test(f))
  const gerais = soltas.filter((f) => !antes.includes(f)).join(" ")
  etapas[0].objetivo = [gerais, etapas[0].objetivo].filter(Boolean).join(" ") || OBJETIVO_PORQUE
  for (const e of etapas) {
    if (e.objetivo.length > 400) {
      e.texto = `${e.objetivo}\n${e.texto}`
      e.objetivo = ""
    }
    delete e.ehPreco
  }
  return { etapas, precoAntes: antes.join(" ").slice(0, 600) }
}

const TEXTO_PRECO = "Fica {{preco}} em até {{parcelas}}x."
const OBJETIVO_PORQUE = "Mostrar por que vale aprender a base antes de pagar alguém para fazer."

/** A consultoria de hoje (campos downsell.*) no formato de oferta, desligada. Ponto de partida para o painel. */
function offerFromDownsell(s = get()) {
  const dividido = etapasDoTexto(s["downsell.explicacao"])
  const faq = String(s["downsell.faq"] || "")
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => {
      const [pergunta, ...resto] = l.split("→")
      const resposta = resto.join("→").trim()
      return { pergunta: pergunta.trim(), resposta: resposta === FAQ_TODO ? "" : resposta }
    })
  return offersLib.completar({
    key: "consultoria",
    nome: "Consultoria",
    paraQuem: `Faturamento abaixo de ${moneyShort(s["preco.corteDownsell"])} por mês, ou achou o plano caro.`,
    preco: s["downsell.preco"],
    parcelas: s["downsell.parcelas"],
    inclui: (s["downsell.calls"] || []).map((c, i) => `Call ${i + 1}: ${c}`),
    etapas: dividido?.etapas || [
      { nome: "Porquê", objetivo: OBJETIVO_PORQUE, pergunta: "Quer que eu te explique como funciona?", avancar: "O lead disser que quer saber mais." },
      { nome: "Como", objetivo: "Explicar o que é a consultoria e o que tem em cada call.", texto: s["downsell.explicacao"], pergunta: "Faz sentido pra você?", avancar: "O lead entender como funciona ou perguntar o preço." },
      { nome: "Preço", objetivo: "Dizer o preço e chamar para fechar.", texto: TEXTO_PRECO, pergunta: "Quer que eu gere teu link?" },
    ],
    precoAntes: dividido?.precoAntes || "Explique em poucas linhas como funciona e já diga o preço na mesma resposta.",
    faq,
    substitui: ["downsell"],
  })
}

/** Avisos que não impedem de salvar. */
function warnings(s = get()) {
  const regras = s["regras.passagem"] || []
  const out = offersLib.avisos(s["ofertas.lista"], regras.filter((r) => r.ativo)).map((a) => a.msg)
  const trocaDownsell = offersLib.ativas(s["ofertas.lista"], { teste: true }).find(noLugarDoDownsell)
  if (trocaDownsell && !`${s["prompt.conhecimento"]}\n${s["prompt.instrucoes"]}`.includes("{{downsell}}")) {
    out.push(`Oferta "${trocaDownsell.nome}": a base não tem {{downsell}}. Confira se não sobrou texto antigo da consultoria.`)
  }
  for (const r of liveRules(s)) {
    if (!r.substitui.includes("interesse_consultoria") || r.condicao.tipo !== "texto_enviado") continue
    if (s["downsell.modo"] === "sdr" || offersLib.ativas(s["ofertas.lista"]).some(noLugarDoDownsell)) continue
    out.push(`Regra "${r.nome}": ela tira a passagem fixa da consultoria, mas só vale depois de enviar "${r.condicao.valores.join('" ou "')}", e no modo Manual o SDR não fala preço. Um lead interessado ficaria sem ninguém avisado. Ligue a regra a uma oferta no lugar da consultoria.`)
  }
  out.push(...require("./crmAiSdrAudio").avisos(s))
  out.push(...campanhasLib.avisos(s))
  if (!s["pendencia.lembrar"]) {
    const { temLembretes, prometeRetorno } = require("./handoffRules")
    const semLembrete = regras.filter((r) => r.ativo && r.acao.parar && !temLembretes(r)).map((r) => `"${r.nome}"`)
    if (semLembrete.length) {
      out.push(`${semLembrete.join(", ")}: a regra para o SDR, bloqueia o follow-up e não tem lembrete. Se ninguém responder, o lead fica no vácuo. Ligue os lembretes da regra ou o lembrete de "Esperando a gente".`)
    }
    for (const r of regras.filter((x) => x.ativo && !x.acao.parar && !temLembretes(x) && prometeRetorno(x))) {
      out.push(`Regra "${r.nome}": a mensagem promete retorno de uma pessoa, mas o SDR continua atendendo e ninguém é lembrado.`)
    }
  }
  return out
}

function pricing(s = get()) {
  const cut = s["preco.corteDownsell"]
  const t2 = s["preco.corteTier2"]
  const p1 = s["preco.plano1Preco"]
  const v1 = s["preco.plano1Verba"]
  const p2 = s["preco.plano2Preco"]
  const v2 = s["preco.plano2Verba"]
  const pedido = s["mensagens.pedidoLigacao"]
  const REGRA_PEDIDO_LIGACAO = regraPedidoLigacao(pedido)
  const PEDIDO_LIGACAO = pedido
  const plan1 = `plano ${price(p1)}/mês trimestral + anúncio a partir de ${price(v1)}/dia`
  const plan2 = `plano ${price(p2)}/mês trimestral + anúncio a partir de ${price(v2)}/dia`
  const tier2On = t2 != null
  const regraPreco = tier2On
    ? `De ${moneyShort(cut)} até ${price(t2 - 1)} → ${plan1}. A partir de ${moneyShort(t2)} → ${plan2}. Apresente SOMENTE a proposta da linha PROPOSTA abaixo (nunca as duas; faixa de faturamento = menor valor; sem faturamento informado nunca use a de ${price(p2)}). ${REGRA_PEDIDO_LIGACAO}`
    : `≥ ${moneyShort(cut)} → ${plan1}. ${REGRA_PEDIDO_LIGACAO}`
  const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1)
  const tail = " (verba vai pra Meta). Valor final ajustado no diagnóstico. |"
  const oferta = downsellOffer(s)
  const downsellLabel = oferta ? `Oferta ${oferta.nome} — ver abaixo` : s["downsell.modo"] === "sdr" ? "Downsell consultoria — ver abaixo" : "Downsell consultoria (manual) — ver abaixo"
  const tabelaPreco = tier2On
    ? [
        `| < ${moneyShort(cut)}/mês | ${downsellLabel} |`,
        `| ${moneyShort(cut)} a ${price(t2 - 1)} | ${cap(plan1)}${tail}`,
        `| ≥ ${moneyShort(t2)} | ${cap(plan2)}${tail}`,
      ].join("\n")
    : [`| < ${moneyShort(cut)}/mês | ${downsellLabel} |`, `| ≥ ${moneyShort(cut)} | ${cap(plan1)}${tail}`].join("\n")
  const notaTier2 = tier2On
    ? `Duas propostas, pelo faturamento informado (faixa = menor valor). Apresente só a proposta da linha PROPOSTA das instruções. Sem faturamento informado, nunca apresente a de ${price(p2)}.`
    : `Tier2 ${price(p2)} + ${price(v2)}/dia: só se PRICE_TIER2_MIN_REVENUE configurado; senão sempre ${p1}+${v1}.`
  /** Linha PROPOSTA (só existe com tier 2 ligado). */
  const proposta = (revenue) => {
    if (!tier2On) return ""
    const rev = Number(revenue)
    if (!Number.isFinite(rev) || rev <= 0) {
      return `PROPOSTA: faturamento ainda não informado. Se precisar apresentar plano pelos sinais alternativos, use SOMENTE ${plan1}. Nunca apresente a proposta de ${price(p2)} sem faturamento informado.`
    }
    if (rev < cut && oferta) return `PROPOSTA PARA ESTE LEAD: oferta ${oferta.nome} (faturamento abaixo de ${moneyShort(cut)}). Não apresente plano. Siga o roteiro da oferta.`
    if (rev < cut) return `PROPOSTA PARA ESTE LEAD: downsell consultoria (faturamento abaixo de ${moneyShort(cut)}). Não apresente plano.`
    if (rev >= t2) return `PROPOSTA PARA ESTE LEAD: ${plan2}. Não cite a outra proposta. Termine a mesma resposta com: "${PEDIDO_LIGACAO}"`
    return `PROPOSTA PARA ESTE LEAD: ${plan1}. Não cite a outra proposta. Termine a mesma resposta com: "${PEDIDO_LIGACAO}"`
  }
  /** Trecho de regex que reconhece menção de preço nas nossas mensagens. */
  const forms = (n) => [String(n), brl(n).replace(/\./g, "\\.")]
  const mention = [...new Set([...forms(p1), ...(tier2On ? forms(p2) : [])])].join("|")
  return { cut, tier2: t2, tier2On, plan1, plan2, pedidoLigacao: PEDIDO_LIGACAO, regraPreco, tabelaPreco, notaTier2, proposta, mention, cutLabel: moneyShort(cut) }
}

const pad2 = (n) => String(n).padStart(2, "0")
/** 15000 → "15 mil" (faixas faladas). */
const milLabel = (n) => (Number(n) % 1000 === 0 ? brl(Number(n) / 1000) + " mil" : brl(n))
/** 10000 → "10k" (critérios de Instagram). */
const kLabel = (n) => (Number(n) >= 1000 && Number(n) % 1000 === 0 ? brl(Number(n) / 1000) + "k" : brl(n))

/** Toques ligados da cadência normal (lead que respondeu e parou). */
function activeTouches(s = get()) {
  return [1, 2, 3, 4, 5, 6, 7].filter((t) => s["cadencia.toque" + t + "Ativo"] !== false)
}

function downsellBlock(s = get()) {
  const oferta = downsellOffer(s)
  if (oferta) {
    return [
      `## Downsell: oferta ${oferta.nome}`,
      `Quando: faturamento abaixo de ${moneyShort(s["preco.corteDownsell"])} ou achou o plano caro.`,
      `Siga o roteiro da oferta ${oferta.nome}, em OFERTAS COM ROTEIRO.`,
    ].join("\n")
  }
  if (s["downsell.modo"] !== "sdr") {
    return [
      "## Downsell consultoria (POR ENQUANTO MANUAL)",
      "Explicar que agência ainda não é o ideal e que existe caminho de consultoria. SEM preço, SEM link, SEM fechar.",
      "Interessou → interesse_consultoria (avisa Leo + ATENDIMENTO HUMANO + para SDR).",
      'Mensagem ao lead: "' + s["mensagens.downsellLead"] + '"',
    ].join("\n")
  }
  const callsList = s["downsell.calls"] || []
  const calls = callsList.map((c, i) => i + 1 + ") " + c).join(" · ")
  return [
    "## Downsell consultoria (o SDR apresenta)",
    "Quando: faturamento abaixo de " + moneyShort(s["preco.corteDownsell"]) + " ou achou o plano caro.",
    "Consultoria: " + price(s["downsell.preco"]) + " em até " + s["downsell.parcelas"] + "x. São " + callsList.length + " calls: " + calls + ".",
    "Deixe claro: " + s["downsell.explicacao"],
    "Perguntas frequentes (responda com estas respostas, sem inventar):",
    render(s["downsell.faq"], { parcelas: s["downsell.parcelas"], preco: price(s["downsell.preco"]) }),
    'Interessou em fechar → interesse_consultoria (avisa Leo + ATENDIMENTO HUMANO + para SDR). Mensagem ao lead: "' + s["mensagens.downsellLead"] + '"',
  ].join("\n")
}

/** Todos os {{campos}} gerados a partir da configuração (instruções e base). */
function promptVars(s = get()) {
  const p = pricing(s)
  const maxB = s["formato.maxBaloes"]
  const faixaBaloes = maxB > 1 ? "1–" + maxB : "1"
  const cut = s["preco.corteDownsell"]
  const t2 = s["preco.corteTier2"]
  const faixasFaturamento =
    t2 != null
      ? "até " + milLabel(cut) + ", de " + milLabel(cut) + " a " + milLabel(t2) + " ou acima de " + milLabel(t2)
      : "até " + milLabel(cut) + " ou acima de " + milLabel(cut)
  const h = (k) => pad2(s[k])
  const touches = activeTouches(s)
  const oferta = downsellOffer(s)
  const regraDownsell = oferta
    ? "Faturamento < " + p.cutLabel + " ou achou caro → oferta " + oferta.nome + " (siga o roteiro dela em OFERTAS COM ROTEIRO, uma etapa por vez)."
    : s["downsell.modo"] === "sdr"
      ? "Faturamento < " + p.cutLabel + " ou achou caro → apresente a consultoria (seção Downsell da base); se quiser fechar → interesse_consultoria."
      : "Faturamento < " + p.cutLabel + " ou achou caro → downsell consultoria SEM preço/link; se interessar → interesse_consultoria."
  const num = (v) => String(v).replace(".", ",")
  return {
    regraPreco: p.regraPreco,
    corteDownsell: p.cutLabel,
    regraDownsell,
    faixaBaloes,
    faixasFaturamento,
    qtdHorarios: s["agenda.qtdHorarios"],
    diasUteis: s["agenda.diasUteis"],
    duracaoCall: s["agenda.duracaoMin"],
    agendaAbertaCurta:
      "seg–sex " + h("horarios.agendaSemanaAbre") + "–" + h("horarios.agendaSemanaFecha") + ", sáb " + h("horarios.agendaSabAbre") + "–" + h("horarios.agendaSabFecha") + ", dom fechado",
    agendaAberta:
      "seg–sex " + h("horarios.agendaSemanaAbre") + "–" + h("horarios.agendaSemanaFecha") + "; sáb " + h("horarios.agendaSabAbre") + "–" + h("horarios.agendaSabFecha") + "; domingo fechado",
    agendaPreferencia:
      "seg–sex " + h("horarios.agendaSemanaPrefAbre") + "–" + h("horarios.agendaSemanaPrefFecha") + "; sáb " + h("horarios.agendaSabPrefAbre") + "–" + h("horarios.agendaSabPrefFecha"),
    prefSemana: h("horarios.agendaSemanaPrefAbre") + "–" + h("horarios.agendaSemanaPrefFecha"),
    foraDaAgenda: s["mensagens.foraDaAgenda"],
    agendamentoManual: s["mensagens.agendamentoManual"],
    pedidoLigacao: s["mensagens.pedidoLigacao"],
    confirmacaoLigacao: s["mensagens.confirmacaoLigacao"],
    resumoFollowUp:
      touches.length + " toques, janela " + h("horarios.proativoInicio") + "–" + h("horarios.proativoFim") + ". FU1 " + num(s["cadencia.fu1MinMinutos"]) + "–" + num(s["cadencia.fu1MaxMinutos"]) + " min.",
    ultimoToque: touches.length ? touches[touches.length - 1] : 7,
    vip: moneyShort(s["preco.vip"]),
    tom: render(s["prompt.tom"], { faixaBaloes }),
    perguntasQualificacao: (s["qualificacao.perguntas"] || []).map((q, i) => i + 1 + ". " + q).join("\n"),
    criteriosIg: render(s["ig.criterios"], { igForte: kLabel(s["ig.forteSeguidores"]), igFraco: kLabel(s["ig.fracoSeguidores"]) }),
    downsell: downsellBlock(s),
    tabelaPreco: p.tabelaPreco,
    notaTier2: p.notaTier2,
  }
}

function knowledgeText(s = get()) {
  const tpl = String(s["prompt.conhecimento"] || "")
  const eol = tpl.includes("\r\n") ? "\r\n" : "\n"
  const vars = {}
  for (const [k, v] of Object.entries(promptVars(s))) vars[k] = String(v).replace(/\r?\n/g, eol)
  return render(tpl, vars)
}

/** "até 15 mil" / "menos de 15 mil": o lead está ABAIXO do número citado. */
const UP_TO_RE = /^\s*(at[eé]|menos de|abaixo de)(?=\s|\d|$)/i

/** Linha FATURAMENTO do system prompt (+ linha PROPOSTA quando o tier 2 está ligado). */
function revenueBlock(rev, s = get()) {
  const p = pricing(s)
  const v = promptVars(s)
  let line
  if (rev?.valor_mensal) {
    line = render(s["prompt.faturamentoInformado"], {
      valor: Number(rev.valor_mensal).toLocaleString("pt-BR"),
      faixa: rev.faixa
        ? UP_TO_RE.test(String(rev.faixa))
          ? ' (faixa dita: "' + rev.faixa + '"; o lead está ABAIXO desse valor)'
          : ' (faixa dita: "' + rev.faixa + '"; decida pelo menor valor)'
        : "",
      trecho: rev.fonte_texto,
      corteDownsell: p.cutLabel,
    })
  } else {
    line = render(s["prompt.faturamentoNaoInformado"], { corteDownsell: p.cutLabel, faixasFaturamento: v.faixasFaturamento })
  }
  const decision = rev?.valor_mensal && UP_TO_RE.test(String(rev.faixa || "")) ? Number(rev.valor_mensal) - 1 : rev?.valor_mensal
  const proposta = p.proposta(decision)
  return proposta ? line + "\n" + proposta : line
}

/** Bloco 1 do system prompt (instruções fixas) com os campos preenchidos. */
function renderInstructions(vars, s = get()) {
  return render(s["prompt.instrucoes"], { ...promptVars(s), ...vars })
}

/** Campos que só chegam ao agente por um {{campo}} dentro da base ou das instruções. */
const FIELD_PLACEHOLDER = {
  "mensagens.confirmacaoLigacao": "confirmacaoLigacao",
  "mensagens.foraDaAgenda": "foraDaAgenda",
  "prompt.tom": "tom",
  "qualificacao.perguntas": "perguntasQualificacao",
  "ig.criterios": "criteriosIg",
}
const DOWNSELL_SDR_ONLY = ["downsell.preco", "downsell.parcelas", "downsell.calls", "downsell.explicacao", "downsell.faq"]

/**
 * Campos que estão no painel mas, com a configuração dada, NÃO chegam ao agente. Só informa, não muda nada.
 * @returns {Array<{ key:string, label:string, reason:string }>}
 */
function inactiveFields(s = get()) {
  const out = []
  const add = (key, reason) => out.push({ key, label: FIELD_BY_KEY.get(key)?.label || key, reason })
  const oferta = offersLib.ativas(s["ofertas.lista"]).find(noLugarDoDownsell)
  if (oferta) {
    for (const k of [...DOWNSELL_SDR_ONLY, "downsell.modo", "mensagens.downsellLead"]) add(k, `Sem efeito agora: a oferta "${oferta.nome}" está ligada no lugar da consultoria fixa.`)
  } else if (s["downsell.modo"] !== "sdr") {
    for (const k of DOWNSELL_SDR_ONLY) add(k, "Sem efeito agora: o modo do downsell está em Manual, e o agente só recebe o texto fixo desse modo.")
  }
  const template = `${s["prompt.conhecimento"]}\n${s["prompt.instrucoes"]}`
  for (const o of s["ofertas.lista"] || []) {
    if (o.estado !== "ligada") add("ofertas.lista", `A oferta "${o.nome}" está ${o.estado === "teste" ? "só em testes: aparece no Testar, não para os leads" : "desligada"}.`)
  }
  // O modelo que vem pronto nasce desligado de propósito: só avisa depois que alguém mexeu na lista.
  const mexeu = !sameValue(s["campanhas.lista"], buildDefaults()["campanhas.lista"])
  for (const c of s["campanhas.lista"] || []) {
    if (mexeu && !c.ativo) add("campanhas.lista", `A campanha "${c.nome}" está desligada: quem manda a frase dela segue o atendimento de sempre.`)
  }
  for (const r of (s["regras.passagem"] || []).filter((x) => x.ativo)) {
    const minhas = (s["ofertas.lista"] || []).filter((o) => o.regra === r.key)
    if (minhas.length && !offersLib.ativas(minhas).length) add("regras.passagem", `A regra "${r.nome}" só passa a valer para os leads quando a oferta "${minhas[0].nome}" for ligada.`)
  }
  if (!oferta && s["downsell.modo"] === "sdr" && !template.includes("{{downsell}}")) {
    for (const k of DOWNSELL_SDR_ONLY) add(k, "Sem efeito agora: falta {{downsell}} na base de conhecimento ou nas instruções.")
  }
  for (const [key, ph] of Object.entries(FIELD_PLACEHOLDER)) {
    if (!template.includes(`{{${ph}}}`)) add(key, `Sem efeito agora: falta {{${ph}}} na base de conhecimento ou nas instruções.`)
  }
  for (const [key, ph] of [["ig.forteSeguidores", "igForte"], ["ig.fracoSeguidores", "igFraco"]]) {
    if (!template.includes("{{criteriosIg}}")) add(key, "Sem efeito agora: falta {{criteriosIg}} na base de conhecimento ou nas instruções.")
    else if (!String(s["ig.criterios"]).includes(`{{${ph}}}`)) add(key, `Sem efeito agora: falta {{${ph}}} nos critérios de Instagram.`)
  }
  return out
}

function fuSchedule(s = get()) {
  return [
    { touch: 1, delayMs: null },
    ...[2, 3, 4, 5, 6, 7].map((t) => ({ touch: t, delayMs: s[`cadencia.toque${t}Horas`] * HOUR })),
  ].filter((r) => s[`cadencia.toque${r.touch}Ativo`] !== false)
}

/** Cadência do lead que NUNCA respondeu: toques ligados, numerados 1..n, atraso desde a nossa última mensagem. */
function fuScheduleNew(s = get()) {
  return (s["cadenciaNova.toques"] || [])
    .filter((t) => t.ativo !== false)
    .map((t, i) => ({ touch: i + 1, delayMs: t.horas * HOUR, angle: t.angulo }))
}

/** Frase pronta de anúncio (ex.: "Quero aumentar as vendas da minha empresa!") — não é fala do lead. */
const normPhrase = campanhasLib.normFrase
function isAdPhrase(text, s = get()) {
  const n = normPhrase(text)
  if (!n) return false
  return (s["cadencia.frasesAnuncio"] || []).some((p) => normPhrase(p) === n) || campanhasLib.ehFraseDeCampanhaLigada(text, s)
}

function tagMatches(listKey, name, s = get()) {
  return matchesList(name, s[listKey])
}

function fuAngles(s = get()) {
  const out = { hot: s["cadencia.anguloQuente"] }
  for (let t = 1; t <= 7; t += 1) out[t] = s[`cadencia.angulo${t}`]
  return out
}

function hotCadence(s = get()) {
  return {
    intervalMs: s["cadencia.quenteIntervaloHoras"] * HOUR,
    spanMs: s["cadencia.quenteDuracaoDias"] * 24 * HOUR,
    weeklyMs: s["cadencia.quenteSemanalDias"] * 24 * HOUR,
    weeklyCount: s["cadencia.quenteSemanalQtd"],
  }
}

function randomFu1DelayMs(s = get()) {
  const lo = Math.min(s["cadencia.fu1MinMinutos"], s["cadencia.fu1MaxMinutos"]) * 60_000
  const hi = Math.max(s["cadencia.fu1MinMinutos"], s["cadencia.fu1MaxMinutos"]) * 60_000
  return Math.round(lo + Math.floor(Math.random() * (hi - lo + 1)))
}

function reinforceAt(name, s = get()) {
  const n = String(name || "").trim()
  return n ? String(s["mensagens.reforcoComNome"]).replace(/\{nome\}/g, n) : s["mensagens.reforcoSemNome"]
}

/** Janela da agenda por dia da semana ("Sat" | "Sun" | outro). */
function agendaWindow(weekday, allowOutsideWindow, s = get()) {
  const week = {
    open: s["horarios.agendaSemanaAbre"],
    close: s["horarios.agendaSemanaFecha"],
    prefOpen: s["horarios.agendaSemanaPrefAbre"],
    prefClose: s["horarios.agendaSemanaPrefFecha"],
  }
  if (allowOutsideWindow) return week
  if (weekday === "Sun") return null
  if (weekday === "Sat") {
    return {
      open: s["horarios.agendaSabAbre"],
      close: s["horarios.agendaSabFecha"],
      prefOpen: s["horarios.agendaSabPrefAbre"],
      prefClose: s["horarios.agendaSabPrefFecha"],
    }
  }
  return week
}

module.exports = {
  FIELD_DEFS,
  enumOptions,
  matchesList,
  promptVars,
  inactiveFields,
  downsellBlock,
  downsellOffer,
  liveRules,
  offersPrompt,
  offerFromDownsell,
  warnings,
  activeTouches,
  fuScheduleNew,
  isAdPhrase,
  tagMatches,
  FAQ_TODO,
  UP_TO_RE,
  FIELD_BY_KEY,
  INSTRUCTION_PLACEHOLDERS,
  DEFAULT_INSTRUCTIONS,
  buildDefaults,
  defaultOrigin,
  validateOverrides,
  effectiveFrom,
  get,
  isSimulation,
  runWith,
  refresh,
  ensureFresh,
  currentVersion,
  currentOverrides,
  saveVersion,
  listVersions,
  restoreVersion,
  versionOverrides,
  diffKeys,
  render,
  moneyShort,
  pricing,
  knowledgeText,
  revenueBlock,
  renderInstructions,
  fuSchedule,
  fuAngles,
  hotCadence,
  randomFu1DelayMs,
  reinforceAt,
  agendaWindow,
}
