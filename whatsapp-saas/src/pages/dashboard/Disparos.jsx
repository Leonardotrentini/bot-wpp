import { useCallback, useEffect, useState } from 'react'
import { Copy, Loader2, Pause, Play, Plus, UserX, X } from 'lucide-react'
import { Card } from '../../components/common/Card.jsx'
import { Button, IconButton } from '../../components/common/Button.jsx'
import { ConfirmModal, Modal } from '../../components/common/Modal.jsx'
import { EmptyState, ErrorState } from '../../components/common/States.jsx'
import { Page } from '../../components/layout/Page.jsx'
import { useSidebar } from '../../contexts/SidebarContext.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { acaoDisparo, criarDescadastro, desfazerDescadastro, getDescadastros, getDisparos } from '../../services/api.js'
import { brl, erroDe, pct, plural, quando, situacaoDisparo } from '../../lib/disparo.js'
import { NovoDisparo } from '../../components/crm/disparos/NovoDisparo.jsx'
import { DetalheDisparo } from '../../components/crm/disparos/DetalheDisparo.jsx'
import { inputClass } from '../../components/crm/disparos/campos.jsx'

function andamento(d) {
  if (d.status === 'pausado') return d.motivoPausa
  if (d.naFila) return 'Na fila: começa quando o outro disparo deste número terminar.'
  if (d.status === 'agendado') return `Começa ${quando(d.agendadoPara)}`
  if (d.status === 'rodando') return `Próximo envio ${quando(d.proximoEnvioEm)}. Termina por volta de ${quando(d.previsao)}`
  return `${d.status === 'cancelado' ? 'Cancelado' : 'Concluído'} ${quando(d.concluidoEm)}`
}

function Descadastros({ onClose }) {
  const toast = useToast()
  const [lista, setLista] = useState(null)
  const [telefone, setTelefone] = useState('')
  const carregar = useCallback(
    () =>
      getDescadastros()
        .then(({ data }) => setLista(data.descadastros))
        .catch((err) => toast.error(erroDe(err, 'Falha ao carregar.'))),
    [toast],
  )
  useEffect(() => {
    carregar()
  }, [carregar])
  const fazer = async (acao, ok) => {
    try {
      await acao()
      toast.success(ok)
      setTelefone('')
      carregar()
    } catch (err) {
      toast.error(erroDe(err, 'Não foi possível concluir.'))
    }
  }
  return (
    <Modal isOpen onClose={onClose} title="Não enviar disparos">
      <p className="mb-4 text-sm text-ink2">Quem responde SAIR entra aqui sozinho e não recebe disparos de nenhum número da empresa.</p>
      <form
        className="mb-4 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          fazer(() => criarDescadastro(telefone), 'Número bloqueado para disparos.')
        }}
      >
        <input className={inputClass} inputMode="tel" placeholder="Telefone com DDD" aria-label="Telefone com DDD" value={telefone} onChange={(e) => setTelefone(e.target.value)} />
        <Button type="submit" variant="secondary" disabled={!telefone.trim()}>
          Adicionar
        </Button>
      </form>
      {!lista ? (
        <Loader2 className="mx-auto h-5 w-5 animate-spin text-go" />
      ) : (
        <ul className="divide-y divide-line text-sm">
          {lista.map((l) => (
            <li key={l.id} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="truncate text-ink">{l.nome || l.telefone || 'Contato'}</p>
                <p className="text-xs text-ink3">
                  {l.origem === 'manual' ? 'Adicionado à mão' : 'Pediu para sair'} em {quando(l.em)}
                </p>
              </div>
              <Button size="sm" variant="ghost" onClick={() => fazer(() => desfazerDescadastro(l.id), 'Voltou a poder receber.')}>
                Desfazer
              </Button>
            </li>
          ))}
          {!lista.length ? <li className="py-6 text-center text-ink3">Ninguém por enquanto.</li> : null}
        </ul>
      )}
    </Modal>
  )
}

export function Disparos() {
  const { isMobile } = useSidebar()
  const toast = useToast()
  const [dados, setDados] = useState(null)
  const [falhou, setFalhou] = useState('')
  const [novo, setNovo] = useState(null) // { inicial? }
  const [aberto, setAberto] = useState(null)
  const [cancelar, setCancelar] = useState(null)
  const [ocupado, setOcupado] = useState(false)
  const [saidas, setSaidas] = useState(false)
  const [versao, setVersao] = useState(0)

  const carregar = useCallback(
    (silencioso) =>
      getDisparos()
        .then(({ data }) => {
          setDados(data)
          setFalhou('')
        })
        .catch((err) => {
          if (silencioso) return
          setFalhou(erroDe(err, 'Não deu para carregar os disparos'))
        }),
    [],
  )
  const naLista = !novo && !aberto
  useEffect(() => {
    if (!naLista) return undefined
    carregar(false)
    const t = setInterval(() => carregar(true), 10000)
    return () => clearInterval(t)
  }, [carregar, naLista])

  const agir = async (d, acao) => {
    setOcupado(true)
    try {
      await acaoDisparo(d.id, acao)
      setCancelar(null)
      setVersao((v) => v + 1)
    } catch (err) {
      toast.error(erroDe(err, 'Não foi possível concluir.'))
    } finally {
      setOcupado(false)
      carregar(true)
    }
  }

  const cartao = (d, abrir) => {
    const n = d.numeros
    const feitos = n.total - n.pendentes
    const s = situacaoDisparo(d)
    return (
      <Card key={d.id}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 basis-60">
            <div className="flex flex-wrap items-center gap-2">
              {abrir ? (
                <button type="button" onClick={() => setAberto(d.id)} className="truncate text-left font-semibold text-ink hover:text-go max-lg:min-h-11">
                  {d.nome}
                </button>
              ) : (
                <h2 className="truncate v-title text-lg font-semibold text-ink">{d.nome}</h2>
              )}
              <span className={`rounded-md border px-2 py-0.5 text-xs font-medium ${s.classe}`}>{s.label}</span>
            </div>
            <p className={`mt-1 text-sm ${d.status === 'pausado' ? 'text-warn' : 'text-ink3'}`}>{andamento(d)}</p>
            <p className="text-xs text-ink3">Número de {d.remetente}</p>
          </div>
          <div className="flex flex-wrap gap-1">
            {['rodando', 'agendado'].includes(d.status) ? (
              <Button size="sm" variant="ghost" disabled={ocupado} onClick={() => agir(d, 'pausar')}>
                <Pause className="h-4 w-4" /> Pausar
              </Button>
            ) : null}
            {d.status === 'pausado' ? (
              <Button size="sm" variant="outline" disabled={ocupado} onClick={() => agir(d, 'retomar')}>
                <Play className="h-4 w-4" /> Retomar
              </Button>
            ) : null}
            {['rodando', 'agendado', 'pausado'].includes(d.status) ? (
              <Button size="sm" variant="ghost" disabled={ocupado} onClick={() => setCancelar(d)}>
                <X className="h-4 w-4" /> Cancelar
              </Button>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setAberto(null)
                  setNovo({ inicial: d })
                }}
              >
                <Copy className="h-4 w-4" /> Repetir
              </Button>
            )}
          </div>
        </div>
        <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-track" role="progressbar" aria-label="Andamento" aria-valuemin={0} aria-valuemax={n.total} aria-valuenow={feitos}>
          <div className="h-full rounded-full bg-go" style={{ width: `${n.total ? (feitos / n.total) * 100 : 0}%` }} />
        </div>
        <p className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm text-ink2">
          <span>{feitos} de {n.total} processados</span>
          <span>{plural(n.enviados, 'enviada', 'enviadas')}</span>
          <span>{plural(n.entregues, 'entregue', 'entregues')}</span>
          <span className="text-go">{plural(n.respostas, 'resposta', 'respostas')} ({pct(n.respostas, n.enviados)})</span>
          {n.orcamentos ? <span>{plural(n.orcamentos, 'orçamento', 'orçamentos')}</span> : null}
          {n.vendas ? <span className="font-medium text-go">{plural(n.vendas, 'venda', 'vendas')}, {brl(n.receita)}</span> : null}
          {n.saidas ? <span>{plural(n.saidas, 'saiu', 'saíram')}</span> : null}
          {n.falhas ? <span className="text-err">{plural(n.falhas, 'falha', 'falhas')}</span> : null}
          {n.pulados ? <span>{plural(n.pulados, 'pulado', 'pulados')}</span> : null}
        </p>
      </Card>
    )
  }

  const confirmar = (
    <ConfirmModal
      isOpen={Boolean(cancelar)}
      onClose={() => setCancelar(null)}
      onConfirm={() => agir(cancelar, 'cancelar')}
      loading={ocupado}
      title="Cancelar disparo"
      confirmLabel="Cancelar disparo"
      cancelLabel="Voltar"
      message={cancelar ? `${cancelar.numeros.pendentes} contatos deixarão de receber "${cancelar.nome}". Não dá para retomar depois. As mensagens já enviadas continuam.` : ''}
    />
  )

  if (novo) {
    return (
      <Page title={novo.inicial ? 'Repetir disparo' : 'Novo disparo'} back={() => setNovo(null)}>
      <NovoDisparo
        inicial={novo.inicial}
        onCriado={(d) => {
          setNovo(null)
          setAberto(d.id)
        }}
      />
      </Page>
    )
  }
  if (aberto) {
    return (
      <Page title="Disparo" back={() => setAberto(null)}>
        <DetalheDisparo key={`${aberto}-${versao}`} id={aberto} cabecalho={(d) => cartao(d, false)} />
        {confirmar}
      </Page>
    )
  }

  const r = dados?.resumo
  return (
    <Page
      title="Disparos"
      actions={
        <>
          <Button variant="secondary" onClick={() => setSaidas(true)}>
            <UserX size={18} strokeWidth={1.6} aria-hidden /> Não enviar
          </Button>
          {isMobile ? (
            <IconButton icon={Plus} label="Novo disparo" onClick={() => setNovo({})} />
          ) : (
            <Button onClick={() => setNovo({})}>
              <Plus size={18} strokeWidth={1.6} aria-hidden /> Novo disparo
            </Button>
          )}
        </>
      }
    >
    <div className="space-y-5">
      <p className="text-sm text-ink2">Escolha tags ou listas, escreva variações e envie aos poucos pelo WhatsApp.</p>

      {!dados && falhou ? (
        <ErrorState title={falhou} onRetry={() => carregar(false)} />
      ) : !dados ? (
        <div className="flex justify-center py-20">
          <Loader2 className="h-6 w-6 animate-spin text-go" />
        </div>
      ) : !dados.disparos.length ? (
        <EmptyState title="Nenhum disparo ainda" action={<Button onClick={() => setNovo({})}>Novo disparo</Button>}>
          Mande uma mensagem para vários contatos, aos poucos.
        </EmptyState>
      ) : (
        <>
          {r ? (
            <Card className="grid grid-cols-2 gap-5 sm:grid-cols-3 xl:grid-cols-6">
              {[
                ['Enviadas em 30 dias', r.enviados, null],
                ['Entregues', r.entregues, pct(r.entregues, r.enviados)],
                ['Respostas', r.respostas, pct(r.respostas, r.enviados)],
                ['Orçamentos', r.orcamentos, null],
                ['Vendas após o envio', brl(r.receita), r.vendas ? plural(r.vendas, 'venda', 'vendas') : null],
                ['Pediram para sair', r.saidas, pct(r.saidas, r.enviados)],
              ].map(([t, v, p]) => (
                <div key={t}>
                  <p className="text-xs text-ink2">{t}</p>
                  <p className="mt-1 text-xl font-semibold tabular-nums text-ink">
                    {v} {p ? <span className="block text-xs font-normal text-ink3 sm:inline-block">{p}</span> : null}
                  </p>
                </div>
              ))}
            </Card>
          ) : null}
          {dados.disparos.map((d) => cartao(d, true))}
        </>
      )}
      {saidas ? <Descadastros onClose={() => setSaidas(false)} /> : null}
      {confirmar}
    </div>
    </Page>
  )
}
