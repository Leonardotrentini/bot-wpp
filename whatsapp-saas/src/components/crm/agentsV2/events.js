// Eventos do agente em português de quem usa.
import { friendly } from './groups.js'

const EVENT_LABEL = {
  abertura: 'Mandou a primeira mensagem pronta',
  follow_up: 'Retomou contato',
  marco: 'Retomou na data combinada',
  escalou: 'Passou para uma pessoa',
  erro: 'Não conseguiu responder',
  sem_chave: 'Falta a chave de IA',
  ignorado: 'Não respondeu',
  pausa_humana: 'Parou porque alguém respondeu',
  rascunho_aprovado: 'Sugestão aprovada',
  controle_chat: 'Mudado na conversa',
  estagio_sincronizado: 'Acompanhou a etapa do Funil',
  simulacao: 'Teste',
  relatorio: 'Mandou o relatório do dia',
  teto_gasto: 'Chegou ao limite de gasto',
  anti_loop: 'Parou para não se repetir',
  ab_conversao: 'A primeira mensagem funcionou',
  audio_enviado: 'Enviou áudio',
  audio_em_texto: 'Mandou texto no lugar do áudio',
}

/** O que o agente fez, já no passado. */
const DID = {
  add_tag: 'pôs uma tag',
  remove_tag: 'tirou uma tag',
  move_stage: 'mudou a etapa no Funil',
  escalar_humano: 'passou para uma pessoa',
  alertar_responsavel: 'avisou o responsável',
  agendar_follow_up: 'combinou uma data',
  anotar_contato: 'anotou no contato',
  enviar_atalho: 'mandou um atalho',
  enviar_link_catalogo: 'mandou o link do catálogo',
  transcrever_audio: 'ouviu um áudio',
  ler_imagem: 'leu uma imagem',
  consultar_produto: 'consultou um produto',
}

export function eventText(e) {
  const p = e.payload || {}
  const did = [...new Set((p.acoes || []).map((a) => DID[a.tool]).filter(Boolean))]
  if (e.type === 'resposta' && !p.motivo && !p.erro) {
    const text = did.length > 1 ? `${did.slice(0, -1).join(', ')} e ${did.at(-1)}` : did[0] || 'mandou uma resposta'
    return [text[0].toUpperCase() + text.slice(1), '']
  }
  const detail =
    p.motivo ||
    p.erro ||
    (e.type === 'audio_enviado' && p.duracaoSeg ? `${p.duracaoSeg} segundos` : '') ||
    did.join(', ')
  const m = /^toque (\d+)$/.exec(detail || '')
  return [EVENT_LABEL[e.type] || String(e.type).replace(/_/g, ' '), m ? `${m[1]}ª vez` : friendly(detail || '')]
}
