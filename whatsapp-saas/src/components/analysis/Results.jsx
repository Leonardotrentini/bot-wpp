import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Check, ChevronDown, Download, MessageCircle, X } from 'lucide-react'
import { IconButton } from '../common/Button.jsx'
import { EmptyState, NoResults } from '../common/States.jsx'
import { Select } from '../common/Select.jsx'
import { CutBar } from '../common/Trilho.jsx'
import { UserAvatar } from '../common/UserAvatar.jsx'
import { Fold } from '../integrations/ui.jsx'

const note = (n) => (n == null ? 'Sem nota' : `${Number(n).toFixed(1).replace('.', ',')} de 5`)
const chats = (n) => `${n} ${n === 1 ? 'conversa' : 'conversas'}`

function Score({ value, className = '' }) {
  return (
    <span className={`block w-24 shrink-0 ${className}`}>
      <span className="v-num block text-sm font-semibold">{note(value)}</span>
      {value == null ? null : <CutBar value={Number(value)} max={5} className="mt-1.5 h-[3px]" />}
    </span>
  )
}

/** Onde a equipe erra, e cada vendedor. */
export function Summary({ summaries, onDownload, downloading }) {
  const sellers = summaries?.sellers || []
  const issues = summaries?.orgTopIssues || []
  const max = Math.max(1, ...issues.map((i) => i.count))
  if (!sellers.length && !issues.length && !summaries?.narrative) return <EmptyState title="O resumo não ficou pronto.">Veja as conversas que já foram lidas.</EmptyState>
  return (
    <div className="space-y-9">
      <div className="grid grid-cols-2 gap-x-12 gap-y-9 max-lg:grid-cols-1">
        {summaries?.narrative ? (
          <section>
            <h3 className="text-base font-semibold">Onde a equipe pode melhorar</h3>
            <p className="mt-2 max-w-[68ch] whitespace-pre-line text-sm leading-[21px] text-ink2 max-lg:text-[15px]">{summaries.narrative}</p>
          </section>
        ) : null}
        {issues.length ? (
          <section>
            <h3 className="text-base font-semibold">O que mais falta</h3>
            <ul className="mt-3 space-y-3.5">
              {issues.map((i) => (
                <li key={i.criterionId}>
                  <p className="mb-1.5 flex gap-3 text-sm"><span className="min-w-0 flex-1">{i.label}</span><span className="v-num text-ink2">{chats(i.count)}</span></p>
                  <CutBar value={i.count} max={max} />
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
      {sellers.length ? (
        <section>
          <h3 className="mb-2 text-base font-semibold">Vendedores</h3>
          <ul className="border-t border-line">
            {sellers.map((s) => (
              <li key={s.userId} className="flex items-center gap-4 border-b border-line py-3.5 max-sm:flex-wrap">
                <UserAvatar name={s.sellerName} size="sm" />
                <div className="min-w-0 flex-1 basis-40">
                  <p className="truncate text-sm font-semibold max-lg:text-[15px]">{s.sellerName}</p>
                  <p className="v-num text-sm text-ink2">{chats(s.conversationCount)}</p>
                </div>
                <p className="min-w-0 flex-[2] text-sm text-ink2 max-sm:order-last max-sm:basis-full">
                  {s.topFailureAreas?.length ? s.topFailureAreas.slice(0, 4).map((f) => `${f.label} (${f.count})`).join(', ') : 'Nenhuma falha repetida'}
                </p>
                <Score value={s.overallAvg} />
                <IconButton icon={Download} label={`Baixar relatório de ${s.sellerName}`} disabled={Boolean(downloading)} onClick={() => onDownload(s)} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  )
}

function Part({ title, children }) {
  return (
    <div>
      <p className="font-semibold text-ink">{title}</p>
      <div className="mt-0.5 text-ink2">{children}</div>
    </div>
  )
}
const Quote = ({ good, children }) => {
  const Icon = good ? Check : X
  return (
    <p className="mt-1.5 flex gap-2 text-ink2">
      <Icon size={16} strokeWidth={1.8} className={`mt-0.5 shrink-0 ${good ? 'text-go' : 'text-err'}`} role="img" aria-label={good ? 'Foi bem' : 'Pode melhorar'} />
      <span>“{children}”</span>
    </p>
  )
}

function Details({ r, criteria }) {
  const scored = criteria.filter((c) => r.scores?.[c.id] != null)
  return (
    <div className="v-in max-w-[760px] space-y-4 pb-6 text-sm leading-[21px]">
      {r.resumoGeral?.acaoPrioritaria ? <Part title="O que fazer agora">{r.resumoGeral.acaoPrioritaria}</Part> : null}
      {r.resumoGeral?.momentoCritico ? <Part title="Momento decisivo">{r.resumoGeral.momentoCritico}</Part> : null}
      {r.summary ? <Part title="Resumo">{r.summary}</Part> : null}
      <Link to={`/dashboard/chat?c=${encodeURIComponent(r.conversationId)}`} className="inline-flex min-h-9 items-center gap-2 font-semibold text-go hover:underline max-lg:min-h-11">
        <MessageCircle size={18} strokeWidth={1.6} aria-hidden /> Abrir conversa
      </Link>
      {r.strengths?.length ? <Part title="Foi bem"><ul className="list-disc pl-5">{r.strengths.map((w) => <li key={w}>{w}</li>)}</ul></Part> : null}
      {r.weaknesses?.length ? <Part title="Pode melhorar"><ul className="list-disc pl-5">{r.weaknesses.map((w) => <li key={w}>{w}</li>)}</ul></Part> : null}
      <div>
        {scored.length ? (
          <Fold title="Notas por critério">
            <ul className="divide-y divide-line">
              {scored.map((c) => <li key={c.id} className="flex items-center gap-4 py-2"><span className="flex-1">{c.label}</span><Score value={r.scores[c.id]} /></li>)}
            </ul>
          </Fold>
        ) : null}
        {r.failures?.length ? (
          <Fold title="Análise de cada critério">
            <ul className="space-y-5">
              {r.failures.map((f, i) => (
                <li key={`${f.criterionId}-${i}`}>
                  <p className="flex gap-4 font-semibold"><span className="flex-1">{f.criterionName || f.criterionId}</span>{f.nota != null ? <span className="v-num font-normal text-ink2">{note(f.nota)}</span> : null}</p>
                  {f.issue ? <p className="text-ink2">{f.issue}</p> : null}
                  {f.positiveQuote ? <Quote good>{f.positiveQuote}</Quote> : null}
                  {f.quote ? <Quote>{f.quote}</Quote> : null}
                  {f.suggestion ? <p className="mt-1.5"><b className="font-semibold">Sugestão:</b> <span className="text-ink2">{f.suggestion}</span></p> : null}
                </li>
              ))}
            </ul>
          </Fold>
        ) : null}
      </div>
    </div>
  )
}

/** Cada conversa lida, com a nota e o que fazer. */
export function Conversations({ results, criteria, nameOf }) {
  const [open, setOpen] = useState(null)
  const [seller, setSeller] = useState('')
  const sellers = [...new Set(results.map((r) => r.userId))]
  const rows = seller ? results.filter((r) => r.userId === seller) : results
  if (!results.length) return <EmptyState title="Nenhuma conversa foi lida." />
  return (
    <>
      {sellers.length > 1 ? (
        <div className="mb-4 max-w-[240px]">
          <Select aria-label="Vendedor" value={seller} onChange={(e) => setSeller(e.target.value)}>
            <option value="">Todos os vendedores</option>
            {sellers.map((id) => <option key={id} value={id}>{nameOf(id)}</option>)}
          </Select>
        </div>
      ) : null}
      {rows.length ? (
        <ul className="border-t border-line">
          {rows.map((r) => {
            const on = open === r.id
            return (
              <li key={r.id} className="border-b border-line">
                <button type="button" aria-expanded={on} onClick={() => setOpen(on ? null : r.id)} className="flex w-full items-center gap-4 py-3.5 text-left">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold max-lg:text-[15px]">{r.contactName || 'Contato sem nome'}</span>
                    <span className="v-num block text-sm text-ink3">{[nameOf(r.userId), `${r.messageCount} mensagens`].filter(Boolean).join(', ')}</span>
                    {!on && r.summary ? <span className="mt-0.5 line-clamp-2 text-sm text-ink2">{r.summary}</span> : null}
                  </span>
                  <Score value={r.overallScore} className="max-sm:w-16" />
                  <ChevronDown size={20} strokeWidth={1.6} className={`shrink-0 text-ink3 transition-transform duration-200 ${on ? 'rotate-180' : ''}`} aria-hidden />
                </button>
                {on ? <Details r={r} criteria={criteria} /> : null}
              </li>
            )
          })}
        </ul>
      ) : (
        <NoResults title="Nenhuma conversa deste vendedor." onClear={() => setSeller('')} />
      )}
    </>
  )
}
