// Seção 14 (Atividade) e seção 15 (Versões: histórico, diff, rollback em 1 clique, export).
import { VersionMetrics } from '../AgentScenarios.jsx'
import { agentScenarios } from '../../../services/scenariosApi.js'
import { useCallback, useEffect, useState } from 'react'
import { RotateCcw, Download, RefreshCw } from 'lucide-react'
import { Button } from '../../common/Button.jsx'
import { Spinner } from '../../common/Spinner.jsx'
import { ConfirmModal } from '../../common/Modal.jsx'
import { useToast } from '../../../contexts/ToastContext.jsx'
import { agentsV2, apiError } from '../../../services/agentsV2Api.js'
import { SectionCard, Callout, SelectInput, usd } from './ui.jsx'

const EVENT_LABEL = {
  resposta: 'Respondeu',
  abertura: 'Abertura fixa',
  follow_up: 'Follow-up',
  marco: 'Follow-up combinado',
  escalou: 'Passou para humano',
  erro: 'Erro',
  sem_chave: 'Sem chave',
  ignorado: 'Ignorou',
  pausa_humana: 'Pausou (humano respondeu)',
  rascunho_aprovado: 'Sugestão aprovada',
  controle_chat: 'Controle no Chat',
  estagio_sincronizado: 'Estágio sincronizado',
  simulacao: 'Simulação',
  relatorio: 'Relatório diário',
  teto_gasto: 'Limite de gasto',
  anti_loop: 'Trava anti-loop',
  ab_conversao: 'Conversão A/B',
  audio_enviado: 'Enviou áudio',
  audio_em_texto: 'Texto no lugar do áudio',
}

export function AgentV2Activity({ agent }) {
  const toast = useToast()
  const [dias, setDias] = useState(14)
  const [data, setData] = useState(null)
  const [events, setEvents] = useState([])
  const [loading, setLoading] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [a, e] = await Promise.all([agentsV2.activity(agent.id, dias), agentsV2.events(agent.id, { take: 60 })])
      setData(a.data)
      setEvents(e.data.items || [])
    } catch (err) {
      toast.error(apiError(err, 'Falha ao carregar a atividade.'))
    } finally {
      setLoading(false)
    }
  }, [agent.id, dias, toast])

  useEffect(() => {
    load()
  }, [load])

  if (!data) return <div className="flex justify-center py-12">{loading ? <Spinner /> : null}</div>
  const t = data.totais
  const maxCost = Math.max(0.0001, ...data.porDia.map((d) => d.custoUsd))
  const mes = data.mes
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <SelectInput value={String(dias)} onChange={(v) => setDias(Number(v) || 14)} options={[7, 14, 30, 60, 90].map((n) => ({ value: String(n), label: `Últimos ${n} dias` }))} />
        <Button variant="ghost" size="sm" onClick={load} disabled={loading}>
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
        </Button>
      </div>
      {mes.tetoUsd != null && (
        <Callout tone={mes.pct >= 1 ? 'error' : mes.pct >= 0.8 ? 'warn' : 'info'}>
          Gasto do mês da empresa: {usd(mes.gastoUsd)} de {usd(mes.tetoUsd)} ({Math.round((mes.pct || 0) * 100)}%). No limite: {mes.acaoNoTeto === 'so_responder' ? 'só responde, sem follow-up' : 'pausa os agentes'}.
        </Callout>
      )}
      <div className="grid gap-2 sm:grid-cols-4">
        {[
          ['Custo', usd(t.custoUsd)],
          ['Conversas', t.conversas],
          ['Respostas', t.respostas],
          ['Follow-ups', t.followUps],
          ['Para humano', t.escalacoes],
          ['Erros', t.erros],
          ['Tokens (entrada/saída)', `${(t.tokensEntrada / 1000).toFixed(1)}k / ${(t.tokensSaida / 1000).toFixed(1)}k`],
          ['Tokens do cache', `${(t.tokensCache / 1000).toFixed(1)}k`],
        ].map(([k, v]) => (
          <div key={k} className="rounded-xl border border-brand-700 bg-brand-900/50 p-3">
            <p className="text-[11px] text-stone-500">{k}</p>
            <p className="text-lg font-semibold text-stone-100">{v}</p>
          </div>
        ))}
      </div>
      <SectionCard title="Custo por dia">
        <div className="flex h-32 items-end gap-1">
          {data.porDia.map((d) => (
            <div key={d.dia} className="group relative flex-1" title={`${d.dia.split('-').reverse().join('/')}: ${usd(d.custoUsd)} · ${d.respostas} respostas · ${d.followUps} FUs`}>
              <div className="rounded-t bg-accent-500/70" style={{ height: `${Math.max(2, (d.custoUsd / maxCost) * 120)}px` }} />
            </div>
          ))}
        </div>
        <div className="flex justify-between text-[10px] text-stone-500">
          <span>{data.porDia[0]?.dia.split('-').reverse().join('/')}</span>
          <span>{data.porDia.at(-1)?.dia.split('-').reverse().join('/')}</span>
        </div>
      </SectionCard>
      <div className="grid gap-4 md:grid-cols-2">
        <SectionCard title="Funil agora">
          {data.funil.map((s) => (
            <div key={s.key} className="flex justify-between text-sm text-stone-300">
              <span>
                {s.nome} <span className="text-[11px] text-stone-500">({s.quemAtua})</span>
              </span>
              <span>{s.conversas}</span>
            </div>
          ))}
          <p className="text-xs text-stone-500">
            Com humano: {data.comHumano} · Pausadas: {data.pausadas} · IA desligada no contato: {data.iaDesligada ?? 0}
          </p>
        </SectionCard>
        <SectionCard title="Abertura A/B">
          {data.ab.length === 0 && <p className="text-xs text-stone-500">Sem aberturas no período.</p>}
          {data.ab.map((v) => (
            <div key={v.variante} className="flex justify-between text-sm text-stone-300">
              <span>Variante {v.variante}</span>
              <span>
                {v.conversoes}/{v.aberturas} · {Math.round(v.taxa * 100)}%
              </span>
            </div>
          ))}
          {data.porModelo.length > 0 && (
            <>
              <p className="pt-2 text-xs font-medium text-stone-300">Por modelo</p>
              {data.porModelo.map((m) => (
                <div key={m.modelo} className="flex justify-between text-xs text-stone-400">
                  <span>{m.modelo}</span>
                  <span>
                    {m.chamadas} · {usd(m.custoUsd)}
                  </span>
                </div>
              ))}
            </>
          )}
        </SectionCard>
      </div>
      {Object.keys(data.ignorados || {}).length > 0 && (
        <p className="text-xs text-stone-500">
          Mensagens ignoradas: {Object.entries(data.ignorados).map(([k, v]) => `${k.replace(/_/g, ' ')} (${v})`).join(' · ')}
        </p>
      )}
      <SectionCard title="Últimos eventos">
        <div className="max-h-80 space-y-1 overflow-y-auto">
          {events.map((e) => (
            <div key={e.id} className="flex items-start gap-2 border-b border-brand-800 py-1 text-xs">
              <span className="w-28 shrink-0 text-stone-500">{new Date(e.createdAt).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
              <span className={`w-36 shrink-0 ${e.type === 'erro' ? 'text-red-400' : 'text-stone-300'}`}>{EVENT_LABEL[e.type] || e.type}</span>
              <span className="min-w-0 flex-1 truncate text-stone-500">
                {e.payload?.motivo || e.payload?.erro || (e.type === 'audio_enviado' && `${e.payload?.caracteres} caracteres${e.payload?.duracaoSeg ? ` · ${e.payload.duracaoSeg}s` : ''}`) || (e.payload?.acoes || []).map((a) => a.tool).join(', ') || ''}
              </span>
              {e.costUsd > 0 && <span className="text-stone-500">{usd(e.costUsd)}</span>}
              {e.conversationId && (
                <a className="text-accent-400 hover:underline" href={`/dashboard/chat?c=${e.conversationId}`}>
                  abrir
                </a>
              )}
            </div>
          ))}
        </div>
      </SectionCard>
    </div>
  )
}

export function AgentV2Versions({ agent, onChanged }) {
  const toast = useToast()
  const [rows, setRows] = useState(null)
  const [open, setOpen] = useState(null)
  const [detail, setDetail] = useState(null)
  const [confirm, setConfirm] = useState(null)

  const load = useCallback(async () => {
    try {
      const { data } = await agentsV2.versions(agent.id)
      setRows(data.versions || [])
    } catch (err) {
      toast.error(apiError(err))
    }
  }, [agent.id, toast])

  useEffect(() => {
    load()
  }, [load, agent.publishedVersion])

  const show = async (v) => {
    if (open === v) {
      setOpen(null)
      return
    }
    setOpen(v)
    setDetail(null)
    try {
      const { data } = await agentsV2.version(agent.id, v)
      setDetail(data)
    } catch (err) {
      toast.error(apiError(err))
    }
  }

  const restore = async (v) => {
    try {
      const { data } = await agentsV2.restore(agent.id, v)
      toast.success(`Versão ${v} restaurada como versão ${data.publishedNow}. Já vale no atendimento.`)
      onChanged?.(data)
      load()
    } catch (err) {
      toast.error(apiError(err, 'Falha ao restaurar.'))
    }
  }

  const exportJson = async (from) => {
    try {
      const { data } = await agentsV2.exportJson(agent.id, from)
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = `agente-${agent.name.replace(/\W+/g, '-').toLowerCase()}-${from === 'draft' ? 'rascunho' : 'publicado'}.json`
      a.click()
      URL.revokeObjectURL(a.href)
    } catch (err) {
      toast.error(apiError(err))
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={() => exportJson('published')} disabled={!agent.publishedVersion}>
          <Download className="h-4 w-4" /> Exportar publicado (JSON)
        </Button>
        <Button variant="outline" size="sm" onClick={() => exportJson('draft')}>
          <Download className="h-4 w-4" /> Exportar rascunho
        </Button>
      </div>
      {agent.publishedVersion > 0 && <VersionMetrics key={agent.publishedVersion} api={agentScenarios(agent.id)} />}
      <Callout>O JSON exportado não leva contas, números do piloto, destinatários de alerta nem ids do Kanban: ao importar em outra empresa, o agente nasce desligado e você mapeia de novo.</Callout>
      {!rows ? (
        <Spinner />
      ) : rows.length === 0 ? (
        <p className="text-sm text-stone-500">Nenhuma versão publicada ainda.</p>
      ) : (
        rows.map((r) => (
          <div key={r.version} className="rounded-xl border border-brand-700 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="text-sm font-medium text-stone-100 hover:underline" onClick={() => show(r.version)}>
                Versão {r.version}
              </button>
              {agent.publishedVersion === r.version && <span className="rounded-full bg-emerald-500/15 px-2 text-[11px] text-emerald-300">no ar</span>}
              <span className="text-xs text-stone-500">
                {new Date(r.createdAt).toLocaleString('pt-BR')} · {r.authorName || r.authorId || '—'}
                {r.restoredFrom ? ` · restaurou a v${r.restoredFrom}` : ''}
              </span>
              {r.note && <span className="text-xs text-stone-400">“{r.note}”</span>}
              {agent.publishedVersion !== r.version && (
                <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setConfirm(r.version)}>
                  <RotateCcw className="h-4 w-4" /> Voltar para esta
                </Button>
              )}
            </div>
            {open === r.version && (
              <div className="mt-2 max-h-72 overflow-y-auto rounded-lg bg-brand-950/60 p-2 text-[11px]">
                {!detail ? (
                  <Spinner />
                ) : detail.diffFromCurrent.length === 0 ? (
                  <p className="text-stone-500">Igual à versão no ar.</p>
                ) : (
                  detail.diffFromCurrent.slice(0, 200).map((d) => (
                    <div key={d.path} className="border-b border-brand-800 py-1">
                      <span className="text-stone-400">{d.path}</span>
                      <div className="text-red-300">− {JSON.stringify(d.antes)}</div>
                      <div className="text-emerald-300">+ {JSON.stringify(d.depois)}</div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        ))
      )}
      <ConfirmModal
        isOpen={confirm != null}
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          const v = confirm
          setConfirm(null)
          restore(v)
        }}
        title="Voltar versão"
        message={`A versão ${confirm} volta a valer no atendimento agora (vira uma nova versão). O rascunho atual não é apagado.`}
        confirmLabel="Voltar"
      />
    </div>
  )
}
