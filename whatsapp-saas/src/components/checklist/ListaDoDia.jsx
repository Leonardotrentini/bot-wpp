import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Check, Flame, MessageCircle, RotateCcw, X } from 'lucide-react'
import { Badge } from '../common/Badge.jsx'
import { Button, IconButton } from '../common/Button.jsx'
import { Card } from '../common/Card.jsx'
import { EmptyState, Notice } from '../common/States.jsx'
import { Barra } from '../metas/Pecas.jsx'
import { numero } from '../../lib/metas.js'

const GRUPOS = [
  { prioridade: 1, titulo: 'Urgente', texto: 'Comece por aqui', cor: 'bg-err' },
  { prioridade: 2, titulo: 'Importante', texto: 'Dinheiro na mesa', cor: 'bg-warn' },
  { prioridade: 3, titulo: 'Se der tempo', texto: 'Mantém a carteira viva', cor: 'bg-info' },
]

function Tarefa({ item, leitura, ocupado, aoMudar }) {
  const aberta = item.status === 'aberto'
  return (
    <li className={`flex items-start gap-3 border-t border-line px-4 py-3 first:border-t-0 ${aberta ? '' : 'opacity-60'}`}>
      {leitura || !aberta ? (
        <span className={`mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full border ${item.status === 'feito' ? 'border-go bg-sel text-go' : 'border-field text-ink3'}`} role="img" aria-label={{ aberto: 'Em aberto', feito: 'Feita', dispensado: 'Dispensada' }[item.status]}>
          {item.status === 'feito' ? <Check size={15} strokeWidth={2.4} aria-hidden /> : item.status === 'dispensado' ? <X size={14} aria-hidden /> : null}
        </span>
      ) : (
        <button
          type="button"
          disabled={ocupado}
          onClick={() => aoMudar(item, 'feito')}
          aria-label={`Marcar como feita: ${item.titulo}, ${item.nome}`}
          title="Marcar como feita"
          className="relative mt-0.5 h-6 w-6 shrink-0 rounded-full border-[1.5px] border-field transition-colors after:absolute after:-inset-2.5 hover:border-go hover:bg-sel disabled:opacity-45"
        />
      )}
      <div className="min-w-0 flex-1">
        <p className="text-sm text-ink max-lg:text-[15px]">
          <span className={`font-semibold ${item.status === 'feito' ? 'line-through' : ''}`}>{item.titulo}</span>
          <span className="text-ink2"> · {item.nome}</span>
        </p>
        {item.situacao ? <Badge className="mt-1">{item.situacao}</Badge> : null}
        <p className="mt-0.5 text-xs text-ink3">{item.detalhe}</p>
        {aberta && item.ultima ? <p className="mt-1 truncate text-sm text-ink2">“{item.ultima}”</p> : null}
        {aberta && !leitura ? (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {item.conversationId ? (
              <Link to={`/dashboard/chat?c=${encodeURIComponent(item.conversationId)}`} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-s1 px-3 text-sm font-semibold text-ink hover:bg-s2 max-lg:h-10">
                <MessageCircle size={16} strokeWidth={1.6} aria-hidden /> Abrir conversa
              </Link>
            ) : null}
            <Button size="sm" variant="ghost" disabled={ocupado} onClick={() => aoMudar(item, 'dispensar')}>Não precisa</Button>
          </div>
        ) : null}
        {item.origem === 'manual' ? <p className="mt-1 text-xs text-ink3">{item.status === 'feito' ? 'Marcada à mão' : 'Dispensada'}</p> : null}
      </div>
      <span className="flex shrink-0 items-center gap-1">
        <span className={`v-num whitespace-nowrap text-sm font-semibold ${item.status === 'feito' ? 'text-go' : 'text-ink3'}`}>+{item.status === 'feito' ? item.pontosGanhos : item.status === 'dispensado' ? 0 : item.pontos}</span>
        {!leitura && item.origem === 'manual' ? <IconButton icon={RotateCcw} size={16} label={`Desfazer: ${item.titulo}, ${item.nome}`} disabled={ocupado} onClick={() => aoMudar(item, 'reabrir')} /> : null}
      </span>
    </li>
  )
}

export function ListaDoDia({ dados, leitura = false, aoMudar }) {
  const [ocupado, setOcupado] = useState(false)
  const { lista, sequencia } = dados
  if (!lista && dados.preparando) return <EmptyState title="Preparando a sua lista">A IA está lendo as suas conversas. Leva cerca de 1 minuto, e a lista aparece aqui sozinha.</EmptyState>
  if (!lista) return <EmptyState title="A lista de hoje sai às 7h">O CRM é conferido toda manhã, e as tarefas aparecem aqui em ordem de prioridade.</EmptyState>
  if (!lista.itens.length) return <EmptyState done title="Nada pendente hoje">Ninguém esperando resposta, nenhum orçamento parado e nenhum lembrete para hoje.</EmptyState>

  const resolvidas = lista.itens.filter((i) => i.status !== 'aberto').length
  const feitas = lista.itens.filter((i) => i.status === 'feito').length
  const mudar = async (item, acao) => {
    setOcupado(true)
    await aoMudar(item, acao)
    setOcupado(false)
  }

  return (
    <div className="max-w-3xl space-y-5">
      <Card>
        <div className="mb-3 flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
          <div>
            <p className="v-num text-2xl font-semibold text-ink">
              {feitas} <span className="text-base font-medium text-ink3">de {lista.itens.length} feitas</span>
            </p>
          </div>
          <div className="flex items-center gap-2">
            {sequencia > 0 ? (
              <Badge variant="warning"><Flame size={14} aria-hidden /> {sequencia} {sequencia === 1 ? 'dia fechado' : 'dias seguidos'}</Badge>
            ) : null}
            <Badge variant="success">{numero(lista.pontos)} pontos hoje</Badge>
          </div>
        </div>
        {lista.analisadas > 0 ? <p className="mb-3 text-sm text-ink2">A IA leu {numero(lista.analisadas)} {lista.analisadas === 1 ? 'conversa sua' : 'conversas suas'} e separou o que fazer hoje. Ela pode errar: confira a conversa antes de responder.</p> : null}
        <Barra valor={(resolvidas / lista.itens.length) * 100} />
        <p className="mt-3 text-xs text-ink3">
          {lista.fechada
            ? `Lista fechada! Bônus de ${lista.bonus} pontos já somado.`
            : 'Respondeu? A tarefa fecha sozinha em até 2 minutos. Marcada à mão vale metade dos pontos, menos calls e lembretes, que valem tudo.'}
        </p>
      </Card>
      {GRUPOS.map((g) => {
        const itens = lista.itens.filter((i) => i.prioridade === g.prioridade).sort((a, b) => (a.status !== 'aberto') - (b.status !== 'aberto'))
        if (!itens.length) return null
        return (
          <section key={g.prioridade} aria-label={g.titulo}>
            <h2 className="mb-2 flex items-center gap-2 text-base font-semibold text-ink">
              <i className={`h-2 w-2 rounded-full ${g.cor}`} aria-hidden /> {g.titulo}
              <span className="text-xs font-normal text-ink3">{g.texto}</span>
              <span className="v-num ml-auto text-xs font-normal text-ink3">{itens.filter((i) => i.status !== 'aberto').length}/{itens.length}</span>
            </h2>
            <Card padding={false}>
              <ul>{itens.map((i) => <Tarefa key={i.id} item={i} leitura={leitura} ocupado={ocupado} aoMudar={mudar} />)}</ul>
            </Card>
          </section>
        )
      })}
      {lista.sobraram > 0 ? (
        <Notice tone="info">{lista.sobraram === 1 ? 'Mais 1 tarefa ficou' : `Mais ${lista.sobraram} tarefas ficaram`} de fora para a lista caber no dia. O que continuar pendente concorre à lista de amanhã.</Notice>
      ) : null}
    </div>
  )
}
