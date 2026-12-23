import { useMemo, useRef, useState } from 'react'
import { ChevronDown, Pencil, Play, X } from 'lucide-react'
import { Page } from '../../layout/Page.jsx'
import { Button, IconButton } from '../../common/Button.jsx'
import { Input } from '../../common/Input.jsx'
import { Notice } from '../../common/States.jsx'
import { FlowActionsEditor } from '../FlowActionsEditor.jsx'
import { FlowPreview } from '../FlowPreview.jsx'
import { FlowTestModal } from '../FlowTester.jsx'
import { serverMessage } from '../funnel/funnelHelpers.js'
import { FlowOptions } from './FlowOptions.jsx'
import { FlowTriggerFields } from './FlowTriggerFields.jsx'
import { extrasOf, flowPayload, flowProblems, inlineTag, optionsSentence, triggerSentence } from './flowText.js'
import { useLeaveGuard } from '../../common/LeaveGuard.jsx'
import { useHideBottomBar, useSidebar } from '../../../contexts/SidebarContext.jsx'
import { useMediaQuery } from '../../../hooks/useMediaQuery.js'
import { createCrmFlow, updateCrmFlow } from '../../../services/api.js'

const TITLES = ['Quando começa?', 'O que enviar?', 'Tudo certo?']

function Step({ n, title, action, children }) {
  return (
    <section className="flex gap-4">
      <span className="v-num grid h-[26px] w-[26px] shrink-0 place-items-center rounded-lg border border-go text-sm font-semibold text-go" aria-hidden>{n}</span>
      <div className="min-w-0 flex-1">
        <div className="mb-2.5 flex min-h-[26px] items-center">
          <h2 className="flex-1 text-base font-semibold leading-[26px]">{title}</h2>
          {action}
        </div>
        {children}
      </div>
    </section>
  )
}

/** Nome do fluxo no lugar do título: clica e escreve. */
function NameField({ value, onChange, placeholder }) {
  return (
    <label className="group relative block w-full max-w-[560px]">
      <span className="sr-only">Nome do fluxo</span>
      <input value={value} maxLength={80} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} className="v-title -ml-2 h-9 w-full rounded-lg border border-transparent bg-transparent pl-2 pr-9 text-2xl leading-8 text-ink outline-none placeholder:text-ink3 hover:border-line focus:border-go focus-visible:outline-none max-lg:h-11 max-lg:text-lg" />
      <Pencil size={16} strokeWidth={1.6} className="pointer-events-none absolute right-5 top-1/2 -translate-y-1/2 text-ink3 opacity-0 group-focus-within:!opacity-0 group-hover:opacity-100" aria-hidden />
    </label>
  )
}

/**
 * Editor de fluxo: Quando, Fazer, Mais opções. Uma página no computador; três passos no celular.
 * O erro ao salvar fica aqui, com o que falta marcado.
 */
export function FlowEditor({ initial, ctx, metaFailed, onRetryMeta, waConnected, onClose, onSaved }) {
  const phone = useMediaQuery('(max-width: 767px)')
  const { isMobile } = useSidebar()
  const [form, setForm] = useState(initial)
  const [dirty, setDirty] = useState(false)
  const [step, setStep] = useState(0)
  const [tried, setTried] = useState(false)
  const [more, setMore] = useState(false)
  const [saving, setSaving] = useState('')
  const [failure, setFailure] = useState('')
  const [testing, setTesting] = useState(false)
  const root = useRef(null)
  useHideBottomBar(isMobile)

  const { tags, stages, agents } = ctx
  const set = (patch) => {
    setDirty(true)
    setForm((f) => ({ ...f, ...patch }))
  }
  const problems = useMemo(() => flowProblems(form, ctx), [form, ctx])
  const shown = tried ? problems : { trigger: '', extras: {}, actions: {}, steps: '' }
  const tagAt = extrasOf(form).indexOf(inlineTag(form))
  const hiddenExtra = Object.keys(problems.extras).some((i) => Number(i) !== tagAt)
  const sentence = triggerSentence(form, ctx)
  const autoName = sentence.replace(/^Quando /, '').replace(/^./, (c) => c.toUpperCase())

  const goTo = (n) => {
    setStep(n)
    window.scrollTo(0, 0)
  }
  const { leave, guard } = useLeaveGuard({
    message: 'As mudanças neste fluxo se perdem.',
    dirty,
    onLeave: onClose,
    onStepBack: () => {
      if (!phone || step === 0) return false
      goTo(step - 1)
      return true
    },
  })

  /** Marca o que falta e leva até lá. Devolve true quando está tudo certo. */
  const check = () => {
    if (!problems.count) return true
    setTried(true)
    if (hiddenExtra) setMore(true)
    if (phone) {
      if (problems.trigger || problems.extras[tagAt]) goTo(0)
      else if (problems.steps || Object.keys(problems.actions).length) goTo(1)
    }
    setTimeout(() => root.current?.querySelector('[data-problem]')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 60)
    return false
  }
  const next = () => {
    const bad = step === 0 ? problems.trigger || problems.extras[tagAt] : problems.steps || Object.keys(problems.actions).length
    if (bad) check()
    else {
      setTried(false)
      goTo(step + 1)
    }
  }
  const save = async (enabled) => {
    if (saving || !check()) return
    setSaving(enabled && !initial.enabled ? 'ligar' : 'salvar')
    setFailure('')
    try {
      const payload = flowPayload(form, ctx, enabled)
      const { data } = form.id ? await updateCrmFlow(form.id, payload) : await createCrmFlow(payload)
      onSaved(data.flow, enabled && !initial.enabled)
    } catch (err) {
      setSaving('')
      const text = serverMessage(err, 'Não deu para salvar o fluxo.')
      setFailure(text === 'Fluxo inválido.' ? 'Não deu para salvar o fluxo. Confira o que está preenchido.' : text)
      window.scrollTo({ top: 0, behavior: 'smooth' })
    }
  }

  const on = Boolean(initial.enabled)
  const size = phone ? 'lg' : 'md'
  const testButton = (
    <Button variant="secondary" size={size} onClick={() => check() && setTesting(true)}>
      <Play size={18} strokeWidth={1.6} aria-hidden /> Testar
    </Button>
  )
  const saveButton = (className) => (
    <Button variant={on ? 'primary' : 'secondary'} size={size} className={className} loading={saving === 'salvar'} disabled={Boolean(saving)} onClick={() => save(on)}>
      Salvar
    </Button>
  )
  const turnOnButton = (className) =>
    on ? null : (
      <Button size={size} className={className} loading={saving === 'ligar'} disabled={Boolean(saving)} onClick={() => save(true)}>
        Salvar e ligar
      </Button>
    )

  const notices = (
    <>
      {failure ? <Notice tone="err" title={failure} className="mb-5">Nada do que você escreveu se perdeu.</Notice> : null}
      {metaFailed ? (
        <Notice tone="err" className="mb-5" action={<Button size="sm" variant="secondary" onClick={onRetryMeta}>Tentar de novo</Button>}>
          Não deu para carregar as etapas e as tags.
        </Notice>
      ) : null}
    </>
  )
  const when = <FlowTriggerFields form={form} set={set} tags={tags} stages={stages} error={shown.trigger} extraError={shown.extras[tagAt]} />
  const steps = <FlowActionsEditor actions={form.actions} tags={tags} stages={stages} agents={agents} onChange={(actions) => set({ actions })} problems={shown.actions} empty={shown.steps} />
  const options = more ? <FlowOptions form={form} set={set} tags={tags} stages={stages} errors={shown.extras} /> : <p className="text-sm text-ink2">{optionsSentence(form, ctx)}</p>
  const preview = <FlowPreview flow={form} tags={tags} stages={stages} agents={agents} />
  const testNote = waConnected ? 'Testar envia de verdade para a conversa que você escolher.' : 'Conecte o WhatsApp para testar.'
  const overlays = (
    <>
      {guard}
      <FlowTestModal isOpen={testing} onClose={() => setTesting(false)} payload={testing ? flowPayload(form, ctx) : null} ctx={ctx} waConnected={waConnected} />
    </>
  )
  const moreButton = (
    <button type="button" aria-expanded={more} onClick={() => setMore((v) => !v)} className="flex min-h-9 w-full items-center gap-3 rounded-lg text-left text-base font-semibold max-lg:min-h-11">
      <span className="flex-1">Mais opções</span>
      <ChevronDown size={20} strokeWidth={1.6} className={`mr-2 text-ink2 transition-transform duration-[120ms] ${more ? 'rotate-180' : ''}`} aria-hidden />
    </button>
  )

  if (phone) {
    return (
      <div ref={root} className="flex min-h-full flex-1 flex-col">
        <header className="sticky top-[var(--top-h,0px)] z-30 border-b border-line bg-bg px-4 pb-3 pt-[calc(var(--safe-top,0px)+6px)]">
          <div className="flex min-h-11 items-center gap-1">
            <IconButton icon={X} label="Fechar" onClick={leave} className="-ml-3" />
            <h1 className="min-w-0 flex-1 truncate text-base font-semibold">{form.id ? form.name || 'Editar fluxo' : 'Novo fluxo'}</h1>
            <span className="v-num text-sm text-ink2">{step + 1} de 3</span>
          </div>
          <span className="mt-2 flex h-[3px] gap-1" aria-hidden>
            {TITLES.map((t, i) => (
              <i key={t} className={`flex-1 ${i <= step ? 'bg-go' : 'bg-track'}`} style={{ transform: 'skewX(-35deg)' }} />
            ))}
          </span>
        </header>
        <div key={step} className="flex-1 px-4 pb-8 pt-5">
          <h2 className="v-title text-2xl leading-8">{TITLES[step]}</h2>
          <p className="mb-5 mt-1 text-[15px] leading-[22px] text-ink2">{step === 0 ? 'Escolha o que faz o fluxo começar.' : `${sentence}.`}</p>
          {notices}
          {step === 0 ? when : null}
          {step === 1 ? steps : null}
          {step === 2 ? (
            <div className="space-y-7">
              <div>
                {preview}
                <div className="mt-3 flex items-center gap-3">
                  {testButton}
                  <p className="min-w-0 flex-1 text-xs text-ink3">{testNote}</p>
                </div>
              </div>
              <Input label="Nome do fluxo" value={form.name} maxLength={80} placeholder={autoName} onChange={(e) => set({ name: e.target.value })} />
              <div className="border-t border-line pt-3">
                {moreButton}
                <div className="mt-1">{options}</div>
              </div>
            </div>
          ) : null}
        </div>
        <footer data-selection-bar className="sticky bottom-0 z-20 grid gap-2 border-t border-line bg-bg px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-3">
          {step < 2 ? (
            <div className="flex gap-2">
              {step ? <Button size="lg" variant="secondary" onClick={() => goTo(step - 1)}>Voltar</Button> : null}
              <Button size="lg" className="min-w-0 flex-1" onClick={next}>Continuar</Button>
            </div>
          ) : (
            <>
              {turnOnButton('w-full')}
              <div className="flex gap-2">
                <Button size="lg" variant="secondary" className="flex-1" onClick={() => goTo(1)}>Voltar</Button>
                {saveButton('flex-1')}
              </div>
            </>
          )}
        </footer>
        {overlays}
      </div>
    )
  }

  return (
    <Page
      docTitle={form.name || 'Novo fluxo'}
      title={<NameField value={form.name} onChange={(name) => set({ name })} placeholder={form.id ? autoName : 'Nome do fluxo'} />}
      back={leave}
      actions={
        <>
          <span className="mr-1 text-xs text-ink3">{on ? 'Ligado' : 'Desligado'}</span>
          {testButton}
          {saveButton()}
          {turnOnButton()}
        </>
      }
    >
      <div ref={root}>
        {notices}
        <div className="grid items-start gap-x-12 gap-y-9 lg:grid-cols-[minmax(0,1fr)_360px] lg:max-xl:grid-cols-[minmax(0,1fr)_300px] lg:max-xl:gap-x-8">
          <div className="space-y-8">
            <Step n={1} title="Quando">{when}</Step>
            <Step n={2} title="Fazer">{steps}</Step>
            <section className="flex gap-4">
              <span className="v-num mt-[5px] grid h-[26px] w-[26px] shrink-0 place-items-center rounded-lg border border-go text-sm font-semibold text-go" aria-hidden>3</span>
              <div className="min-w-0 flex-1">
                <h2>{moreButton}</h2>
                <div className={more ? 'mt-3' : 'mt-1'}>{options}</div>
              </div>
            </section>
          </div>
          <aside className="lg:sticky lg:top-[calc(var(--top-h,0px)+76px)] lg:max-h-[calc(100dvh-var(--top-h,0px)-96px)] lg:overflow-y-auto vg-scrollbar">
            <h2 className="mb-2.5 text-base font-semibold leading-[26px]">Como o cliente recebe</h2>
            {preview}
            <p className="mt-3 text-sm text-ink2">{testNote}</p>
          </aside>
        </div>
      </div>
      {overlays}
    </Page>
  )
}
