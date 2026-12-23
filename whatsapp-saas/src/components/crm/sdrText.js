// Textos do atendimento do sistema: valores para leitura e troca dos termos internos que vêm do servidor.
import { offersAsText } from './OffersEditor.jsx'
import { campaignsAsText } from './SdrCampaignsEditor.jsx'
import { rulesAsText } from './SdrRulesEditor.jsx'

export const STRUCTURED = ['list', 'phones', 'touches', 'rules', 'offers', 'campaigns']

const WORDS = [
  [/Follow-up a partir das/g, 'Retomar contato a partir das'],
  [/Follow-up até as/g, 'Retomar contato até as'],
  [/follow-ups agendados/gi, 'retomadas agendadas'],
  [/^Follow-up$/g, 'Retomar contato'],
  [/follow-ups?( \/ proativo)?/gi, 'retomada de contato'],
  [/System prompt — /g, 'Instruções: '],
  [/^Prompt da visão$/g, 'Instruções para ler imagem'],
  [/(vai para|entra n)o (modelo|prompt)/g, '$1a IA'],
  [/^Lead\b/g, 'Cliente'],
  [/\bLeads\b/g, 'Clientes'],
  [/\bleads\b/g, 'clientes'],
  [/\blead\b/gi, 'cliente'],
  [/\bToques\b/g, 'Mensagens'],
  [/\btoques\b/g, 'mensagens'],
  [/\btoque\b/g, 'mensagem'],
  [/Máx\. de balões/g, 'Máximo de mensagens'],
  [/\bbalões\b/g, 'mensagens'],
  [/^Cérebro$/g, 'Modelo de IA'],
  [/^Cutover$/g, 'Atende conversas criadas depois de'],
  [/^Último deploy$/g, 'Última atualização do sistema'],
  [/^Modo global$/g, 'Modo de resposta'],
  [/Bloco de downsell/g, 'Texto da oferta menor'],
  [/^Fluxos suprimidos$/g, 'Fluxos que não rodam junto'],
  [/Pipeline de 1º contato/g, 'Primeiro contato'],
  [/\bo SDR\b/g, 'o atendimento'],
  [/^SDR$/g, 'Atendimento'],
  [/ — /g, ': '],
]
/** Só rótulos e avisos. Texto que o cliente recebe aparece como está. */
export const plain = (s) => WORDS.reduce((t, [re, to]) => t.replace(re, to), String(s ?? ''))

/** Descrições fixas do sistema. "Novo lead" é nome de etapa e fica como está. */
export const plainValue = (item, v) => (item.edit || item.copy || typeof v !== 'string' ? v : v.split('Novo lead').map(plain).join('Novo lead'))

export const originText = (o) => {
  const published = /^banco \(painel · versão (\d+)/.exec(o)
  if (published) return `versão ${published[1]}, publicada aqui`
  if (/^código/.test(o)) return 'sistema'
  if (/^(env|servidor)\b/.test(o)) return 'ajuste do servidor'
  if (/^banco/.test(o)) return 'dados guardados'
  if (/^(gerad[oa]|campos?)\b/.test(o)) return 'outros campos desta tela'
  return plain(o)
}

export const sameValue = (a, b) => {
  if (a === b) return true
  if ((a && typeof a === 'object') || (b && typeof b === 'object')) return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  if ((a == null || a === '') && (b == null || b === '')) return true
  return String(a ?? '').replace(/\r\n/g, '\n') === String(b ?? '').replace(/\r\n/g, '\n')
}

export function displayValue(edit, v) {
  if (edit?.type === 'bool') return v ? 'Ligado' : 'Desligado'
  if (STRUCTURED.includes(edit?.type)) return `${Array.isArray(v) ? v.length : 0} itens`
  if (v == null || v === '') return edit?.type === 'moneyOrEmpty' ? 'Desligado (vazio)' : 'Vazio'
  if (edit?.type === 'enum') return (edit.options || []).find((o) => o.value === v)?.label || String(v)
  if (edit?.type === 'hour') return `${String(v).padStart(2, '0')}h`
  if (edit?.type === 'money' || edit?.type === 'moneyOrEmpty') return Number.isFinite(Number(v)) ? `R$ ${Number(v).toLocaleString('pt-BR')}` : String(v)
  return String(v)
}

/** Texto de leitura de qualquer campo, para comparar antes e depois. */
export function asText(edit, v) {
  if (typeof v === 'string') return v
  if (edit?.type === 'list' || edit?.type === 'phones') return (Array.isArray(v) ? v : []).join('\n')
  if (edit?.type === 'touches') {
    return (Array.isArray(v) ? v : []).map((t, i) => `Mensagem ${i + 1}, depois de ${String(t.horas).replace('.', ',')} h: ${t.angulo}${t.ativo === false ? ' (desligada)' : ''}`).join('\n')
  }
  if (edit?.type === 'rules') return rulesAsText(v)
  if (edit?.type === 'offers') return offersAsText(v)
  if (edit?.type === 'campaigns') return campaignsAsText(v)
  return displayValue(edit, v)
}

export function apiMessage(err, fallback) {
  // Falha do servidor (5xx) vem com texto interno: mostra a frase da tela.
  if (err?.response?.status >= 500) return fallback
  const d = err?.response?.data
  if (d?.errors?.length) return d.errors.join('. ')
  return d?.message || fallback
}

export const hasKey = (obj, key) => Object.prototype.hasOwnProperty.call(obj || {}, key)
/** O campo está igual nos dois rascunhos (o da tela e o salvo)? */
export const sameDraftValue = (a, b, key) => hasKey(a, key) === hasKey(b, key) && (!hasKey(a, key) || sameValue(a[key], b[key]))
