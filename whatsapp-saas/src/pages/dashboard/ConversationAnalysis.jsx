import { useCallback, useEffect, useMemo, useState } from 'react'
import { Check, Download, RotateCcw } from 'lucide-react'
import { CriteriaPanel } from '../../components/analysis/CriteriaPanel.jsx'
import { Conversations, Summary } from '../../components/analysis/Results.jsx'
import { Button } from '../../components/common/Button.jsx'
import { Input } from '../../components/common/Input.jsx'
import { Menu } from '../../components/common/Menu.jsx'
import { ConfirmModal } from '../../components/common/Modal.jsx'
import { PeriodTabs } from '../../components/common/PeriodTabs.jsx'
import { ListSkeleton } from '../../components/common/Skeleton.jsx'
import { EmptyState, ErrorState, Notice } from '../../components/common/States.jsx'
import { Tabs } from '../../components/common/Tabs.jsx'
import { CutBar } from '../../components/common/Trilho.jsx'
import { Fold, Step } from '../../components/integrations/ui.jsx'
import { Page } from '../../components/layout/Page.jsx'
import { errorText } from '../../components/settings/helpers.js'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { downloadGeneralReport, downloadSellerReport } from '../../lib/analysisReportExport.js'
import { dayEndIso, dayStartIso, rangeOf } from '../../lib/period.js'
import {
  createDefaultAnalysisProfile,
  fetchAnalysisDefaults,
  fetchAnalysisProfiles,
  fetchOrgMembers,
  getAnalysisRun,
  getAnalysisRunResults,
  getAnalysisStatus,
  previewAnalysisRun,
  saveAnalysisProfile,
  startAnalysisRun,
} from '../../services/api.js'

const chats = (n) => `${n} ${n === 1 ? 'conversa' : 'conversas'}`
/** A análise em andamento fica anotada nesta aba do navegador, para dar para sair da tela e voltar. */
const memory = {
  get: (key) => { try { return sessionStorage.getItem(key) } catch { return null } },
  set: (key, id) => { try { if (id) sessionStorage.setItem(key, id); else sessionStorage.removeItem(key) } catch { /* sem armazenamento, só não lembra */ } },
}

export function ConversationAnalysis() {
  const toast = useToast()
  const { user, isOrgOwner, isImpersonating, impersonation } = useAuth()
  const userId = user?.id
  const runKey = `vesto:analise:${userId || ''}`
  const [phase, setPhase] = useState('loading')
  const [aiOk, setAiOk] = useState(true)
  const [members, setMembers] = useState([])
  const [profiles, setProfiles] = useState([])
  const [profile, setProfile] = useState(null)
  const [saving, setSaving] = useState(false)
  const [restore, setRestore] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const [picked, setPicked] = useState([])
  const [period, setPeriod] = useState({ period: '7d', start: '', end: '' })
  const [max, setMax] = useState('50')
  const [min, setMin] = useState('4')
  const [preview, setPreview] = useState(null)
  const [previewTry, setPreviewTry] = useState(0)
  const [confirm, setConfirm] = useState(false)
  const [starting, setStarting] = useState(false)
  const [run, setRun] = useState(null)
  const [results, setResults] = useState([])
  const [resultsFailed, setResultsFailed] = useState(false)
  const [tab, setTab] = useState('resumo')
  const [downloading, setDownloading] = useState('')

  const sellers = useMemo(() => members.filter((m) => m.role === 'SELLER' || m.role === 'OWNER'), [members])
  const nameOf = (id) => members.find((m) => m.userId === id)?.name || run?.sellerSummaries?.sellers?.find((s) => s.userId === id)?.sellerName || (id === userId ? user?.name : '') || ''

  /** Só mostra o resultado quando as conversas chegaram, para nunca parecer vazio. */
  const showRun = useCallback(async (fresh) => {
    if (fresh?.status !== 'done' && fresh?.status !== 'error') return setRun(fresh)
    let rows = null
    try {
      rows = (await getAnalysisRunResults(fresh.id, { limit: 500 })).results || []
    } catch { /* a tela mostra o erro com Tentar de novo */ }
    setResults(rows || [])
    setResultsFailed(!rows)
    if (!fresh.sellerSummaries && rows?.length) setTab('conversas')
    return setRun(fresh)
  }, [])

  const load = useCallback(async () => {
    setPhase('loading')
    try {
      const [status, team, list] = await Promise.all([getAnalysisStatus(), isOrgOwner ? fetchOrgMembers() : { members: [] }, fetchAnalysisProfiles()])
      let rows = list.profiles || []
      if (!rows.length) {
        const made = await createDefaultAnalysisProfile()
        rows = made.profile ? [made.profile] : []
      }
      setAiOk(status.aiConfigured !== false)
      setMembers(team.members || [])
      setPicked(isOrgOwner ? (team.members || []).filter((m) => m.role === 'SELLER' || m.role === 'OWNER').map((m) => m.userId) : userId ? [userId] : [])
      setProfiles(rows)
      setProfile(rows[0] || null)
      setPhase('ready')
      const last = memory.get(runKey)
      if (last) {
        getAnalysisRun(last)
          .then(({ run: r }) => (r ? showRun(r) : memory.set(runKey, null)))
          .catch((err) => err?.response?.status === 404 && memory.set(runKey, null))
      }
    } catch {
      setPhase('failed')
    }
  }, [isOrgOwner, runKey, showRun, userId])
  useEffect(() => {
    load()
  }, [load])

  const stored = profiles.find((p) => p.id === profile?.id)
  const dirty = Boolean(profile && stored && (JSON.stringify(profile.criteria) !== JSON.stringify(stored.criteria) || (profile.systemPrompt || '') !== (stored.systemPrompt || '')))
  const range = rangeOf(period)
  const from = range ? dayStartIso(range.start) : ''
  const to = range ? dayEndIso(range.end) : ''
  const maxN = Number(max) >= 1 ? Math.min(500, Math.floor(Number(max))) : undefined
  const minN = Number(min) >= 2 ? Math.min(50, Math.floor(Number(min))) : 2
  const ids = picked.join(',')
  const profileId = profile?.id

  useEffect(() => {
    setPreview(null)
    if (!profileId || !from || !ids) return undefined
    let alive = true
    const t = setTimeout(async () => {
      try {
        const data = await previewAnalysisRun({ profileId, sellerUserIds: ids.split(','), periodFrom: from, periodTo: to, maxConversations: maxN, minMessages: minN })
        if (alive) setPreview(data)
      } catch {
        if (alive) setPreview({ failed: true })
      }
    }, 450)
    return () => {
      alive = false
      clearTimeout(t)
    }
  }, [profileId, ids, from, to, maxN, minN, previewTry])

  const runId = run?.id
  const running = run?.status === 'running'
  useEffect(() => {
    if (!runId || !running) return undefined
    const t = setInterval(async () => {
      try {
        const { run: fresh } = await getAnalysisRun(runId)
        if (!fresh) return
        if (fresh.status !== 'running') clearInterval(t)
        await showRun(fresh)
        if (fresh.status === 'done') toast.success('Análise pronta.')
      } catch (err) {
        if (err?.response?.status === 404) {
          clearInterval(t)
          memory.set(runKey, null)
          setRun((r) => ({ ...r, status: 'error', error: 'A análise não foi encontrada no servidor.' }))
        }
      }
    }, 2500)
    return () => clearInterval(t)
  }, [runId, running, runKey, showRun, toast])

  const saveCriteria = async () => {
    setSaving(true)
    try {
      const { name, criteria, systemPrompt, model, temperature, minMessages, maxMessages, locale } = profile
      const payload = { name, criteria: criteria.map((c) => ({ ...c, label: c.label.trim(), weight: Math.min(5, Math.max(0.1, Number(c.weight) || 1)) })), systemPrompt, model, temperature, minMessages, maxMessages, locale }
      const { profile: saved } = await saveAnalysisProfile(profile.id, payload)
      setProfiles((list) => list.map((p) => (p.id === saved.id ? saved : p)))
      setProfile(saved)
      toast.success('Critérios salvos.')
    } catch (err) {
      toast.error(errorText(err, 'Não deu para salvar. Tente de novo.'))
    } finally {
      setSaving(false)
    }
  }
  const restoreDefaults = async () => {
    setRestoring(true)
    try {
      const { criteria, systemPrompt } = await fetchAnalysisDefaults()
      const { name, model, temperature, minMessages, maxMessages, locale } = stored
      const { profile: saved } = await saveAnalysisProfile(stored.id, { name, model, temperature, minMessages, maxMessages, locale, criteria, systemPrompt })
      setProfiles((list) => list.map((p) => (p.id === saved.id ? saved : p)))
      setProfile(saved)
      setRestore(false)
      toast.success('Critérios originais de volta.')
    } catch (err) {
      toast.error(errorText(err, 'Não deu para restaurar. Tente de novo.'))
    } finally {
      setRestoring(false)
    }
  }
  const start = async () => {
    setStarting(true)
    try {
      const { run: started } = await startAnalysisRun({ profileId, sellerUserIds: picked, periodFrom: from, periodTo: to, minMessages: minN, ...(maxN ? { maxConversations: maxN } : {}) })
      memory.set(runKey, started.id)
      setResults([])
      setRun(started)
      setTab('resumo')
      setConfirm(false)
    } catch (err) {
      setConfirm(false)
      toast.error(errorText(err, 'Não deu para começar. Tente de novo.'))
    } finally {
      setStarting(false)
    }
  }
  const accountName = impersonation?.name || user?.name || null
  const download = async (seller) => {
    setDownloading(seller?.userId || 'geral')
    try {
      const { results: rows } = await getAnalysisRunResults(run.id, { limit: 500, ...(seller ? { sellerUserId: seller.userId } : {}) })
      const used = profiles.find((p) => p.id === run.profileId) || stored
      if (seller) downloadSellerReport({ run, profile: used, seller, results: rows || [], accountName })
      else downloadGeneralReport({ run, profile: used, results: rows?.length ? rows : results, accountName })
      toast.success(seller ? `Relatório de ${seller.sellerName} baixado.` : 'Relatório baixado.')
    } catch {
      toast.error('Não deu para baixar o relatório. Tente de novo.')
    } finally {
      setDownloading('')
    }
  }

  const will = preview?.willAnalyze ?? 0
  const finished = run?.status === 'done' || run?.status === 'error'
  const ready = Boolean(aiOk && !running && preview && !preview.failed && will > 0)
  const forecast = !picked.length
    ? 'Escolha pelo menos um vendedor.'
    : !range
      ? 'Escolha o período.'
      : !preview
        ? 'Contando as conversas'
        : preview.failed
          ? 'Não deu para contar as conversas.'
          : !will
            ? `Nenhuma conversa com ${preview.minMessages ?? minN} mensagens ou mais neste período.`
            : preview.capped
              ? `Vamos ler ${chats(will)}, de ${preview.totalEligible} no período.`
              : `Vamos ler ${chats(will)}.`

  let body
  if (phase === 'failed') body = <ErrorState onRetry={load} />
  else if (phase === 'loading') body = <ListSkeleton rows={6} avatar={false} />
  else {
    body = (
      <>
        {!aiOk ? <Notice tone="warn" title="A inteligência artificial não está ligada." className="mb-4 max-w-[760px]">Fale com o suporte do Vesto para ligar.</Notice> : null}
        {isImpersonating ? <p className="mb-2 text-sm text-ink2">Conversas de {impersonation?.name || user?.name}.</p> : null}
        <div className="max-w-[760px]">
          <Step n={1} title={isOrgOwner ? 'Vendedores e período' : 'Período'}>
            {isOrgOwner ? (
              <div role="group" aria-label="Vendedores" className="flex flex-wrap gap-2">
                {sellers.map((s) => {
                  const on = picked.includes(s.userId)
                  return (
                    <button
                      key={s.userId}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setPicked((list) => (on ? list.filter((id) => id !== s.userId) : [...list, s.userId]))}
                      className={`inline-flex h-9 items-center gap-2 rounded-lg border px-3 text-sm transition-colors max-lg:h-11 ${on ? 'border-go bg-sel font-semibold text-ink' : 'border-line text-ink2 hover:text-ink'}`}
                    >
                      {on ? <Check size={16} strokeWidth={1.8} className="text-go" aria-hidden /> : null}
                      {s.name}
                    </button>
                  )
                })}
              </div>
            ) : null}
            <PeriodTabs value={period} onChange={setPeriod} extras={[{ id: '90d', label: '90 dias' }]} />
          </Step>
          <Step n={2} title="Ler as conversas">
            <p role="status" className="v-num -mt-1 text-sm text-ink2">{forecast}</p>
            {preview?.failed ? <Button variant="secondary" onClick={() => setPreviewTry((n) => n + 1)}>Tentar de novo</Button> : <Button disabled={!ready} onClick={() => setConfirm(true)}>Analisar conversas</Button>}
          </Step>
          <Fold title="Mais opções" hint={`Conversas com ${minN} mensagens ou mais, ${maxN ? `no máximo ${maxN}` : 'até 500'}`}>
            <div className="flex flex-wrap gap-4">
              <div className="w-44"><Input label="Mínimo de mensagens" type="number" inputMode="numeric" min="2" max="50" value={min} onChange={(e) => setMin(e.target.value)} /></div>
              <div className="w-44"><Input label="Máximo de conversas" type="number" inputMode="numeric" min="1" max="500" placeholder="Todas, até 500" value={max} onChange={(e) => setMax(e.target.value)} /></div>
            </div>
            <p className="mt-2 text-sm text-ink2">Contam só as mensagens do vendedor e do cliente. As automáticas ficam de fora.</p>
          </Fold>
          {profile ? (
            <Fold title="Critérios" hint={`${(stored?.criteria || []).length} pontos avaliados em cada conversa`}>
              <CriteriaPanel
                profiles={profiles}
                profile={profile}
                dirty={dirty}
                saving={saving}
                onPick={(id) => setProfile(profiles.find((p) => p.id === id))}
                onChange={(patch) => setProfile((p) => ({ ...p, ...patch }))}
                onSave={saveCriteria}
                onDiscard={() => setProfile(stored)}
              />
            </Fold>
          ) : null}
        </div>

        <section className="mt-10" aria-label="Resultado">
          {!run ? <div className="max-w-[760px]"><EmptyState title="O resultado aparece aqui">Toque em Analisar conversas para ver o que cada vendedor faz bem e o que pode melhorar.</EmptyState></div> : null}
          {running ? (
            <div className="max-w-[760px]">
              <p role="status" className="v-num mb-3 text-sm">Lendo {run.doneConversations} de {chats(run.totalConversations)}. Pode sair desta tela.</p>
              <CutBar value={run.doneConversations} max={run.totalConversations} />
            </div>
          ) : null}
          {finished ? (
            <>
              {run.status === 'error' ? (
                <Notice tone="err" title={results.length ? 'A análise parou no meio. O que ficou pronto está abaixo.' : 'A análise parou antes de ler as conversas.'} className="mb-5 max-w-[760px]">
                  Tente analisar de novo.
                </Notice>
              ) : null}
              {resultsFailed ? (
                <ErrorState onRetry={() => showRun(run)} />
              ) : (
                <>
                  <Tabs label="Resultado" tabs={[{ id: 'resumo', label: 'Resumo' }, { id: 'conversas', label: 'Conversas', count: results.length }]} active={tab} onChange={setTab} className="mb-6" />
                  {tab === 'resumo' ? (
                    <Summary summaries={run.sellerSummaries} onDownload={download} downloading={downloading} />
                  ) : (
                    <Conversations results={results} criteria={(profiles.find((p) => p.id === run.profileId) || stored)?.criteria || []} nameOf={nameOf} />
                  )}
                </>
              )}
            </>
          ) : null}
        </section>
      </>
    )
  }

  return (
    <Page
      title="Análise"
      actions={
        phase === 'ready' ? (
          <Menu
            items={[
              { label: 'Baixar relatório', icon: Download, disabled: run?.status !== 'done' || Boolean(downloading), onSelect: () => download() },
              { label: 'Restaurar critérios', icon: RotateCcw, disabled: !stored, onSelect: () => setRestore(true) },
            ]}
          />
        ) : null
      }
    >
      {body}
      <ConfirmModal
        isOpen={confirm}
        onClose={() => !starting && setConfirm(false)}
        onConfirm={start}
        loading={starting}
        variant="primary"
        title={`Analisar ${chats(will)}?`}
        message={<>A IA cobra por conversa lida.{dirty ? <span className="mt-2 block">Seus critérios mudaram e não foram salvos. A análise usa os que já estavam salvos.</span> : null}</>}
        confirmLabel="Analisar"
        loadingLabel="Começando"
      />
      <ConfirmModal
        isOpen={restore}
        onClose={() => !restoring && setRestore(false)}
        onConfirm={restoreDefaults}
        loading={restoring}
        variant="primary"
        title="Restaurar critérios?"
        message="Seus critérios são trocados pelos originais."
        confirmLabel="Restaurar"
        loadingLabel="Restaurando"
      />
    </Page>
  )
}
