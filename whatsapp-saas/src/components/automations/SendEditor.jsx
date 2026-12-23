import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { X } from 'lucide-react'
import { Page } from '../layout/Page.jsx'
import { Button, IconButton } from '../common/Button.jsx'
import { DarkDropdown } from '../common/DarkDropdown.jsx'
import { Input } from '../common/Input.jsx'
import { ConfirmModal } from '../common/Modal.jsx'
import { Notice } from '../common/States.jsx'
import { Segmented } from '../common/Tabs.jsx'
import { Toggle } from '../common/Toggle.jsx'
import { useHideBottomBar } from '../../contexts/SidebarContext.jsx'
import { useAttention } from '../../contexts/AttentionContext.jsx'
import { useMobileLayout } from '../../hooks/useMediaQuery.js'
import { getTemplate } from '../../services/api.js'
import { GroupPicker } from './GroupPicker.jsx'
import { MessageFields } from './MessageFields.jsx'
import { MessagePreview } from './MessagePreview.jsx'
import { useLeaveGuard } from '../common/LeaveGuard.jsx'
import { WEEKDAYS, errText, groupsText, hasMedia, messageLine, scheduleText, sendErrors, sendPayload, suggestName, toLocalInput } from './sendForm.js'

const FREQ = [
  { value: 'now', label: 'Agora', hint: 'Sai assim que você confirmar' },
  { value: 'once', label: 'Uma vez', hint: 'Num dia e hora que você escolher' },
  { value: 'daily', label: 'Todo dia', hint: 'Sempre no mesmo horário' },
  { value: 'weekly', label: 'Toda semana', hint: 'No dia da semana que você escolher' },
]

function Step({ n, title, id, children }) {
  return (
    <section id={id} className="flex gap-4 scroll-mt-24">
      <span className="v-num grid h-[26px] w-[26px] shrink-0 place-items-center rounded-lg border border-go text-sm font-semibold text-go" aria-hidden>{n}</span>
      <div className="min-w-0 flex-1">
        <h2 className="mb-3 text-base font-semibold leading-[26px]">{title}</h2>
        {children}
      </div>
    </section>
  )
}

function WhenFields({ form, set, error, phone, freqs }) {
  const pick = (frequency) => set({ frequency })
  return (
    <div className="space-y-4">
      {phone ? (
        <div role="radiogroup" aria-label="Quando enviar" className="overflow-hidden rounded-xl border border-line bg-s1">
          {freqs.map((f, i) => (
            <button
              key={f.value}
              type="button"
              role="radio"
              aria-checked={form.frequency === f.value}
              onClick={() => pick(f.value)}
              className={`flex min-h-[60px] w-full items-center gap-3 px-3.5 py-2 text-left ${i ? 'border-t border-line' : ''} ${form.frequency === f.value ? 'bg-sel' : ''}`}
            >
              <span className={`grid h-5 w-5 shrink-0 place-items-center rounded-full border-[1.5px] ${form.frequency === f.value ? 'border-go' : 'border-field'}`} aria-hidden>
                {form.frequency === f.value ? <i className="h-2.5 w-2.5 rounded-full bg-go" /> : null}
              </span>
              <span><b className="block font-semibold">{f.label}</b><span className="block text-sm text-ink2">{f.hint}</span></span>
            </button>
          ))}
        </div>
      ) : (
        <Segmented label="Quando enviar" options={freqs} value={form.frequency} onChange={pick} />
      )}
      {form.frequency === 'now' ? null : (
        <div className="flex flex-wrap items-start gap-3">
          {form.frequency === 'once' ? (
            <div className="w-60 max-lg:w-full">
              <Input type="datetime-local" label="Dia e hora" min={toLocalInput(new Date().toISOString())} value={form.scheduledAt} onChange={(e) => set({ scheduledAt: e.target.value })} error={error} />
            </div>
          ) : null}
          {form.frequency === 'weekly' ? (
            <div className="w-44 max-lg:flex-1">
              <span className="mb-1.5 block text-sm font-semibold">Dia</span>
              <DarkDropdown ariaLabel="Dia da semana" value={form.weekday} onChange={(e) => set({ weekday: Number(e.target.value) })} options={WEEKDAYS.map((label, value) => ({ value, label }))} />
            </div>
          ) : null}
          {form.frequency === 'daily' || form.frequency === 'weekly' ? (
            <div className="w-32"><Input type="time" label="Horário" value={form.timeOfDay} onChange={(e) => set({ timeOfDay: e.target.value })} error={error} /></div>
          ) : null}
        </div>
      )}
      {form.frequency === 'now' ? null : <p className="text-xs text-ink3">Horário de São Paulo.</p>}
    </div>
  )
}

/**
 * Editor de envio para grupos: O quê, Grupos, Quando, Revisar.
 * Uma página no computador; um passo por tela no celular.
 * `onSave(payload)` devolve uma promessa; o editor só fecha quando ela dá certo.
 */
export function SendEditor({ initial, mode = 'new', cadence = null, groups, templates, members, onSave, onClose }) {
  const phone = useMobileLayout()
  const navigate = useNavigate()
  const { whatsapp } = useAttention()
  const offline = whatsapp.state === 'off' || whatsapp.state === 'needs_qr'
  const [form, setForm] = useState(initial)
  const [dirty, setDirty] = useState(false)
  const [step, setStep] = useState(0)
  const [shown, setShown] = useState({})
  const [confirming, setConfirming] = useState(false)
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState('')
  const [full, setFull] = useState({})
  useHideBottomBar(phone)

  const set = (patch) => {
    setDirty(true)
    setForm((f) => ({ ...f, ...patch }))
  }
  const groupList = groups.data || []
  const chosen = groupList.filter((g) => form.groupIds.includes(g.id))
  const light = (templates.data || []).find((t) => t.id === form.templateId)
  const template = full[form.templateId] || light
  const content = form.source === 'template' ? template || {} : form
  const now = form.frequency === 'now'
  const errors = useMemo(() => {
    const e = sendErrors(form, groups.data || [])
    // O modelo pode ter sido apagado depois.
    if (form.source === 'template' && form.templateId && templates.data && !templates.data.some((t) => t.id === form.templateId)) e.message = 'Essa mensagem pronta não existe mais. Escolha outra.'
    return e
  }, [form, groups.data, templates.data])

  // A lista vem sem o arquivo: busca o modelo inteiro para a prévia.
  const needsMedia = form.source === 'template' && light && hasMedia(light) && !light.mediaBase64 && !full[light.id] ? light.id : null
  useEffect(() => {
    if (!needsMedia) return undefined
    let live = true
    getTemplate(needsMedia)
      .then((r) => live && r.data.template && setFull((m) => ({ ...m, [needsMedia]: r.data.template })))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [needsMedia])

  const goTo = (n) => {
    setStep(n)
    window.scrollTo(0, 0)
  }
  const { leave, guard } = useLeaveGuard({
    dirty,
    onLeave: onClose,
    onStepBack: () => {
      if (!phone || step === 0) return false
      goTo(step - 1)
      return true
    },
  })

  const order = ['message', 'groups', 'when']
  const freqs = mode === 'new' && !cadence ? FREQ : FREQ.slice(1)
  const visible = Object.fromEntries(order.map((k) => [k, shown[k] ? errors[k] : undefined]))
  const next = () => {
    const key = order[step]
    if (key && errors[key]) return setShown((s) => ({ ...s, [key]: true }))
    goTo(step + 1)
  }
  const submit = () => {
    const bad = order.find((k) => errors[k])
    if (bad) {
      setShown({ message: true, groups: true, when: true })
      if (phone) goTo(order.indexOf(bad))
      else document.getElementById(`envio-${bad}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      return
    }
    if (now) setConfirming(true)
    else save()
  }
  async function save() {
    setSaving(true)
    setFailure('')
    try {
      await onSave(sendPayload({ ...form, groupIds: chosen.map((g) => g.id) }, { template, cadenceId: cadence?.id }))
    } catch (err) {
      setConfirming(false)
      setSaving(false)
      setFailure(errText(err, now ? 'Não deu para enviar.' : 'Não deu para salvar.'))
    }
  }

  const title = mode === 'edit' ? 'Editar envio' : 'Novo envio'
  const submitLabel = now ? 'Enviar agora' : mode === 'edit' ? 'Salvar' : cadence ? 'Adicionar envio' : 'Agendar envio'
  const blocked = now && offline
  const time = form.frequency === 'once' ? form.scheduledAt?.slice(11) : now ? '' : form.timeOfDay
  const incomplete = (form.frequency === 'once' && !form.scheduledAt) || ((form.frequency === 'daily' || form.frequency === 'weekly') && !form.timeOfDay)
  const summary = !chosen.length ? 'Escolha para quais grupos vai.' : `${now ? 'Sai agora' : incomplete ? 'Escolha quando' : scheduleText(form)}, para ${groupsText(chosen.length)}.`

  const messageStep = (
    <div className="space-y-4">
      <Segmented
        label="Como escrever"
        options={[{ value: 'inline', label: 'Escrever' }, { value: 'template', label: 'Usar mensagem pronta' }]}
        value={form.source}
        onChange={(source) => set({ source })}
      />
      {form.source === 'inline' ? (
        <MessageFields value={form} onChange={set} members={members} groupIds={form.groupIds} error={visible.message} />
      ) : templates.error && !templates.data ? (
        <Notice tone="err" action={<Button size="sm" variant="secondary" onClick={templates.reload}>Tentar de novo</Button>}>Não deu para carregar as mensagens prontas.</Notice>
      ) : templates.data && !templates.data.length ? (
        <p className="text-sm text-ink2">Você ainda não tem mensagens prontas. Escreva aqui mesmo e envie.</p>
      ) : (
        <div>
          <DarkDropdown
            ariaLabel="Mensagem pronta"
            placeholder={templates.data ? 'Escolher mensagem' : 'Carregando…'}
            disabled={!templates.data}
            value={form.templateId}
            onChange={(e) => set({ templateId: e.target.value })}
            options={(templates.data || []).map((t) => ({ value: t.id, label: t.name, hint: messageLine(t).slice(0, 80) }))}
          />
          {visible.message ? <p role="alert" className="mt-1.5 text-xs text-err">{visible.message}</p> : null}
        </div>
      )}
    </div>
  )
  const groupStep = <GroupPicker source={groups} value={form.groupIds} onChange={(groupIds) => set({ groupIds })} error={visible.groups} />
  const whenStep = (
    <>
      <WhenFields form={form} set={set} error={visible.when} phone={phone} freqs={freqs} />
      {blocked ? (
        <Notice className="mt-4" title="O WhatsApp está desconectado" action={<Button size="sm" variant="secondary" onClick={() => navigate('/dashboard/connect')}>Conectar</Button>}>
          Conecte para enviar agora, ou escolha outro dia.
        </Notice>
      ) : null}
    </>
  )
  const nameFields = (
    <div className="space-y-4">
      <div className="lg:max-w-[420px]">
        <Input label="Nome" aria-label="Nome do envio" value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder={suggestName(form, form.source === 'template' ? template : null)} maxLength={80} />
        <p className="mt-1.5 text-xs text-ink3">Só você vê. Em branco, usamos o começo da mensagem.</p>
      </div>
      {now ? null : (
        <Toggle checked={form.status === 'ativa'} onChange={(on) => set({ status: on ? 'ativa' : 'pausada' })} label={form.status === 'ativa' ? 'Ligado: sai no horário marcado' : 'Pausado: não sai até você ligar'} />
      )}
    </div>
  )
  const failureNotice = failure ? <Notice tone="err" title={failure} className="mb-5" /> : null
  const overlays = (
    <>
      {guard}
      <ConfirmModal
        isOpen={confirming}
        onClose={() => (saving ? null : setConfirming(false))}
        onConfirm={save}
        loading={saving}
        loadingLabel="Enviando"
        variant="primary"
        title="Enviar agora?"
        message={`Vai para ${groupsText(chosen.length)} agora. Não dá para desfazer.`}
        confirmLabel={`Enviar para ${groupsText(chosen.length)}`}
      >
        <MessagePreview content={content} className="mt-4 max-h-[38vh] overflow-y-auto" />
        <p className="mt-3 text-sm text-ink2">{chosen.slice(0, 5).map((g) => g.name).join(', ')}{chosen.length > 5 ? ` e mais ${chosen.length - 5}` : ''}</p>
      </ConfirmModal>
    </>
  )

  if (phone) {
    const pages = [
      ['O que você quer enviar?', messageStep],
      ['Para quais grupos?', groupStep],
      ['Quando?', whenStep],
      ['Tudo certo?', (
        <div className="space-y-6">
          <div>
            <MessagePreview content={content} time={time} />
            <p className="mt-3 text-[15px] font-medium">{summary}</p>
            <p className="mt-1 text-sm text-ink2">{chosen.map((g) => g.name).join(', ')}</p>
          </div>
          {nameFields}
        </div>
      )],
    ]
    const last = step === pages.length - 1
    return (
      <div className="flex min-h-full flex-1 flex-col">
        <header className="sticky top-[var(--top-h,0px)] z-30 bg-bg px-4 pb-3 pt-[calc(var(--safe-top,0px)+6px)]">
          <div className="flex min-h-11 items-center gap-1">
            <IconButton icon={X} label="Fechar" onClick={leave} className="-ml-3" />
            <h1 className="min-w-0 flex-1 truncate font-semibold">{cadence ? `${title} em ${cadence.name}` : title}</h1>
            <span className="v-num text-sm text-ink2">{step + 1} de {pages.length}</span>
          </div>
          <span className="mt-2 flex h-[3px] gap-1" aria-hidden>
            {pages.map((_, i) => <i key={i} className={`flex-1 ${i <= step ? 'bg-go' : 'bg-track'}`} style={{ transform: 'skewX(-35deg)' }} />)}
          </span>
        </header>
        <div key={step} className="v-fade flex-1 px-4 pb-8 pt-4">
          <h2 className="v-title mb-5 text-2xl leading-8">{pages[step][0]}</h2>
          {failureNotice}
          {pages[step][1]}
        </div>
        <footer data-selection-bar className="sticky bottom-0 z-20 flex gap-2 border-t border-line bg-bg px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-3">
          {step ? <Button size="lg" variant="secondary" onClick={() => goTo(step - 1)}>Voltar</Button> : null}
          <Button size="lg" className="min-w-0 flex-1" onClick={last ? submit : next} loading={saving && !confirming} disabled={blocked && step >= 2}>{last ? submitLabel : 'Continuar'}</Button>
        </footer>
        {overlays}
      </div>
    )
  }

  return (
    <Page
      title={cadence ? `${title} em ${cadence.name}` : title}
      back={leave}
      actions={<Button onClick={submit} loading={saving && !confirming} disabled={blocked}>{submitLabel}</Button>}
    >
      {failureNotice}
      <div className="grid grid-cols-[minmax(0,1fr)_360px] items-start gap-12 max-[1180px]:grid-cols-[minmax(0,1fr)_300px] max-[1180px]:gap-8">
        <div className="max-w-[760px] space-y-9">
          <Step n={1} id="envio-message" title="O que enviar">{messageStep}</Step>
          <Step n={2} id="envio-groups" title="Para quais grupos">{groupStep}</Step>
          <Step n={3} id="envio-when" title="Quando">{whenStep}</Step>
          <Step n={4} title="Como chamar">{nameFields}</Step>
        </div>
        <aside className="sticky top-[calc(var(--top-h,0px)+76px)]">
          <h2 className="mb-3 text-base font-semibold leading-[26px]">Como o grupo recebe</h2>
          <MessagePreview content={content} time={time} />
          <p className="mt-3 text-sm text-ink2" aria-live="polite">{summary}</p>
        </aside>
      </div>
      {overlays}
    </Page>
  )
}
