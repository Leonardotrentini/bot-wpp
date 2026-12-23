import { useMemo, useState } from 'react'
import { CircleAlert, CircleCheck, Send } from 'lucide-react'
import { Button } from '../common/Button.jsx'
import { EmptyState, ErrorState, Notice } from '../common/States.jsx'
import { CutBar } from '../common/Trilho.jsx'
import { SectionTitle } from '../layout/Page.jsx'
import { HistoryRows } from './SendHistory.jsx'
import { RowsSkeleton, SendRow } from './SendRow.jsx'
import { failedGroups, groupsText, plural } from './sendForm.js'

const PAGE = 8

/** Envio saindo agora: quantos grupos já receberam. */
export function SendProgress({ job, stalled, onRetry }) {
  if (!job) return null
  const running = job.status === 'running'
  const bad = !running && (job.status !== 'done' || job.failed > 0)
  const Icon = running ? Send : bad ? CircleAlert : CircleCheck
  const title = running
    ? `Enviando ${job.label || 'mensagem'}`
    : job.status !== 'done'
      ? 'O envio parou'
      : job.failed
        ? `Enviado para ${groupsText(job.sent)}. Falhou em ${job.failed}.`
        : `Enviado para ${groupsText(job.sent)}`
  return (
    <div role="status" className="mb-9 flex items-center gap-4 rounded-xl border border-line bg-s1 px-4 py-3.5">
      <Icon size={20} strokeWidth={1.5} className={`shrink-0 ${bad ? 'text-err' : 'text-go'}`} aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="mb-2 flex items-baseline gap-3">
          <p className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</p>
          <span className="v-num shrink-0 text-sm text-ink2">{job.done ?? job.sent ?? 0} de {groupsText(job.total)}</span>
        </div>
        <CutBar value={job.done ?? job.sent ?? 0} max={job.total} />
        {stalled ? (
          <p className="mt-2 flex items-center gap-2 text-sm text-ink2">
            Sem notícia do envio. Ele pode ter continuado.
            <button type="button" className="font-semibold text-go" onClick={onRetry}>Ver de novo</button>
          </p>
        ) : null}
      </div>
    </div>
  )
}

const byNext = (a, b) => (a.nextRunAt || '9').localeCompare(b.nextRunAt || '9')

export function SendsTab({ sends, cadences, recent, failures, job, busyId, onNew, onEdit, onToggle, onDelete, onSeeFailure, onHistory }) {
  const [visible, setVisible] = useState(PAGE)
  const [showDone, setShowDone] = useState(false)
  const { live, done } = useMemo(() => {
    const all = sends.data || []
    return {
      live: [...all.filter((a) => a.status === 'ativa').sort(byNext), ...all.filter((a) => a.status !== 'ativa' && a.status !== 'concluida')],
      done: all.filter((a) => a.status === 'concluida').sort((a, b) => (b.lastRunAt || '').localeCompare(a.lastRunAt || '')),
    }
  }, [sends.data])
  const paused = new Set((cadences.data || []).filter((c) => c.status === 'pausada').map((c) => c.id))
  const names = Object.fromEntries((cadences.data || []).map((c) => [c.id, c.name]))
  const list = [...live.slice(0, visible), ...(showDone ? done : [])]
  const row = (a, i) => (
    <SendRow
      key={a.id}
      item={a}
      first={i === 0}
      failed={failedGroups(a, failures.data || [])}
      held={paused.has(a.cadenceId)}
      busy={busyId === a.id}
      note={names[a.cadenceId] ? `Sequência ${names[a.cadenceId]}` : null}
      onEdit={onEdit}
      onToggle={onToggle}
      onDelete={onDelete}
      onSeeFailure={onSeeFailure}
    />
  )
  let body
  if (sends.error && !sends.data) body = <ErrorState title="Não deu para carregar os envios" onRetry={sends.reload} />
  else if (!sends.data) body = <RowsSkeleton />
  else if (!live.length && !done.length) {
    body = <EmptyState title="Nenhum envio ainda" action={<Button onClick={onNew}>Novo envio</Button>}>Escreva, escolha os grupos e diga quando.</EmptyState>
  } else {
    body = (
      <>
        {sends.error ? <Notice className="mb-3" action={<Button size="sm" variant="secondary" onClick={sends.reload}>Tentar de novo</Button>}>Não deu para atualizar. Você está vendo a última lista carregada.</Notice> : null}
        {list.length ? <ul className="lg:overflow-hidden lg:rounded-xl lg:border lg:border-line lg:bg-s1">{list.map(row)}</ul> : <p className="border-t border-line py-4 text-sm text-ink2">Nada marcado para sair. Os que já saíram estão em concluídos.</p>}
        <div className="mt-1.5 flex flex-wrap gap-1">
          {live.length > PAGE ? (
            <Button variant="ghost" size="sm" onClick={() => setVisible(visible < live.length ? visible + PAGE : PAGE)}>
              {visible < live.length ? `Ver mais ${Math.min(PAGE, live.length - visible)}` : 'Ver menos'}
            </Button>
          ) : null}
          {done.length ? (
            <Button variant="ghost" size="sm" aria-expanded={showDone} onClick={() => setShowDone((v) => !v)}>
              {showDone ? 'Esconder concluídos' : `Mostrar ${plural(done.length, 'concluído', 'concluídos')}`}
            </Button>
          ) : null}
        </div>
      </>
    )
  }
  return (
    <div className="pt-3">
      {job}
      <section aria-label="Seus envios">
        {sends.data?.length ? <SectionTitle action={<span className="text-xs text-ink3">Horário de São Paulo</span>}>Seus envios</SectionTitle> : null}
        {body}
      </section>
      {recent.data?.items?.length || recent.error ? (
        <section aria-label="Histórico" className="mt-9">
          <SectionTitle action={<Button variant="ghost" size="sm" className="-mr-3" onClick={onHistory}>Ver tudo</Button>}>Histórico</SectionTitle>
          {recent.error && !recent.data ? <ErrorState title="Não deu para carregar o histórico" onRetry={recent.reload} className="!py-6" /> : <HistoryRows items={recent.data.items} />}
        </section>
      ) : recent.data ? (
        <div className="mt-6"><Button variant="ghost" size="sm" onClick={onHistory}>Ver atividade dos grupos</Button></div>
      ) : null}
    </div>
  )
}
