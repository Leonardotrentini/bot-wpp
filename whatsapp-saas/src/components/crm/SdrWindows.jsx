// Janelas do atendimento do sistema: publicar, pausar, testar e versões.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { FlaskConical, RotateCcw } from 'lucide-react'
import { Button } from '../common/Button.jsx'
import { ConfirmModal, Modal } from '../common/Modal.jsx'
import { ListSkeleton } from '../common/Skeleton.jsx'
import { ErrorState } from '../common/States.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { dayTime } from '../../lib/relativeTime.js'
import { getSdrConfigDraft, getSdrConfigVersions, publishSdrConfigDraft, restoreSdrConfig, setSdrPaused, testSdrConfig } from '../../services/api.js'
import { sdrScenarios } from '../../services/scenariosApi.js'
import { AgentScenarios, VersionMetrics } from './AgentScenarios.jsx'
import { TextDiff } from './agentsV2/Changes.jsx'
import { Callout, CheckRow, Field, TextArea, TextInput, plural, usd } from './agentsV2/ui.jsx'
import { apiMessage, asText, plain } from './sdrText.js'

function Changes({ changes, fields }) {
  return (
    <ul className="divide-y divide-line border-y border-line">
      {changes.map((c) => (
        <li key={c.key} className="space-y-1 py-2.5">
          <p className="text-sm font-semibold text-ink">{plain(c.label)}</p>
          <TextDiff before={asText(fields[c.key]?.edit, c.before)} after={asText(fields[c.key]?.edit, c.after)} />
        </li>
      ))}
    </ul>
  )
}

/** Monte só quando abrir: busca o rascunho de novo e publica exatamente o que está na tela. */
export function PublishModal({ onClose, fields, onPublished }) {
  const [draft, setDraft] = useState(null)
  const [loading, setLoading] = useState(true)
  const [note, setNote] = useState('')
  const [accept, setAccept] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  const load = useCallback(async () => {
    setLoading(true)
    setAccept(false)
    try {
      setDraft((await getSdrConfigDraft()).data)
    } catch (err) {
      setDraft(null)
      setError(apiMessage(err, 'Não deu para carregar o rascunho.'))
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => {
    load()
  }, [load])

  const publish = async () => {
    setBusy(true)
    setError(null)
    try {
      const { data } = await publishSdrConfigDraft({ rev: draft.rev, expectedVersion: draft.currentVersion, acceptStale: accept, note })
      onPublished(data)
    } catch (err) {
      setError(apiMessage(err, 'Não deu para publicar.'))
      if (err?.response?.status === 409) await load()
      setBusy(false)
    }
  }
  const can = draft?.exists && !loading && !draft.errors?.length && note.trim().length >= 3 && (!draft.stale || accept)
  const inactive = draft?.inactiveFields || []
  return (
    <Modal
      isOpen
      onClose={() => !busy && onClose()}
      title="Publicar mudanças"
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button onClick={publish} disabled={!can} loading={busy}>
            {busy ? 'Publicando' : 'Publicar'}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        {loading && <ListSkeleton rows={2} avatar={false} />}
        {error && <Callout tone="error">{error}</Callout>}
        {!loading && draft && !draft.exists && <p className="text-sm text-ink2">Não há mudanças para publicar.</p>}
        {!loading && draft?.exists && (
          <>
            <p className="text-sm text-ink2">
              {plural(draft.changes.length, 'mudança', 'mudanças')} em relação {draft.currentVersion ? `à versão ${draft.currentVersion}, que está no ar` : 'à configuração padrão'}. Vale nas próximas respostas, em até 20 segundos.
            </p>
            {draft.stale && (
              <Callout tone="warn">
                <p>
                  Este rascunho começou {draft.baseVersion ? `na versão ${draft.baseVersion}` : 'na configuração padrão'}, mas a que está no ar agora é a {draft.currentVersion}. Só os campos abaixo mudam.
                </p>
                {draft.conflicts?.length > 0 && <p className="mt-1">Também mudaram na versão no ar e vão ser trocados: {draft.conflicts.map((x) => plain(x.label)).join(', ')}.</p>}
                <CheckRow className="px-0" checked={accept} onChange={setAccept} label={`Conferi, publicar por cima da versão ${draft.currentVersion}`} />
              </Callout>
            )}
            {draft.errors?.length > 0 && <Callout tone="error">Corrija antes de publicar: {draft.errors.map(plain).join('. ')}</Callout>}
            {draft.warnings?.map((w) => (
              <Callout key={w} tone="warn">
                {plain(w)}
              </Callout>
            ))}
            {inactive.length > 0 && (
              <Callout tone="warn">
                <p>Sem efeito agora, mesmo publicado: {[...new Set(inactive.map((f) => plain(f.label)))].join(', ')}.</p>
                {inactive
                  .filter((f) => ['ofertas.lista', 'regras.passagem', 'campanhas.lista'].includes(f.key))
                  .map((f) => (
                    <p key={f.reason}>{plain(f.reason)}</p>
                  ))}
              </Callout>
            )}
            <Changes changes={draft.changes} fields={fields} />
            <AgentScenarios api={sdrScenarios} compact />
            <Field label="Motivo" hint="Obrigatório, com 3 letras ou mais. Fica guardado em Versões.">
              <TextInput value={note} onChange={setNote} maxLength={300} />
            </Field>
          </>
        )}
      </div>
    </Modal>
  )
}

export function PauseModal({ paused, onClose, onChanged }) {
  const toast = useToast()
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const confirm = async () => {
    setBusy(true)
    try {
      await setSdrPaused(!paused, reason)
      toast.success(paused ? 'Atendimento retomado.' : 'Atendimento pausado.')
      onChanged()
    } catch (err) {
      toast.error(apiMessage(err, paused ? 'Não deu para retomar.' : 'Não deu para pausar.'))
      setBusy(false)
    }
  }
  return (
    <ConfirmModal
      isOpen
      onClose={() => !busy && onClose()}
      onConfirm={confirm}
      loading={busy}
      loadingLabel={paused ? 'Retomando' : 'Pausando'}
      variant={paused ? 'primary' : 'danger'}
      title={paused ? 'Retomar atendimento' : 'Pausar atendimento'}
      message={
        paused
          ? 'Ele volta a responder mensagens novas. Quem escreveu durante a pausa continua esperando você.'
          : 'Ele para de responder em todas as conversas. Quem escrever fica esperando você.'
      }
      confirmLabel={paused ? 'Retomar' : 'Pausar'}
    >
      {paused ? (
        <p className="mt-3 text-sm text-ink2">As retomadas de contato seguradas voltam em até 15 minutos.</p>
      ) : (
        <div className="mt-4 space-y-4">
          <Field label="Motivo (opcional)">
            <TextInput value={reason} onChange={setReason} maxLength={300} />
          </Field>
          <p className="text-xs text-ink3">O que uma pessoa envia continua saindo.</p>
        </div>
      )}
    </ConfirmModal>
  )
}

/** Quem escreveu durante a pausa e continua sem resposta. */
export function PauseNotice({ pause, onResume }) {
  const waiting = pause?.waiting || []
  if (!pause?.paused && !waiting.length) return null
  return (
    <Callout tone="warn">
      {pause.paused && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <p className="min-w-0 flex-1 basis-60">
            <b className="font-semibold">Atendimento pausado</b> desde {dayTime(pause.pausedAt)}
            {pause.pausedBy ? `, por ${pause.pausedBy}` : ''}
            {pause.reason ? `: ${pause.reason}` : ''}. Nenhuma resposta automática está saindo.
          </p>
          <Button size="sm" variant="secondary" onClick={onResume}>
            Retomar
          </Button>
        </div>
      )}
      {waiting.length > 0 && (
        <div className={pause.paused ? 'mt-3' : ''}>
          <p>{plural(waiting.length, 'pessoa escreveu durante a pausa e está', 'pessoas escreveram durante a pausa e estão')} sem resposta:</p>
          <ul className="mt-1 divide-y divide-line">
            {waiting.map((w) => (
              <li key={w.conversationId}>
                <Link to={`/dashboard/chat?c=${encodeURIComponent(w.conversationId)}`} className="flex min-h-9 items-center gap-3 max-lg:min-h-11">
                  <span className="min-w-0 flex-1 truncate underline decoration-line underline-offset-4">{w.name}</span>
                  <span className="v-num text-xs text-ink2">{dayTime(w.since)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      {pause.waiting === null && <p>Não deu para listar quem escreveu durante a pausa. Atualize a tela.</p>}
    </Callout>
  )
}

export function VersionsModal({ onClose, fields, onRestored }) {
  const toast = useToast()
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [open, setOpen] = useState({})
  const [confirm, setConfirm] = useState(null)
  const [busy, setBusy] = useState(false)
  const load = useCallback(async () => {
    try {
      setData((await getSdrConfigVersions()).data)
      setError(null)
    } catch (err) {
      setError(apiMessage(err, 'Não deu para carregar as versões.'))
    }
  }, [])
  useEffect(() => {
    load()
  }, [load])
  const restore = async () => {
    setBusy(true)
    try {
      await restoreSdrConfig(confirm)
      toast.success(confirm === 0 ? 'Voltou para a configuração padrão.' : `Voltou para a versão ${confirm}.`)
      setConfirm(null)
      await load()
      onRestored()
    } catch (err) {
      toast.error(apiMessage(err, 'Não deu para restaurar.'))
    } finally {
      setBusy(false)
    }
  }
  const versions = data?.versions || []
  return (
    <>
      <Modal isOpen onClose={onClose} title="Versões" size="lg">
        <div className="space-y-6">
          {error && !data ? (
            <ErrorState onRetry={load}>{error}</ErrorState>
          ) : !data ? (
            <ListSkeleton rows={3} avatar={false} />
          ) : (
            <>
              {error && <Callout tone="error">{error}</Callout>}
              <div className="flex flex-wrap items-center gap-3">
                <p className="flex-1 text-sm text-ink2">{data.current ? `No ar: versão ${data.current}.` : 'No ar: configuração padrão. Nenhuma mudança publicada ainda.'}</p>
                {data.current > 0 && (
                  <Button size="sm" variant="ghost" onClick={() => setConfirm(0)}>
                    <RotateCcw size={16} strokeWidth={1.6} aria-hidden /> Voltar ao padrão
                  </Button>
                )}
              </div>
              {versions.length > 0 && (
                <ul className="divide-y divide-line border-y border-line">
                  {versions.map((v) => (
                    <li key={v.version} className="py-3">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                        <div className="min-w-0 flex-1 basis-52">
                          <p className="text-sm font-semibold text-ink">
                            Versão {v.version}
                            {v.version === data.current && <span className="ml-2 text-xs font-medium text-go">No ar</span>}
                          </p>
                          <p className="text-xs text-ink2">
                            {v.by}, {dayTime(v.at)}
                          </p>
                          {v.note && <p className="mt-1 break-words text-sm text-ink2">{v.note}</p>}
                        </div>
                        <Button size="sm" variant="ghost" aria-expanded={Boolean(open[v.version])} onClick={() => setOpen((p) => ({ ...p, [v.version]: !p[v.version] }))}>
                          {open[v.version] ? 'Ocultar' : plural(v.changes.length, 'mudança', 'mudanças')}
                        </Button>
                        {v.version !== data.current && (
                          <Button size="sm" variant="secondary" onClick={() => setConfirm(v.version)}>
                            Restaurar
                          </Button>
                        )}
                      </div>
                      {open[v.version] && (
                        <div className="mt-3">
                          <Changes changes={v.changes} fields={fields} />
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
          <VersionMetrics key={data?.current ?? 0} api={sdrScenarios} />
        </div>
      </Modal>
      <ConfirmModal
        isOpen={confirm != null}
        onClose={() => setConfirm(null)}
        onConfirm={restore}
        loading={busy}
        loadingLabel="Restaurando"
        variant="primary"
        title={confirm === 0 ? 'Voltar ao padrão' : `Restaurar versão ${confirm}`}
        message={`Cria uma versão nova com ${confirm === 0 ? 'a configuração padrão' : `o conteúdo da versão ${confirm}`} e vale em até 20 segundos. O rascunho continua guardado.`}
        confirmLabel="Restaurar"
      />
    </>
  )
}

function buildPresets(fields) {
  const v = (k) => fields[k]?.edit?.value || ''
  const opening = [
    { from: 'lead', text: 'Oi! Vi o anúncio de vocês' },
    { from: 'sdr', text: v('mensagens.msg01') },
    { from: 'sdr', text: v('mensagens.msg02') },
    { from: 'lead', text: 'Carla, @carlamodasoficial' },
    { from: 'sdr', text: v('mensagens.msg03') },
    { from: 'sdr', text: v('mensagens.pergunta1') },
    { from: 'lead', text: 'Mais no atacado, temos fábrica própria aqui em Goiânia' },
    { from: 'sdr', text: 'Show! E hoje, quanto a marca fatura por mês, mais ou menos?' },
  ]
  const make = (label, text) => ({ label, messages: [...opening, { from: 'lead', text }] })
  return [
    make('8 mil', 'Faturamos uns 8 mil por mês'),
    make('20 mil', 'Faturamos uns 20 mil por mês'),
    make('60 mil', 'Faturamos uns 60 mil por mês'),
    make('40 a 60 mil', 'Entre 40 a 60 mil por mês'),
  ]
}
const toText = (msgs) => msgs.map((m) => `${m.from === 'sdr' ? 'agente' : 'cliente'}: ${m.text.replace(/\n/g, '\\n')}`).join('\n')
const fromText = (txt) =>
  String(txt || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const m = l.match(/^(cliente|lead|agente|sdr)\s*:\s*(.*)$/i)
      return m ? { from: /^(cliente|lead)$/i.test(m[1]) ? 'lead' : 'sdr', text: m[2].replace(/\\n/g, '\n') } : { from: 'lead', text: l }
    })

export function TestModal({ onClose, fields, draft }) {
  const presets = useMemo(() => buildPresets(fields), [fields])
  const [conv, setConv] = useState(() => toText(presets[1].messages))
  const [useDraft, setUseDraft] = useState(true)
  const [result, setResult] = useState(null)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState(null)
  const count = Object.keys(draft || {}).length

  const run = async () => {
    setRunning(true)
    setError(null)
    setResult(null)
    try {
      setResult((await testSdrConfig({ messages: fromText(conv), changes: count && useDraft ? draft : null, leadName: 'Carla' })).data)
    } catch (err) {
      setError(apiMessage(err, 'Não deu para testar.'))
    } finally {
      setRunning(false)
    }
  }
  const facts = result && [
    result.revenue && `Faturamento entendido: R$ ${Number(result.revenue.valor).toLocaleString('pt-BR')}${result.revenue.faixa ? ` (${result.revenue.faixa})` : ''}`,
    result.handoff && 'Passa para uma pessoa',
    result.openingPhase && `Primeira mensagem fixa${typeof result.openingPhase === 'number' ? ` ${result.openingPhase}` : ''}`,
    `Modelo ${result.model || 'não informado'}`,
    result.costUsd != null && usd(result.costUsd),
    result.usedDraft ? 'Com o rascunho' : 'Com a configuração no ar',
  ]
  return (
    <Modal isOpen onClose={onClose} title="Testar atendimento" size="lg">
      <div className="space-y-5">
        <Field label="Começar com um cliente que fatura">
          <div className="flex flex-wrap gap-2">
            {presets.map((p) => (
              <Button key={p.label} size="sm" variant="secondary" onClick={() => setConv(toText(p.messages))}>
                {p.label}
              </Button>
            ))}
          </div>
        </Field>
        <Field label="Conversa" hint="Uma mensagem por linha, começando com cliente: ou agente:. Ele responde à última.">
          <TextArea value={conv} onChange={setConv} rows={9} />
        </Field>
        {count > 0 && <CheckRow className="px-0" checked={useDraft} onChange={setUseDraft} label={`Usar o rascunho (${plural(count, 'mudança', 'mudanças')}, até as não salvas)`} />}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-ink2">Nada é enviado nem gravado.</p>
          <Button onClick={run} loading={running} disabled={!conv.trim()}>
            {running ? 'Testando' : (
              <>
                <FlaskConical size={18} strokeWidth={1.6} aria-hidden /> Testar
              </>
            )}
          </Button>
        </div>
        {error && <Callout tone="error">{error}</Callout>}
        {result && (
          <div className="space-y-4 border-t border-line pt-5" aria-live="polite">
            <div className="flex flex-col items-start gap-2">
              {result.balloons?.length ? (
                result.balloons.map((b, i) => (
                  <p key={i} className="max-w-[85%] whitespace-pre-wrap break-words rounded-xl bg-s2 px-3 py-2 text-sm text-ink">
                    {b}
                  </p>
                ))
              ) : (
                <p className="text-sm text-ink2">
                  Ele não responderia{result.reason ? `: ${result.reason}` : ''}.
                </p>
              )}
            </div>
            {result.actions?.length > 0 && (
              <div className="text-sm">
                <p className="font-semibold text-ink">Ele também faria</p>
                <ul className="mt-1 list-disc pl-5 text-ink2">
                  {result.actions.map((a, i) => (
                    <li key={i} className="whitespace-pre-wrap">
                      {a.what}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <p className="text-xs text-ink3">{facts.filter(Boolean).join('. ')}.</p>
          </div>
        )}
      </div>
    </Modal>
  )
}
