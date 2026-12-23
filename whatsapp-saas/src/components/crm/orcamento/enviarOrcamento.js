import { getOrcamentoPdf, sendCrmMessage } from '../../../services/api.js'
import { adsText } from '../../chat/adsFeedback.js'
import { blobParaBase64, brl, formatarData, nomeArquivoPdf, numeroOrcamento } from '../../../lib/orcamento.js'

export const mensagemPadrao = (o) =>
  `Olá! Segue o orçamento Nº ${numeroOrcamento(o.numero)}, no total de ${brl(o.total)}, válido até ${formatarData(o.validoAte)}.`

/**
 * Envia o PDF na conversa do cliente. O servidor marca como enviado e aplica a tag
 * só se o WhatsApp confirmar. Devolve { orcamento, contact } ou null se não saiu.
 */
export async function enviarOrcamento(orcamento, { toast, mensagem = mensagemPadrao(orcamento), pdf = null }) {
  let data
  try {
    const blob = pdf || (await getOrcamentoPdf(orcamento.id)).data
    const resp = await sendCrmMessage(orcamento.conversationId, {
      body: mensagem.trim(),
      mediaType: 'document',
      mediaBase64: await blobParaBase64(blob),
      mediaMime: 'application/pdf',
      mediaName: nomeArquivoPdf(orcamento),
      orcamentoId: orcamento.id,
    })
    data = resp.data
  } catch (err) {
    toast.error(err?.response?.data?.message || 'Falha ao enviar o orçamento.')
    return null
  }
  const r = data.orcamentoEnviado
  if (!r?.orcamento) {
    toast.error('O orçamento foi enviado, mas o status não atualizou. Marque como enviado na lista.')
    return { orcamento, contact: null }
  }
  const nome = orcamento.contatoNome || orcamento.clienteNome
  const ads = adsText(r.tracking, { scope: orcamento.contactId })
  if (!r.contact) toast.success(`Orçamento enviado para ${nome}, mas a tag não foi aplicada.`)
  else if (ads && !ads.ok) toast.success(`Orçamento enviado para ${nome} e tag aplicada. Não foi contado nos anúncios: ${ads.detail}`)
  else toast.success(`Orçamento enviado para ${nome}. Tag Orçamento aplicada.`)
  return r
}
