import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ChevronLeft, ChevronRight, Copy, Eye, ImagePlus, MessageCircle, Pencil, Plus, Search, Send, Settings2, Trash2 } from 'lucide-react'
import { Card } from '../../components/common/Card.jsx'
import { Button, IconButton } from '../../components/common/Button.jsx'
import { Input } from '../../components/common/Input.jsx'
import { Menu } from '../../components/common/Menu.jsx'
import { ConfirmModal, Modal } from '../../components/common/Modal.jsx'
import { Select } from '../../components/common/Select.jsx'
import { ListSkeleton } from '../../components/common/Skeleton.jsx'
import { EmptyState, ErrorState, NoResults, Notice } from '../../components/common/States.jsx'
import { Page } from '../../components/layout/Page.jsx'
import { useSidebar } from '../../contexts/SidebarContext.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { deleteOrcamento, getOrcamentoConfig, getOrcamentos, setOrcamentoStatus } from '../../services/api.js'
import { STATUS_ORCAMENTO, brl, estaVencido, formatarData, formatarTelefone, numeroOrcamento } from '../../lib/orcamento.js'
import { OrcamentoEditor } from '../../components/crm/orcamento/OrcamentoEditor.jsx'
import { OrcamentoPdfModal } from '../../components/crm/orcamento/OrcamentoPdfModal.jsx'
import { OrcamentoConfigModal } from '../../components/crm/orcamento/OrcamentoConfigModal.jsx'
import { enviarOrcamento } from '../../components/crm/orcamento/enviarOrcamento.js'

export function Orcamentos() {
  const toast = useToast()
  const navigate = useNavigate()
  const { isMobile } = useSidebar()
  const [falhou, setFalhou] = useState(false)
  const [lista, setLista] = useState({ orcamentos: [], total: 0, pages: 1 })
  const [loading, setLoading] = useState(true)
  const [q, setQ] = useState('')
  const [filtro, setFiltro] = useState({ q: '', status: '', page: 1 })
  const [config, setConfig] = useState(null)
  const [podeEditar, setPodeEditar] = useState(false)
  const [configAberta, setConfigAberta] = useState(false)
  const [editor, setEditor] = useState(null) // { id?, duplicar? }
  const [pdf, setPdf] = useState(null)
  const [enviar, setEnviar] = useState(null)
  const [enviando, setEnviando] = useState(false)
  const [excluir, setExcluir] = useState(null)
  const [excluindo, setExcluindo] = useState(false)

  useEffect(() => {
    const t = setTimeout(() => {
      const termo = q.trim()
      setFiltro((f) => (f.q === termo ? f : { ...f, q: termo, page: 1 }))
    }, 350)
    return () => clearTimeout(t)
  }, [q])

  useEffect(() => {
    getOrcamentoConfig()
      .then(({ data }) => {
        setConfig(data.config)
        setPodeEditar(data.podeEditar)
      })
      .catch(() => {})
  }, [])

  const carregar = useCallback(
    async (cancelado = () => false) => {
      setLoading(true)
      try {
        const { data } = await getOrcamentos({
          q: filtro.q || undefined,
          status: filtro.status || undefined,
          page: filtro.page,
        })
        if (cancelado()) return
        setLista(data)
        setFalhou(false)
      } catch (err) {
        if (cancelado()) return
        setFalhou(true)
        toast.error(err?.response?.data?.message || 'Falha ao carregar os orçamentos.')
      } finally {
        if (!cancelado()) setLoading(false)
      }
    },
    [filtro, toast],
  )

  useEffect(() => {
    let fora = false
    carregar(() => fora)
    return () => {
      fora = true
    }
  }, [carregar])

  const mudarStatus = async (o, status) => {
    try {
      const { data } = await setOrcamentoStatus(o.id, status)
      setLista((l) => ({ ...l, orcamentos: l.orcamentos.map((x) => (x.id === o.id ? { ...x, ...data.orcamento } : x)) }))
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Falha ao mudar o status.')
    }
  }

  const confirmarEnvio = async () => {
    setEnviando(true)
    const r = await enviarOrcamento(enviar, { toast })
    setEnviando(false)
    if (!r) return
    setEnviar(null)
    carregar()
  }

  const confirmarExclusao = async () => {
    setExcluindo(true)
    try {
      await deleteOrcamento(excluir.id)
      toast.success('Orçamento excluído.')
      setExcluir(null)
      carregar()
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Falha ao excluir.')
    } finally {
      setExcluindo(false)
    }
  }

  const filtrado = Boolean(filtro.q || filtro.status)

  const opcoes = (o) => [
    { label: 'Ver PDF', icon: Eye, onSelect: () => setPdf(o) },
    { label: 'Editar', icon: Pencil, onSelect: () => setEditor({ id: o.id }) },
    { label: 'Duplicar', icon: Copy, onSelect: () => setEditor({ id: o.id, duplicar: true }) },
    o.conversationId && {
      label: 'Abrir conversa',
      icon: MessageCircle,
      onSelect: () => navigate(`/dashboard/chat?c=${encodeURIComponent(o.conversationId)}`),
    },
    { divider: true },
    { label: 'Excluir', icon: Trash2, danger: true, onSelect: () => setExcluir(o) },
  ]

  return (
    <Page
      title="Orçamentos"
      actions={
        <>
          {podeEditar && config ? (
            isMobile ? (
              <IconButton icon={Settings2} label="Logo e dados da empresa" onClick={() => setConfigAberta(true)} />
            ) : (
              <Button variant="secondary" onClick={() => setConfigAberta(true)}>
                <Settings2 size={18} strokeWidth={1.6} aria-hidden /> Logo e dados da empresa
              </Button>
            )
          ) : null}
          {isMobile ? (
            <IconButton icon={Plus} label="Novo orçamento" onClick={() => setEditor({})} />
          ) : (
            <Button onClick={() => setEditor({})}>
              <Plus size={18} strokeWidth={1.6} aria-hidden /> Novo orçamento
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-5">
        <p className="text-sm text-ink2">Monte o orçamento, gere o PDF com a sua logo e envie pelo WhatsApp.</p>

        {podeEditar && config && !config.logo ? (
          <Notice
            tone="info"
            icon={ImagePlus}
            action={
              <Button size="sm" variant="secondary" onClick={() => setConfigAberta(true)}>
                Adicionar logo
              </Button>
            }
          >
            A logo da sua empresa aparece no topo do PDF.
          </Notice>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <div className="min-w-56 flex-1">
            <Input
              icon={Search}
              placeholder="Buscar por cliente, telefone ou número"
              aria-label="Buscar orçamento"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
          <Select
            className="w-44 max-lg:w-full"
            aria-label="Filtrar por status"
            value={filtro.status}
            onChange={(e) => setFiltro((f) => ({ ...f, status: e.target.value, page: 1 }))}
          >
            <option value="">Todos os status</option>
            {Object.entries(STATUS_ORCAMENTO).map(([id, s]) => (
              <option key={id} value={id}>
                {s.label}
              </option>
            ))}
          </Select>
        </div>

        {loading && !lista.orcamentos.length ? (
          <ListSkeleton rows={4} />
        ) : falhou && !lista.orcamentos.length ? (
          <ErrorState title="Não deu para carregar os orçamentos" onRetry={() => carregar()} />
        ) : !lista.orcamentos.length ? (
          filtrado ? (
            <NoResults
              onClear={() => {
                setQ('')
                setFiltro({ q: '', status: '', page: 1 })
              }}
            />
          ) : (
            <EmptyState title="Nenhum orçamento ainda" action={<Button onClick={() => setEditor({})}>Novo orçamento</Button>}>
              Escolha o cliente, coloque as peças e envie o PDF pelo WhatsApp.
            </EmptyState>
          )
        ) : (
          <Card padding={false}>
            <ul className={`divide-y divide-line ${loading ? 'opacity-60' : ''}`}>
              {lista.orcamentos.map((o) => (
                <li key={o.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                  <button type="button" onClick={() => setPdf(o)} className="min-w-0 flex-1 basis-44 text-left">
                    <span className="block truncate text-sm font-semibold text-ink">{o.clienteNome}</span>
                    <span className="v-num block truncate text-xs text-ink3">
                      Nº {numeroOrcamento(o.numero)} · {formatarData(o.emitidoEm)}
                      {o.vendedorNome ? ` · ${o.vendedorNome}` : ''}
                    </span>
                  </button>
                  <div className="v-num text-right">
                    <p className="text-sm font-semibold text-ink">{brl(o.total)}</p>
                    <p className={`text-xs ${estaVencido(o) ? 'text-warn' : 'text-ink3'}`}>
                      {estaVencido(o) ? 'Venceu em' : 'Válido até'} {formatarData(o.validoAte)}
                    </p>
                  </div>
                  <div className="flex items-center gap-1 max-lg:w-full">
                    <Select
                      className="w-32 max-lg:flex-1"
                      aria-label={`Status do orçamento ${numeroOrcamento(o.numero)}`}
                      value={o.status}
                      onChange={(e) => mudarStatus(o, e.target.value)}
                      triggerClassName={STATUS_ORCAMENTO[o.status]?.classe || ''}
                    >
                      {Object.entries(STATUS_ORCAMENTO).map(([id, s]) => (
                        <option key={id} value={id}>
                          {s.label}
                        </option>
                      ))}
                    </Select>
                    {o.conversationId ? (
                      <Button className="ml-1" variant={o.enviadoEm ? 'secondary' : 'primary'} onClick={() => setEnviar(o)}>
                        <Send size={16} strokeWidth={1.6} aria-hidden /> {o.enviadoEm ? 'Reenviar' : 'Enviar'}
                      </Button>
                    ) : null}
                    <Menu label={`Opções do orçamento ${numeroOrcamento(o.numero)}`} title={o.clienteNome} items={opcoes(o)} />
                  </div>
                </li>
              ))}
            </ul>
          </Card>
        )}

        {lista.pages > 1 ? (
          <div className="v-num flex items-center justify-end gap-1 text-sm text-ink2">
            <IconButton
              icon={ChevronLeft}
              label="Página anterior"
              disabled={filtro.page <= 1}
              onClick={() => setFiltro((f) => ({ ...f, page: f.page - 1 }))}
            />
            {filtro.page} de {lista.pages}
            <IconButton
              icon={ChevronRight}
              label="Próxima página"
              disabled={filtro.page >= lista.pages}
              onClick={() => setFiltro((f) => ({ ...f, page: f.page + 1 }))}
            />
          </div>
        ) : null}
      </div>

      {configAberta ? (
        <OrcamentoConfigModal config={config} onClose={() => setConfigAberta(false)} onSaved={setConfig} />
      ) : null}
      {editor ? (
        <OrcamentoEditor
          orcamentoId={editor.id}
          duplicar={editor.duplicar}
          onConfig={setConfig}
          onClose={() => setEditor(null)}
          onSaved={(o) => {
            setEditor(null)
            setPdf(o)
            carregar()
          }}
          onSent={() => {
            setEditor(null)
            carregar()
          }}
        />
      ) : null}
      {pdf ? (
        <OrcamentoPdfModal
          orcamento={pdf}
          onClose={() => setPdf(null)}
          onEdit={() => {
            setEditor({ id: pdf.id })
            setPdf(null)
          }}
          onChanged={() => carregar()}
        />
      ) : null}
      <Modal
        isOpen={Boolean(enviar)}
        onClose={() => setEnviar(null)}
        dismissible={!enviando}
        size="sm"
        title="Enviar no WhatsApp"
        footer={
          <>
            <Button variant="ghost" onClick={() => setEnviar(null)} disabled={enviando}>
              Cancelar
            </Button>
            <Button onClick={confirmarEnvio} loading={enviando}>
              {enviando ? null : <Send size={18} strokeWidth={1.6} aria-hidden />}
              {enviando ? 'Enviando' : 'Enviar agora'}
            </Button>
          </>
        }
      >
        {enviar ? (
          <div className="space-y-2 text-sm text-ink2">
            <p>
              O PDF do orçamento Nº {numeroOrcamento(enviar.numero)}, de {brl(enviar.total)}, vai para{' '}
              <strong className="text-ink">{enviar.contatoNome || enviar.clienteNome}</strong>
              {enviar.contatoTelefone ? ` · ${formatarTelefone(enviar.contatoTelefone)}` : ''}.
            </p>
            {enviar.enviadoEm ? (
              <p className="text-warn">Já foi enviado em {formatarData(enviar.enviadoEm)}.</p>
            ) : null}
            {estaVencido(enviar) ? (
              <p className="text-warn">A validade já passou. Edite e salve para renovar.</p>
            ) : null}
          </div>
        ) : null}
      </Modal>
      <ConfirmModal
        isOpen={Boolean(excluir)}
        onClose={() => setExcluir(null)}
        onConfirm={confirmarExclusao}
        loading={excluindo}
        title="Excluir orçamento"
        confirmLabel="Excluir"
        message={
          excluir ? `O orçamento Nº ${numeroOrcamento(excluir.numero)} de ${excluir.clienteNome} será apagado de vez.` : ''
        }
      />
    </Page>
  )
}
