import { useEffect, useRef, useState } from 'react'
import { ImagePlus, Plus, Send, Trash2, X } from 'lucide-react'
import { Modal } from '../../common/Modal.jsx'
import { Button } from '../../common/Button.jsx'
import { Spinner } from '../../common/Spinner.jsx'
import { useToast } from '../../../contexts/ToastContext.jsx'
import { getOrcamento, getOrcamentoConfig, getOrcamentoContatos, saveOrcamento } from '../../../services/api.js'
import {
  brl,
  calcularTotais,
  centesimosParaTexto,
  formatarTelefone,
  imagemParaDataUrl,
  lerCentesimos,
  numeroOrcamento,
} from '../../../lib/orcamento.js'
import { BuscaContato } from './BuscaContato.jsx'
import { enviarOrcamento } from './enviarOrcamento.js'
import { Campo, areaClass, inputClass } from './campos.jsx'

const MAX_ITENS = 60
let seq = 0
const itemVazio = () => ({ key: ++seq, descricao: '', detalhe: '', quantidade: '1', valor: '', foto: null })

const dadosDoContato = (c) => ({
  contactId: c?.id || null,
  conversationId: c?.conversationId || null,
  contatoNome: c?.name || '',
  contatoTelefone: c?.phone || '',
  clienteNome: c?.savedName || c?.name || '',
  clienteTelefone: formatarTelefone(c?.phone),
  clienteDocumento: c?.documento || '',
  clienteEndereco: c?.endereco || '',
})

function formInicial(contact, config) {
  return {
    ...dadosDoContato(contact),
    itens: [itemVazio()],
    descontoTipo: 'valor',
    desconto: '',
    frete: '',
    validadeDias: String(config?.validadeDias || 7),
    pagamento: config?.pagamentoPadrao || '',
    prazoEntrega: '',
    observacao: config?.observacaoPadrao || '',
  }
}

function formDoOrcamento(o) {
  return {
    contactId: o.contactId,
    conversationId: o.conversationId,
    contatoNome: o.contatoNome || '',
    contatoTelefone: o.contatoTelefone || '',
    clienteNome: o.clienteNome,
    clienteTelefone: o.clienteTelefone || '',
    clienteDocumento: o.clienteDocumento || '',
    clienteEndereco: o.clienteEndereco || '',
    itens: o.itens.map((i) => ({
      key: ++seq,
      descricao: i.descricao,
      detalhe: i.detalhe || '',
      quantidade: String(i.quantidade),
      valor: centesimosParaTexto(i.valorUnitario),
      foto: i.foto || null,
    })),
    descontoTipo: o.descontoTipo,
    desconto: centesimosParaTexto(o.descontoEntrada),
    frete: centesimosParaTexto(o.frete),
    validadeDias: String(o.validadeDias),
    pagamento: o.pagamento || '',
    prazoEntrega: o.prazoEntrega || '',
    observacao: o.observacao || '',
  }
}

/**
 * Cria ou edita um orçamento. Montar só quando aberto.
 * `onSent` recebe { orcamento, contact } quando "Salvar e enviar" dá certo.
 * `contact` já vem escolhido quando aberto pela conversa; `duplicar` abre a cópia de `orcamentoId`.
 */
export function OrcamentoEditor({ contact = null, orcamentoId = null, duplicar = false, onClose, onSaved, onSent }) {
  const toast = useToast()
  const [form, setForm] = useState(null)
  const [original, setOriginal] = useState(null)
  const [erro, setErro] = useState('')
  const [saving, setSaving] = useState('') // '' | 'ver' | 'enviar'
  const inicial = useRef({ contact, orcamentoId, duplicar })

  useEffect(() => {
    let cancelado = false
    const { contact: c, orcamentoId: id, duplicar: copia } = inicial.current
    const carregar = async () => {
      try {
        if (id) {
          const { data } = await getOrcamento(id)
          if (cancelado) return
          if (!copia) setOriginal(data.orcamento)
          setForm(formDoOrcamento(data.orcamento))
        } else {
          // Pelo id, o contato vem com a conversa e os dados do último orçamento.
          const [cfg, achado] = await Promise.all([
            getOrcamentoConfig(),
            c?.id ? getOrcamentoContatos({ id: c.id }).catch(() => null) : null,
          ])
          if (!cancelado) setForm(formInicial({ ...c, ...achado?.data?.contatos?.[0] }, cfg.data.config))
        }
      } catch (err) {
        if (!cancelado) setErro(err?.response?.data?.message || 'Não foi possível abrir o orçamento.')
      }
    }
    carregar()
    return () => {
      cancelado = true
    }
  }, [])

  const patch = (p) => setForm((f) => ({ ...f, ...p }))
  const set = (k) => (e) => patch({ [k]: e.target.value })
  const patchItem = (key, p) =>
    setForm((f) => ({ ...f, itens: f.itens.map((i) => (i.key === key ? { ...i, ...p } : i)) }))

  const escolherFoto = async (key, e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    try {
      patchItem(key, { foto: await imagemParaDataUrl(file, { max: 360, formato: 'jpeg' }) })
    } catch (err) {
      toast.error(err.message)
    }
  }

  const itens = (form?.itens || []).map((i) => ({
    descricao: i.descricao.trim(),
    detalhe: i.detalhe.trim(),
    quantidade: Number(i.quantidade),
    valorUnitario: lerCentesimos(i.valor),
    foto: i.foto,
  }))
  const descontoEntrada = lerCentesimos(form?.desconto)
  const frete = lerCentesimos(form?.frete)
  const totais = calcularTotais({ itens, descontoTipo: form?.descontoTipo, descontoEntrada, frete })

  const validar = () => {
    if (!form.clienteNome.trim()) return 'Escolha um contato ou digite o nome do cliente.'
    for (const [n, i] of itens.entries()) {
      if (!i.descricao) return `Preencha a descrição do item ${n + 1}.`
      if (!Number.isInteger(i.quantidade) || i.quantidade < 1) return `Confira a quantidade do item ${n + 1}.`
      if (!Number.isFinite(i.valorUnitario)) return `Confira o valor do item ${n + 1}.`
    }
    if (!Number.isFinite(descontoEntrada)) return 'Confira o desconto.'
    if (!Number.isFinite(frete)) return 'Confira o frete.'
    const dias = Number(form.validadeDias)
    if (!Number.isInteger(dias) || dias < 1 || dias > 365) return 'A validade precisa ser de 1 a 365 dias.'
    if (totais.desconto > totais.subtotal) return 'O desconto não pode ser maior que a soma dos itens.'
    if (totais.total <= 0) return 'O total do orçamento precisa ser maior que zero.'
    return ''
  }

  const salvar = async (acao) => {
    const problema = validar()
    setErro(problema)
    if (problema) return
    setSaving(acao)
    let salvo
    try {
      const { data } = await saveOrcamento(original?.id || null, {
        contactId: form.contactId,
        clienteNome: form.clienteNome,
        clienteTelefone: form.clienteTelefone,
        clienteDocumento: form.clienteDocumento,
        clienteEndereco: form.clienteEndereco,
        itens,
        descontoTipo: form.descontoTipo,
        descontoEntrada,
        frete,
        validadeDias: Number(form.validadeDias),
        pagamento: form.pagamento,
        prazoEntrega: form.prazoEntrega,
        observacao: form.observacao,
      })
      salvo = data.orcamento
    } catch (err) {
      setErro(err?.response?.data?.message || 'Falha ao salvar o orçamento.')
      setSaving('')
      return
    }
    const enviado = acao === 'enviar' && salvo.conversationId ? await enviarOrcamento(salvo, { toast }) : null
    if (enviado) onSent?.(enviado)
    // Não saiu: fica salvo e abre a prévia, de onde dá para tentar de novo.
    else onSaved?.(salvo)
  }

  return (
    <Modal
      isOpen
      onClose={onClose}
      dismissible={!saving}
      size="xl"
      title={original ? `Orçamento Nº ${numeroOrcamento(original.numero)}` : 'Novo orçamento'}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-ink2">
            Total <span className="ml-1 v-num text-lg font-semibold text-ink">{brl(totais.total)}</span>
          </p>
          <div className="flex flex-wrap gap-2 max-lg:w-full max-lg:[&>button]:flex-1">
            <Button variant="ghost" className="max-lg:hidden" onClick={onClose} disabled={Boolean(saving)}>
              Cancelar
            </Button>
            <Button variant={form?.conversationId ? 'secondary' : 'primary'} onClick={() => salvar('ver')} loading={saving === 'ver'} disabled={Boolean(saving) || !form}>
              Salvar e ver PDF
            </Button>
            {form?.conversationId ? (
              <Button onClick={() => salvar('enviar')} loading={saving === 'enviar'} disabled={Boolean(saving)}>
                {saving === 'enviar' ? null : <Send size={18} strokeWidth={1.6} aria-hidden />}
                {saving === 'enviar' ? 'Enviando' : 'Salvar e enviar'}
              </Button>
            ) : null}
          </div>
          {erro ? (
            <p role="alert" className="w-full text-sm text-err">
              {erro}
            </p>
          ) : null}
        </div>
      }
    >
      {!form ? (
        <div className="flex justify-center py-16">
          {erro ? null : <Spinner />}
        </div>
      ) : (
        <div className="space-y-6">
          {original && original.status !== 'rascunho' ? (
            <p className="rounded-xl border border-warn/35 bg-warn-bg px-3 py-2 text-xs text-warn">
              Ao salvar, este orçamento volta para rascunho: o cliente ainda tem a versão anterior.
            </p>
          ) : null}

          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-ink">Cliente</h3>
            {form.contactId ? (
              <div className="flex items-center justify-between gap-3 rounded-lg border border-line bg-sel px-3 py-2 text-sm text-ink">
                <span className="min-w-0 break-words">
                  {form.conversationId
                    ? `Envio para: ${[form.contatoNome, formatarTelefone(form.contatoTelefone)].filter(Boolean).join(' · ')}`
                    : 'Vinculado ao contato do CRM'}
                </span>
                <button
                  type="button"
                  onClick={() => patch({ contactId: null, conversationId: null })}
                  className="flex shrink-0 items-center gap-1 text-xs text-ink2 hover:text-ink"
                >
                  <X className="h-3.5 w-3.5" /> Trocar
                </button>
              </div>
            ) : (
              <>
                <BuscaContato onSelect={(c) => patch(dadosDoContato(c))} />
                <p className="text-xs text-ink3">
                  Sem contato vinculado, dá para baixar o PDF, mas não enviar pelo WhatsApp daqui.
                </p>
              </>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <Campo label="Nome no orçamento">
                <input className={inputClass} maxLength={160} value={form.clienteNome} onChange={set('clienteNome')} />
              </Campo>
              <Campo label="Telefone">
                <input className={inputClass} maxLength={40} value={form.clienteTelefone} onChange={set('clienteTelefone')} />
              </Campo>
              <Campo label="CNPJ ou CPF (opcional)">
                <input className={inputClass} maxLength={40} value={form.clienteDocumento} onChange={set('clienteDocumento')} />
              </Campo>
              <Campo label="Endereço (opcional)">
                <input className={inputClass} maxLength={240} value={form.clienteEndereco} onChange={set('clienteEndereco')} />
              </Campo>
            </div>
          </section>

          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-ink">Peças</h3>
            {form.itens.map((item, n) => (
              <div key={item.key} className="flex gap-3 rounded-xl border border-line bg-s1 p-3">
                <div className="shrink-0">
                  <label
                    title={item.foto ? 'Trocar foto' : 'Adicionar foto'}
                    className="flex h-16 w-16 cursor-pointer items-center justify-center overflow-hidden rounded-lg border border-dashed border-field text-ink3 hover:border-go hover:text-go"
                  >
                    {item.foto ? (
                      <img src={item.foto} alt="" className="h-full w-full object-cover" />
                    ) : (
                      <ImagePlus className="h-5 w-5" />
                    )}
                    <input
                      type="file"
                      accept="image/*"
                      className="sr-only"
                      aria-label={`Foto do item ${n + 1}`}
                      onChange={(e) => escolherFoto(item.key, e)}
                    />
                  </label>
                  {item.foto ? (
                    <button
                      type="button"
                      onClick={() => patchItem(item.key, { foto: null })}
                      className="mt-1 w-16 text-center text-xs text-ink3 hover:text-err"
                    >
                      Remover
                    </button>
                  ) : null}
                </div>
                <div className="grid min-w-0 flex-1 grid-cols-2 gap-2 sm:grid-cols-12">
                  <input
                    className={`${inputClass} col-span-2 sm:col-span-7`}
                    placeholder="Peça ou serviço"
                    aria-label={`Descrição do item ${n + 1}`}
                    maxLength={200}
                    value={item.descricao}
                    onChange={(e) => patchItem(item.key, { descricao: e.target.value })}
                  />
                  <input
                    type="number"
                    min="1"
                    step="1"
                    className={`${inputClass} sm:col-span-2`}
                    placeholder="Qtd."
                    aria-label={`Quantidade do item ${n + 1}`}
                    value={item.quantidade}
                    onChange={(e) => patchItem(item.key, { quantidade: e.target.value })}
                  />
                  <input
                    className={`${inputClass} sm:col-span-3`}
                    inputMode="decimal"
                    placeholder="R$ unitário"
                    aria-label={`Valor unitário do item ${n + 1}`}
                    value={item.valor}
                    onChange={(e) => patchItem(item.key, { valor: e.target.value })}
                  />
                  <input
                    className={`${inputClass} col-span-2 sm:col-span-7`}
                    placeholder="Cor, tamanho, detalhe (opcional)"
                    aria-label={`Detalhe do item ${n + 1}`}
                    maxLength={200}
                    value={item.detalhe}
                    onChange={(e) => patchItem(item.key, { detalhe: e.target.value })}
                  />
                  <p className="col-span-2 self-center text-right text-sm font-medium text-ink2 sm:col-span-5">
                    {brl((itens[n].quantidade || 0) * (itens[n].valorUnitario || 0))}
                  </p>
                </div>
                <button
                  type="button"
                  aria-label={`Remover item ${n + 1}`}
                  disabled={form.itens.length === 1}
                  onClick={() => patch({ itens: form.itens.filter((i) => i.key !== item.key) })}
                  className="self-start rounded-lg p-1.5 text-ink3 hover:bg-s2 hover:text-err disabled:opacity-30"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
            <Button
              variant="outline"
              size="sm"
              disabled={form.itens.length >= MAX_ITENS}
              onClick={() => patch({ itens: [...form.itens, itemVazio()] })}
            >
              <Plus className="h-4 w-4" /> Adicionar peça
            </Button>
          </section>

          <section className="grid gap-3 sm:grid-cols-3">
            <div>
              <span className="mb-1.5 block text-sm font-semibold text-ink">Desconto</span>
              <div className="flex gap-2">
                <input
                  className={inputClass}
                  inputMode="decimal"
                  placeholder="0,00"
                  aria-label="Desconto"
                  value={form.desconto}
                  onChange={set('desconto')}
                />
                <select
                  className={`${inputClass} !w-20`}
                  aria-label="Tipo de desconto"
                  value={form.descontoTipo}
                  onChange={set('descontoTipo')}
                >
                  <option value="valor">R$</option>
                  <option value="percentual">%</option>
                </select>
              </div>
            </div>
            <Campo label="Frete">
              <input className={inputClass} inputMode="decimal" placeholder="0,00" value={form.frete} onChange={set('frete')} />
            </Campo>
            <Campo label="Validade (dias)">
              <input type="number" min="1" max="365" className={inputClass} value={form.validadeDias} onChange={set('validadeDias')} />
            </Campo>
            <Campo label="Forma de pagamento" className="sm:col-span-2">
              <textarea rows={2} maxLength={400} className={areaClass} value={form.pagamento} onChange={set('pagamento')} />
            </Campo>
            <Campo label="Prazo de entrega">
              <input className={inputClass} maxLength={200} placeholder="10 dias úteis" value={form.prazoEntrega} onChange={set('prazoEntrega')} />
            </Campo>
            <Campo label="Observações" className="sm:col-span-3">
              <textarea rows={3} maxLength={1500} className={areaClass} value={form.observacao} onChange={set('observacao')} />
            </Campo>
          </section>
        </div>
      )}
    </Modal>
  )
}
