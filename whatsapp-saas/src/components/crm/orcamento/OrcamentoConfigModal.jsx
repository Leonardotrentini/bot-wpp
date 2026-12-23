import { useState } from 'react'
import { ImagePlus, Trash2 } from 'lucide-react'
import { Modal } from '../../common/Modal.jsx'
import { Button } from '../../common/Button.jsx'
import { useToast } from '../../../contexts/ToastContext.jsx'
import { saveOrcamentoConfig } from '../../../services/api.js'
import { imagemParaDataUrl } from '../../../lib/orcamento.js'
import { Campo, areaClass, inputClass } from './campos.jsx'

/** Logo, cor e dados da empresa que saem em todos os orçamentos. Montar só quando aberto. */
export function OrcamentoConfigModal({ config, onClose, onSaved }) {
  const toast = useToast()
  const [form, setForm] = useState(() => ({ ...config }))
  const [saving, setSaving] = useState(false)
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))

  const escolherLogo = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    try {
      const logo = await imagemParaDataUrl(file, { max: 700, formato: 'png' })
      setForm((f) => ({ ...f, logo }))
    } catch (err) {
      toast.error(err.message)
    }
  }

  const salvar = async () => {
    const validadeDias = Number(form.validadeDias)
    if (!Number.isInteger(validadeDias) || validadeDias < 1 || validadeDias > 365) {
      toast.error('A validade precisa ser de 1 a 365 dias.')
      return
    }
    setSaving(true)
    try {
      const { data } = await saveOrcamentoConfig({ ...form, validadeDias })
      toast.success('Dados do orçamento salvos.')
      onSaved?.(data.config)
      onClose()
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Falha ao salvar os dados.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      isOpen
      onClose={onClose}
      dismissible={!saving}
      title="Logo e dados da empresa"
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button onClick={salvar} loading={saving}>
            {saving ? 'Salvando' : 'Salvar'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex h-24 w-48 items-center justify-center rounded-xl border border-line bg-[#fff] p-2">
            {form.logo ? (
              <img src={form.logo} alt="Logo da empresa" className="max-h-full max-w-full object-contain" />
            ) : (
              <span className="text-xs text-[#5f6862]">Sem logo</span>
            )}
          </div>
          <div className="space-y-2">
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-line bg-s1 px-3 py-1.5 text-sm text-ink hover:bg-s2">
              <ImagePlus className="h-4 w-4" />
              {form.logo ? 'Trocar logo' : 'Enviar logo'}
              <input type="file" accept="image/*" className="sr-only" onChange={escolherLogo} />
            </label>
            {form.logo ? (
              <button
                type="button"
                onClick={() => setForm((f) => ({ ...f, logo: null }))}
                className="flex items-center gap-1.5 text-xs text-ink2 hover:text-err max-lg:min-h-11 max-lg:text-sm"
              >
                <Trash2 className="h-3.5 w-3.5" /> Remover
              </button>
            ) : (
              <p className="text-xs text-ink3">O papel é branco: prefira a versão escura da logo.</p>
            )}
          </div>
          <Campo label="Cor do documento">
            <input
              type="color"
              value={form.cor}
              onChange={set('cor')}
              className="h-10 w-20 cursor-pointer rounded-lg border border-field bg-s1 p-1"
            />
          </Campo>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Campo label="Nome da empresa">
            <input className={inputClass} maxLength={120} value={form.empresaNome || ''} onChange={set('empresaNome')} />
          </Campo>
          <Campo label="CNPJ ou CPF">
            <input className={inputClass} maxLength={40} value={form.documento || ''} onChange={set('documento')} />
          </Campo>
          <Campo label="Telefone">
            <input className={inputClass} maxLength={40} value={form.telefone || ''} onChange={set('telefone')} />
          </Campo>
          <Campo label="E-mail">
            <input className={inputClass} maxLength={120} value={form.email || ''} onChange={set('email')} />
          </Campo>
          <Campo label="Endereço" className="sm:col-span-2">
            <input className={inputClass} maxLength={240} value={form.endereco || ''} onChange={set('endereco')} />
          </Campo>
        </div>
        <div className="space-y-3 border-t border-line pt-4">
          <p className="text-xs text-ink3">Preenchidos automaticamente em cada orçamento novo:</p>
          <Campo label="Validade (dias)">
            <input
              type="number"
              min="1"
              max="365"
              className={`${inputClass} max-w-32`}
              value={form.validadeDias}
              onChange={set('validadeDias')}
            />
          </Campo>
          <Campo label="Forma de pagamento">
            <textarea
              rows={2}
              maxLength={400}
              className={areaClass}
              placeholder="PIX à vista ou cartão em até 6x"
              value={form.pagamentoPadrao || ''}
              onChange={set('pagamentoPadrao')}
            />
          </Campo>
          <Campo label="Observações">
            <textarea
              rows={3}
              maxLength={1500}
              className={areaClass}
              placeholder="Pedido mínimo, política de troca…"
              value={form.observacaoPadrao || ''}
              onChange={set('observacaoPadrao')}
            />
          </Campo>
        </div>
      </div>
    </Modal>
  )
}
