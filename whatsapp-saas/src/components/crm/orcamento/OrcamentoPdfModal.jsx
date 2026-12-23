import { useEffect, useState } from 'react'
import { Download, ExternalLink, Pencil, Send } from 'lucide-react'
import { Modal } from '../../common/Modal.jsx'
import { Button } from '../../common/Button.jsx'
import { Spinner } from '../../common/Spinner.jsx'
import { useToast } from '../../../contexts/ToastContext.jsx'
import { getOrcamentoPdf } from '../../../services/api.js'
import { formatarTelefone, nomeArquivoPdf, numeroOrcamento } from '../../../lib/orcamento.js'
import { enviarOrcamento, mensagemPadrao } from './enviarOrcamento.js'
import { Campo, areaClass } from './campos.jsx'

/** Mostra o PDF pronto e envia pelo WhatsApp da conversa. Montar só quando aberto. */
export function OrcamentoPdfModal({ orcamento, onClose, onEdit, onChanged }) {
  const toast = useToast()
  const [pdf, setPdf] = useState(null)
  const [erro, setErro] = useState('')
  const [mensagem, setMensagem] = useState(() => mensagemPadrao(orcamento))
  const [enviando, setEnviando] = useState(false)

  useEffect(() => {
    let cancelado = false
    let url = null
    getOrcamentoPdf(orcamento.id)
      .then(({ data }) => {
        if (cancelado) return
        url = URL.createObjectURL(data)
        setPdf({ blob: data, url })
      })
      .catch(() => !cancelado && setErro('Não foi possível gerar o PDF. Feche e tente de novo.'))
    return () => {
      cancelado = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [orcamento.id, orcamento.updatedAt])

  const enviar = async () => {
    setEnviando(true)
    const r = await enviarOrcamento(orcamento, { toast, mensagem, pdf: pdf.blob })
    if (!r) {
      setEnviando(false)
      return
    }
    onChanged?.(r.orcamento, r.contact)
    onClose()
  }

  return (
    <Modal
      isOpen
      onClose={onClose}
      dismissible={!enviando}
      size="xl"
      title={`Orçamento Nº ${numeroOrcamento(orcamento.numero)}`}
      footer={
        <div className="flex w-full flex-wrap justify-end gap-2">
          {onEdit ? (
            <Button variant="ghost" onClick={onEdit} disabled={enviando}>
              <Pencil className="h-4 w-4" /> Editar
            </Button>
          ) : null}
          {pdf ? (
            <a
              href={pdf.url}
              download={nomeArquivoPdf(orcamento)}
              className="inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-line bg-s1 px-3.5 text-sm font-semibold text-ink hover:bg-s2 max-lg:h-11"
            >
              <Download className="h-4 w-4" /> Baixar PDF
            </a>
          ) : null}
          {orcamento.conversationId ? (
            <Button onClick={enviar} loading={enviando} disabled={!pdf}>
              {enviando ? null : <Send size={18} strokeWidth={1.6} aria-hidden />}
              {enviando ? 'Enviando' : 'Enviar no WhatsApp'}
            </Button>
          ) : null}
        </div>
      }
    >
      <div className="space-y-4">
        {erro ? (
          <p role="alert" className="py-10 text-center text-sm text-err">
            {erro}
          </p>
        ) : pdf ? (
          <>
            <iframe
              title="Prévia do orçamento"
              src={`${pdf.url}#toolbar=0&navpanes=0&view=FitH`}
              className="hidden h-[46vh] w-full rounded-xl border border-line bg-[#fff] sm:block"
            />
            <a
              href={pdf.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 text-xs text-go hover:underline"
            >
              <ExternalLink className="h-3.5 w-3.5" /> Abrir PDF em tela cheia
            </a>
          </>
        ) : (
          <div className="flex h-[46vh] items-center justify-center">
            <Spinner />
          </div>
        )}
        {orcamento.conversationId ? (
          <Campo label={`Mensagem para ${[orcamento.contatoNome || orcamento.clienteNome, formatarTelefone(orcamento.contatoTelefone)].filter(Boolean).join(' · ')}`}>
            <textarea
              rows={2}
              maxLength={1000}
              className={areaClass}
              value={mensagem}
              onChange={(e) => setMensagem(e.target.value)}
            />
          </Campo>
        ) : (
          <p className="text-xs text-ink3">
            Este orçamento não está ligado a uma conversa. Baixe o PDF ou edite e escolha um contato do CRM para enviar daqui.
          </p>
        )}
      </div>
    </Modal>
  )
}
