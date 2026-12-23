// "Atendimento por IA do sistema": linha discreta na lista e tela própria (&sistema=1).
// O servidor só responde ao dono da conta oficial; para os demais nada aparece.
// Editar grava num rascunho; só Publicar passa a valer. Ligar, desligar e trocar o modo ficam com o suporte.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ChevronDown, ChevronsDownUp, ChevronsUpDown, FlaskConical, History, ListChecks, Pause, Pencil, Play, RefreshCw, Undo2 } from 'lucide-react'
import { Button } from '../common/Button.jsx'
import { ConfirmModal, Modal } from '../common/Modal.jsx'
import { Menu } from '../common/Menu.jsx'
import { ListSkeleton } from '../common/Skeleton.jsx'
import { ErrorState } from '../common/States.jsx'
import { Tabs } from '../common/Tabs.jsx'
import { Page, SectionTitle } from '../layout/Page.jsx'
import { useSidebar, useHideBottomBar } from '../../contexts/SidebarContext.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { dayTime } from '../../lib/relativeTime.js'
import { discardSdrConfigDraft, getSdrPanel, saveSdrConfigDraft } from '../../services/api.js'
import { sdrScenarios } from '../../services/scenariosApi.js'
import { AgentScenarios } from './AgentScenarios.jsx'
import { Numbers } from './agentsV2/AgentV2Activity.jsx'
import { Callout, plural } from './agentsV2/ui.jsx'
import { useLeaveGuard } from './agentsV2/useLeaveGuard.js'
import { PanelItem } from './SdrFields.jsx'
import { PauseModal, PauseNotice, PublishModal, TestModal, VersionsModal } from './SdrWindows.jsx'
import { apiMessage, hasKey, plain, sameDraftValue, sameValue } from './sdrText.js'

const LIST = '/dashboard/crm?tab=agentes'
const NAME = 'Atendimento por IA do sistema'
const MODE = { auto: 'Responde sozinho', draft: 'Sugere, você aprova' }

function useSdrPanel(enabled) {
  const [panel, setPanel] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [forbidden, setForbidden] = useState(false)
  const load = useCallback(async () => {
    setLoading(true)
    try {
      const { data } = await getSdrPanel()
      const ok = data && Array.isArray(data.sections)
      setPanel(ok ? data : null)
      setForbidden(!ok)
      setError(null)
    } catch (err) {
      const status = err?.response?.status
      if (status === 403 || status === 404) {
        setForbidden(true)
        setPanel(null)
      } else setError(err?.code === 'ECONNABORTED' ? 'O servidor demorou para responder.' : apiMessage(err, 'Não deu para carregar.'))
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => {
    if (enabled) load()
  }, [enabled, load])
  return { panel, setPanel, loading, error, forbidden, load }
}

const situation = (p) => (!p.enabled ? 'Desligado' : p.pause?.paused ? 'Pausado' : MODE[p.mode] || 'Ligado')
const draftValues = (d) => (d?.exists ? d.values || Object.fromEntries(d.changes.map((c) => [c.key, c.after])) : {})

export function SdrSystemCard({ enabled }) {
  const navigate = useNavigate()
  const { panel, loading, error, forbidden, load } = useSdrPanel(enabled)
  const [pausing, setPausing] = useState(false)
  if (!enabled || forbidden || (!panel && !error)) return null
  const paused = Boolean(panel?.pause?.paused)
  const count = Object.keys(draftValues(panel?.draft)).length
  return (
    <section className="flex flex-wrap items-center gap-x-4 gap-y-3 border-y border-line py-3.5">
      <div className="min-w-0 flex-1 basis-60">
        <h2 className="text-base font-semibold text-ink">{NAME}</h2>
        {panel ? (
          <>
            <p className="text-sm text-ink2">
              {situation(panel)}. {panel.config?.version ? `Versão ${panel.config.version}` : 'Configuração padrão'}
              {count ? `, ${plural(count, 'mudança não publicada', 'mudanças não publicadas')}` : ''}.
            </p>
            <p className="text-xs text-ink3">{panel.activity?.lastActivityAt ? `Última atividade: ${dayTime(panel.activity.lastActivityAt)}` : 'Sem atividade ainda'}</p>
          </>
        ) : (
          <p className="text-sm text-ink2">{error} Ele continua atendendo normalmente.</p>
        )}
      </div>
      {panel ? (
        <div className="flex gap-2">
          <Button variant="ghost" onClick={() => setPausing(true)}>
            {paused ? 'Retomar' : 'Pausar'}
          </Button>
          <Button variant="secondary" onClick={() => navigate(`${LIST}&sistema=1`)}>
            Abrir
          </Button>
        </div>
      ) : (
        <Button variant="secondary" onClick={load} loading={loading}>
          {loading ? 'Carregando' : 'Tentar de novo'}
        </Button>
      )}
      {pausing && (
        <PauseModal
          paused={paused}
          onClose={() => setPausing(false)}
          onChanged={() => {
            setPausing(false)
            load()
          }}
        />
      )}
    </section>
  )
}

export function SdrSystemScreen() {
  const toast = useToast()
  const { isMobile } = useSidebar()
  const { panel, setPanel, loading, error, forbidden, load } = useSdrPanel(true)
  const [tab, setTab] = useState('config')
  const [open, setOpen] = useState({})
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState({})
  const [win, setWin] = useState(null) // publish | discard | pause | versions | test | scenarios | stop
  const [busy, setBusy] = useState(null)
  const [saveError, setSaveError] = useState(null)
  useHideBottomBar(true)

  const fields = useMemo(() => Object.fromEntries((panel?.sections || []).flatMap((s) => s.items.filter((i) => i.edit).map((i) => [i.edit.key, i]))), [panel])
  const saved = useMemo(() => draftValues(panel?.draft), [panel])
  const unsaved = editing ? [...new Set([...Object.keys(draft), ...Object.keys(saved)])].filter((k) => !sameDraftValue(draft, saved, k)) : []
  const guard = useLeaveGuard(unsaved.length > 0, (url) => url.pathname === '/dashboard/crm' && url.searchParams.has('sistema'))

  if (!panel) {
    return (
      <Page title={NAME} back={LIST}>
        {forbidden ? (
          <ErrorState title="Esta tela não está disponível na sua conta">Volte para Agentes de IA.</ErrorState>
        ) : error && !loading ? (
          <ErrorState onRetry={load}>{error} Ele continua atendendo normalmente.</ErrorState>
        ) : (
          <ListSkeleton rows={8} avatar={false} />
        )}
      </Page>
    )
  }

  const savedCount = Object.keys(saved).length
  const stale = new Set((panel.staleSummaries || []).map((s) => s.id))
  const paused = Boolean(panel.pause?.paused)
  const allOpen = panel.sections.every((s) => open[s.id])
  const close = () => setWin(null)

  const onDraft = (key, value) =>
    setDraft((prev) => {
      const next = { ...prev }
      const put = (k, v) => (sameValue(v, fields[k]?.edit?.value) ? delete next[k] : (next[k] = v))
      if (key === 'regras.passagem') {
        // Mudar o nome de uma regra muda o código dela: a oferta que usa a regra no aceite vai junto.
        const now = (k) => (hasKey(prev, k) ? prev[k] : fields[k]?.edit?.value) || []
        const before = now(key)
        const i = before.length === value.length ? before.findIndex((r, j) => r.key !== value[j].key) : -1
        const from = before[i]?.key
        const offers = now('ofertas.lista')
        if (from && !value.some((r) => r.key === from) && offers.some((o) => o.regra === from)) put('ofertas.lista', offers.map((o) => (o.regra === from ? { ...o, regra: value[i].key } : o)))
      }
      put(key, value)
      return next
    })
  const start = () => {
    setSaveError(null)
    setDraft({ ...saved })
    setEditing(true)
    setTab('config')
  }
  const stop = () => {
    setEditing(false)
    setDraft({})
    setSaveError(null)
    close()
  }
  const save = async () => {
    setBusy('save')
    setSaveError(null)
    try {
      const changes = Object.fromEntries(unsaved.filter((k) => hasKey(draft, k)).map((k) => [k, draft[k]]))
      const { data } = await saveSdrConfigDraft(
        changes,
        unsaved.filter((k) => !hasKey(draft, k)),
      )
      setPanel((prev) => ({ ...prev, draft: data }))
      stop()
      toast.success(data?.exists ? 'Rascunho salvo. Só vale depois de publicar.' : 'O rascunho ficou igual ao que está no ar e foi removido.')
      return true
    } catch (err) {
      setSaveError(apiMessage(err, 'Não deu para salvar o rascunho.'))
      return false
    } finally {
      setBusy(null)
    }
  }
  const discard = async () => {
    setBusy('discard')
    try {
      await discardSdrConfigDraft()
      close()
      toast.success('Mudanças descartadas.')
      await load()
    } catch (err) {
      toast.error(apiMessage(err, 'Não deu para descartar.'))
    } finally {
      setBusy(null)
    }
  }
  const onPublished = async (data) => {
    close()
    toast.success(`Versão ${data?.version} publicada. Vale em até 20 segundos.${data?.inactiveFields?.length ? ` Sem efeito agora: ${data.inactiveFields.map((f) => plain(f.label)).join(', ')}.` : ''}`)
    await load()
  }

  const menu = (
    <Menu
      title={NAME}
      items={[
        isMobile && !editing && { label: savedCount ? 'Editar rascunho' : 'Editar', icon: Pencil, onSelect: start, disabled: panel.draft === null },
        isMobile && { label: 'Testar', icon: FlaskConical, onSelect: () => setWin('test') },
        { label: 'Versões', icon: History, onSelect: () => setWin('versions') },
        !editing && { label: 'Cenários salvos', icon: ListChecks, onSelect: () => setWin('scenarios') },
        { label: allOpen ? 'Recolher tudo' : 'Abrir tudo', icon: allOpen ? ChevronsDownUp : ChevronsUpDown, onSelect: () => (setTab('config'), setOpen(allOpen ? {} : Object.fromEntries(panel.sections.map((s) => [s.id, true])))) },
        !editing && { label: 'Atualizar', icon: RefreshCw, onSelect: load, disabled: loading },
        { divider: true },
        { label: paused ? 'Retomar atendimento' : 'Pausar atendimento', icon: paused ? Play : Pause, onSelect: () => setWin('pause') },
        !editing && savedCount > 0 && { label: 'Descartar mudanças', icon: Undo2, danger: true, onSelect: () => setWin('discard') },
      ]}
    />
  )
  const actions = editing ? (
    <>
      {!isMobile && <span className="pr-1 text-sm text-ink2">{unsaved.length ? plural(unsaved.length, 'mudança não salva', 'mudanças não salvas') : 'Nada mudou ainda'}</span>}
      {!isMobile && (
        <Button variant="ghost" onClick={() => setWin('test')}>
          Testar
        </Button>
      )}
      {!isMobile && (
        <Button variant="ghost" onClick={() => (unsaved.length ? setWin('stop') : stop())}>
          Sair da edição
        </Button>
      )}
      {!isMobile && (
        <Button onClick={save} disabled={!unsaved.length} loading={busy === 'save'}>
          {busy === 'save' ? 'Salvando' : 'Salvar rascunho'}
        </Button>
      )}
      {menu}
    </>
  ) : (
    <>
      {!isMobile && savedCount > 0 && <span className="pr-1 text-sm text-ink2">{plural(savedCount, 'mudança não publicada', 'mudanças não publicadas')}</span>}
      {!isMobile && (
        <Button variant="ghost" onClick={() => setWin('test')}>
          <FlaskConical size={18} strokeWidth={1.6} aria-hidden /> Testar
        </Button>
      )}
      {!isMobile && (
        <Button variant={savedCount ? 'secondary' : 'primary'} onClick={start} disabled={panel.draft === null}>
          Editar
        </Button>
      )}
      {savedCount > 0 && (
        <Button variant={isMobile ? 'ghost' : 'primary'} className={isMobile ? '!px-2 !text-go' : ''} onClick={() => setWin('publish')}>
          Publicar
        </Button>
      )}
      {menu}
    </>
  )

  return (
    <Page
      title={NAME}
      back={LIST}
      actions={actions}
      tabs={
        <Tabs
          label={NAME}
          active={tab}
          onChange={setTab}
          tabs={[
            { id: 'config', label: 'Configuração' },
            { id: 'activity', label: 'Atividade' },
          ]}
        />
      }
    >
      <div className="space-y-6 pt-4 lg:max-w-[760px]">
        <PauseNotice pause={panel.pause} onResume={() => setWin('pause')} />
        {error && <Callout tone="error">{error} O que aparece aqui pode estar antigo.</Callout>}
        {tab === 'activity' ? (
          <SdrActivity activity={panel.activity} />
        ) : (
          <>
            <div className="max-w-[68ch] space-y-1 text-sm text-ink2">
              {editing ? (
                <p>Você está no rascunho. Nada muda no atendimento até publicar.</p>
              ) : (
                <>
                  <p>
                    {situation(panel)}. {panel.config?.version ? `Versão ${panel.config.version}, ${plural(panel.config.changedFields, 'campo diferente', 'campos diferentes')} do padrão` : 'Configuração padrão'}. Dados de {dayTime(panel.generatedAt)}.
                  </p>
                  <p>Ligar, desligar e trocar o modo é feito pelo suporte.</p>
                </>
              )}
            </div>
            {saveError && <Callout tone="error">{saveError}</Callout>}
            {panel.draft === null && <Callout tone="error">Não deu para ler o rascunho. Atualize antes de editar.</Callout>}
            {!editing && savedCount > 0 && (
              <Callout>
                {plural(savedCount, 'mudança guardada', 'mudanças guardadas')} por {panel.draft.updatedBy}
                {panel.draft.channel === 'mcp' ? ', pelo Claude' : ''}. Último salvamento: {dayTime(panel.draft.updatedAt)}.
                {panel.draft.stale && ` Começou ${panel.draft.baseVersion ? `na versão ${panel.draft.baseVersion}` : 'na configuração padrão'}, que já não está no ar.`}
              </Callout>
            )}
            {!editing &&
              panel.draft?.warnings?.map((w) => (
                <Callout key={w} tone="warn">
                  {plain(w)}
                </Callout>
              ))}
            {stale.size > 0 && <Callout tone="warn">{plural(stale.size, 'resumo desta tela pode estar antigo', 'resumos desta tela podem estar antigos')}. Os itens estão marcados.</Callout>}
            <div>
              {panel.sections.map((s) => (
                <section key={s.id} className="border-t border-line last:border-b">
                  <h2>
                    <button type="button" aria-expanded={Boolean(open[s.id])} onClick={() => setOpen((p) => ({ ...p, [s.id]: !p[s.id] }))} className="flex min-h-14 w-full items-center gap-3 py-2 text-left focus-visible:-outline-offset-2">
                      <span className="min-w-0 flex-1 text-sm font-semibold text-ink max-lg:text-base">{plain(s.title)}</span>
                      <ChevronDown size={20} strokeWidth={1.6} className={`shrink-0 text-ink3 transition-transform duration-[120ms] ${open[s.id] ? 'rotate-180' : ''}`} aria-hidden />
                    </button>
                  </h2>
                  {open[s.id] && (
                    <div className="pb-6 pt-1">
                      {s.items.map((item) => (
                        <PanelItem key={item.label} item={item} stale={item.mirror ? stale.has(item.mirror) : false} editing={editing} draft={editing ? draft : saved} saved={saved} onDraft={onDraft} />
                      ))}
                    </div>
                  )}
                </section>
              ))}
            </div>
          </>
        )}
      </div>

      {isMobile && editing && (
        <div data-selection-bar className="sticky bottom-0 z-20 -mx-4 mt-8 flex gap-2 border-t border-line bg-bg px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-3">
          <Button variant="secondary" onClick={() => (unsaved.length ? setWin('stop') : stop())}>
            Sair
          </Button>
          <Button className="flex-1" onClick={save} disabled={!unsaved.length} loading={busy === 'save'}>
            {busy === 'save' ? 'Salvando' : 'Salvar rascunho'}
          </Button>
        </div>
      )}

      {win === 'publish' && <PublishModal onClose={close} fields={fields} onPublished={onPublished} />}
      {win === 'pause' && (
        <PauseModal
          paused={paused}
          onClose={close}
          onChanged={() => {
            close()
            load()
          }}
        />
      )}
      {win === 'versions' && <VersionsModal onClose={close} fields={fields} onRestored={load} />}
      {win === 'test' && <TestModal onClose={close} fields={fields} draft={editing ? draft : saved} />}
      <Modal isOpen={win === 'scenarios'} onClose={close} title="Cenários salvos" size="lg">
        {win === 'scenarios' && <AgentScenarios api={sdrScenarios} />}
      </Modal>
      <ConfirmModal
        isOpen={win === 'discard'}
        onClose={close}
        onConfirm={discard}
        loading={busy === 'discard'}
        loadingLabel="Descartando"
        title="Descartar mudanças"
        message={`${plural(savedCount, 'mudança do rascunho some', 'mudanças do rascunho somem')} e não volta. O que está no ar não muda.`}
        confirmLabel="Descartar mudanças"
      />
      <ConfirmModal
        isOpen={win === 'stop' || guard.asking}
        onClose={win === 'stop' ? close : guard.stay}
        onConfirm={win === 'stop' ? stop : guard.leave}
        title="Sair sem salvar"
        message="O que você mudou desde o último salvamento se perde. O rascunho já salvo continua guardado."
        confirmLabel="Sair sem salvar"
      />
    </Page>
  )
}

const TYPES = { reply: 'Respondeu', followup: 'Retomou contato', handoff: 'Passou para uma pessoa', error: 'Erro' }

function Events({ rows, empty }) {
  if (!rows?.length) return <p className="text-sm text-ink2">{empty}</p>
  return (
    <ul className="divide-y divide-line border-y border-line">
      {rows.map((r, i) => (
        <li key={`${r.at}-${i}`} className="flex gap-3 py-2.5 text-sm">
          <div className="min-w-0 flex-1">
            <p className="text-ink">
              <b className="font-semibold">{r.name}</b> {r.detail ? '' : TYPES[r.type] || plain(r.type)}
            </p>
            {r.detail && <p className="break-words text-ink2">{plain(r.detail)}</p>}
          </div>
          <span className="v-num shrink-0 text-xs text-ink3">{dayTime(r.at)}</span>
        </li>
      ))}
    </ul>
  )
}

function SdrActivity({ activity }) {
  const c = activity?.conversations || {}
  const f = activity?.followUps || {}
  const n = (v) => (v == null ? 'Sem dado' : Number(v).toLocaleString('pt-BR'))
  return (
    <div className="space-y-9">
      {activity?.loadErrors?.length > 0 && <Callout tone="warn">Parte da atividade não carregou: {activity.loadErrors.join(', ')}</Callout>}
      <Numbers
        cols="lg:grid-cols-5"
        items={[
          ['Atendendo agora', n(c.active)],
          ['Já atendidas', n(c.withState)],
          ['Em pausa de 24 h', n(c.paused)],
          ['Desligadas', n(c.disabled)],
          ['Retomadas marcadas', n(f.pending)],
        ]}
      />
      <section>
        <SectionTitle>Conversas em atendimento</SectionTitle>
        {c.recent?.length ? (
          <ul className="divide-y divide-line border-y border-line">
            {c.recent.map((r) => (
              <li key={r.conversationId}>
                <Link to={`/dashboard/chat?c=${encodeURIComponent(r.conversationId)}`} className="flex min-h-14 items-center gap-3 py-2 text-sm hover:bg-s2">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold text-ink">{r.name}</span>
                    <span className="block text-xs text-ink2">{[r.phone, MODE[r.mode] || r.mode, r.hasEvent && 'reunião marcada'].filter(Boolean).join(', ')}</span>
                  </span>
                  <span className="v-num shrink-0 text-xs text-ink3">{dayTime(r.updatedAt)}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-ink2">Nenhuma conversa em atendimento.</p>
        )}
        {c.blockedHidden ? <p className="mt-2 text-xs text-ink3">{plural(c.blockedHidden, 'conversa', 'conversas')} de telefone bloqueado fora da lista.</p> : null}
      </section>
      <section>
        <SectionTitle>Próximas retomadas de contato</SectionTitle>
        {f.next?.length ? (
          <ul className="divide-y divide-line border-y border-line">
            {f.next.map((r, i) => (
              <li key={`${r.conversationId}-${i}`} className="flex min-h-14 items-center gap-3 py-2 text-sm">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold text-ink">{r.name}</span>
                  <span className="block text-xs text-ink2">{[r.phone, r.touch != null && `mensagem ${r.touch}`, r.hot && 'cliente quente'].filter(Boolean).join(', ')}</span>
                </span>
                <span className="v-num shrink-0 text-xs text-ink3">{dayTime(r.scheduledAt)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-ink2">Nenhuma retomada marcada.</p>
        )}
      </section>
      <section>
        <SectionTitle>Últimos eventos</SectionTitle>
        <Events rows={activity?.events} empty="Nada aconteceu ainda." />
      </section>
      <section>
        <SectionTitle>Últimos erros</SectionTitle>
        <Events rows={activity?.errors} empty="Nenhum erro." />
      </section>
    </div>
  )
}
