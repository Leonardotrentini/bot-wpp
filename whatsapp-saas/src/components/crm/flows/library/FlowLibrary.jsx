import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight, Copy, Megaphone, MessageCircle, UsersRound } from 'lucide-react'
import { Button } from '../../../common/Button.jsx'
import { Input } from '../../../common/Input.jsx'
import { Modal } from '../../../common/Modal.jsx'
import { Select } from '../../../common/Select.jsx'
import { Notice } from '../../../common/States.jsx'
import { Segmented, Tabs } from '../../../common/Tabs.jsx'
import { Page } from '../../../layout/Page.jsx'
import { useToast } from '../../../../contexts/ToastContext.jsx'
import { createCrmTag, createTemplate } from '../../../../services/api.js'
import { serverMessage } from '../../funnel/funnelHelpers.js'
import { flowToForm } from '../flowText.js'
import { compile, fill, findStage, findTag, manualTag, missingFields, stageLabel, tagsOf } from './compile.js'
import { NICHES } from './niches.js'
import { FLOWS, GOALS, GROUP_POSTS, STEPS } from './templates.js'

const ICON = { x1: MessageCircle, anuncio: Megaphone, grupo: UsersRound }
const TAG_COLOR = '#64748b'
const listOf = (goal) => (goal === 'grupo' ? GROUP_POSTS : FLOWS.filter((t) => t.goal === goal))

/** Segmento e respostas ficam neste aparelho, para não digitar o pedido mínimo em cada modelo. */
function useSaved(userId) {
  const key = `vesto:flow-library:${userId || 'anon'}`
  const [saved, setSaved] = useState(() => {
    try {
      const x = JSON.parse(localStorage.getItem(key))
      return { niche: NICHES.some((n) => n.id === x?.niche) ? x.niche : '', values: x?.values || {} }
    } catch {
      return { niche: '', values: {} }
    }
  })
  const save = (patch) =>
    setSaved((old) => {
      const next = { ...old, ...patch }
      try {
        localStorage.setItem(key, JSON.stringify(next))
      } catch {
        // Sem espaço no aparelho: vale só até fechar a tela.
      }
      return next
    })
  return [saved, save]
}

/** Entrada da biblioteca, embaixo da lista de fluxos. */
export function LibraryEntry({ onOpen }) {
  return (
    <section className="mt-9 max-lg:mt-7">
      <h2 className="mb-3 text-base font-semibold max-lg:mb-2">Comece por um modelo</h2>
      <ul className="grid gap-3 lg:grid-cols-3 max-lg:gap-0">
        {GOALS.map((goal) => {
          const Icon = ICON[goal.id]
          return (
            <li key={goal.id} className="max-lg:border-t max-lg:border-line">
              <button type="button" onClick={() => onOpen(goal.id)} className="flex h-full w-full items-center gap-3 rounded-xl border border-line bg-s1 px-3 py-3 text-left hover:bg-s2 max-lg:min-h-[59px] max-lg:rounded-lg max-lg:border-0 max-lg:bg-transparent max-lg:px-0 max-lg:py-2">
                <Icon size={20} strokeWidth={1.6} className="shrink-0 text-ink2" aria-hidden />
                <span className="min-w-0 flex-1 text-sm max-lg:text-[15px]">
                  <span className="block font-semibold">{goal.name}</span>
                  <span className="mt-0.5 block text-ink2 max-lg:text-sm">{goal.hint}</span>
                </span>
                <span className="v-num shrink-0 text-xs text-ink3">{listOf(goal.id).length} modelos</span>
                <ChevronRight size={18} strokeWidth={1.6} className="shrink-0 text-ink3" aria-hidden />
              </button>
            </li>
          )
        })}
      </ul>
      <p className="mt-2.5 text-xs text-ink3">Os modelos nascem desligados. Você revisa o texto antes de ligar.</p>
    </section>
  )
}

export function FlowLibrary({ userId, initialGoal = 'x1', ctx, flows, metaFailed, onRetryMeta, onTags, onBack, onUse }) {
  const [saved, save] = useSaved(userId)
  const [goal, setGoal] = useState(initialGoal)
  const [step, setStep] = useState(STEPS[0].id)
  const [open, setOpen] = useState(null)
  const all = listOf(goal)
  const shown = goal === 'x1' ? all.filter((t) => t.step === step) : all

  return (
    <Page title="Modelos prontos" back={onBack} contentClassName="lg:max-w-[980px]">
      <div className="mb-5 flex flex-wrap items-end gap-x-4 gap-y-3">
        <Segmented label="Para que é" value={goal} onChange={setGoal} options={GOALS.map((x) => ({ value: x.id, label: x.name }))} className="max-lg:w-full" />
        <Select label="Seu segmento" value={saved.niche} onChange={(e) => save({ niche: e.target.value })} className="w-full lg:w-[260px]">
          <option value="">Escolha o segmento</option>
          {NICHES.map((n) => (
            <option key={n.id} value={n.id}>{n.name}</option>
          ))}
        </Select>
      </div>
      {metaFailed && goal !== 'grupo' ? (
        <Notice title="Não deu para carregar suas tags e etapas" action={<Button variant="secondary" onClick={onRetryMeta}>Tentar de novo</Button>} className="mb-4">
          Sem elas, o modelo não consegue apontar para a tag certa.
        </Notice>
      ) : null}
      {goal === 'x1' ? <Tabs label="Etapa do atendimento" active={step} onChange={setStep} tabs={STEPS.map((s) => ({ id: s.id, label: s.name }))} className="mb-4" /> : null}
      <ul className="overflow-hidden rounded-xl border border-line bg-s1 max-lg:rounded-none max-lg:border-x-0 max-lg:border-t-0 max-lg:bg-transparent">
        {shown.map((t) => {
          const tags = t.text ? [] : tagsOf(t)
          return (
            <li key={t.id} className="border-t border-line first:border-t-0">
              <button type="button" onClick={() => setOpen(t)} className="flex w-full items-center gap-4 px-4 py-3 text-left hover:bg-s2 focus-visible:-outline-offset-2 max-lg:min-h-[59px] max-lg:px-0">
                <span className="min-w-0 flex-1 text-sm leading-5 max-lg:text-[15px]">
                  <span className="block font-semibold">{t.name}</span>
                  <span className="block text-ink2 max-lg:text-sm">{t.when}</span>
                </span>
                {tags.length ? <span className="w-[220px] shrink-0 truncate text-right text-xs text-ink3 max-lg:hidden">{tags.length === 1 ? 'Tag' : 'Tags'}: {tags.join(', ')}</span> : null}
                <ChevronRight size={18} strokeWidth={1.6} className="shrink-0 text-ink3" aria-hidden />
              </button>
            </li>
          )
        })}
      </ul>
      {open ? (
        <TemplateModal
          key={open.id}
          template={open}
          saved={saved}
          save={save}
          ctx={ctx}
          flows={flows}
          blocked={metaFailed && !open.text}
          onTags={onTags}
          onClose={() => setOpen(null)}
          onPick={(id) => setOpen(FLOWS.find((t) => t.id === id))}
          onUse={onUse}
        />
      ) : null}
    </Page>
  )
}

const waitText = ([n, unit]) => (unit === 'seconds' ? `${n} segundos depois` : unit === 'minutes' ? `${n} minuto${n > 1 ? 's' : ''} depois` : `${n} hora${n > 1 ? 's' : ''} depois`)
function stepText(a, ctx) {
  const wait = a.wait && a.wait[1] !== 'seconds' ? `, ${waitText(a.wait)}` : ''
  if (a.por) return `Põe a tag ${findTag(a.por, ctx.tags)?.name || a.por}${wait}`
  if (a.tirar) return `Tira a tag ${findTag(a.tirar, ctx.tags)?.name || a.tirar}${wait}`
  if (a.parar) return `Para todos os fluxos deste contato${wait}`
  if (a.mover) {
    const stage = findStage(a.mover, ctx.stages)
    return stage ? `Move para ${stage.name}${wait}` : `Move para a etapa de ${stageLabel(a.mover)} (sua conta não tem, então este passo fica de fora)`
  }
  return ''
}

/** O texto como chega no WhatsApp. Lacuna que falta preencher aparece marcada. */
function Bubble({ text, fields }) {
  const parts = text.replace(/\{primeiro_nome\}/g, 'Ana').split(/(<[a-z_0-9]+>)/)
  return (
    <p className="whitespace-pre-wrap break-words rounded-xl border border-line bg-s1 px-3.5 py-2.5 text-sm leading-5">
      {parts.map((p, i) => {
        const field = p.startsWith('<') ? fields.find((f) => `<${f.id}>` === p) : null
        return field ? <span key={i} className="rounded bg-sel px-1 text-warn">{field.label.toLowerCase()}</span> : p
      })}
    </p>
  )
}

function TemplateModal({ template: t, saved, save, ctx, flows, blocked, onTags, onClose, onPick, onUse }) {
  const toast = useToast()
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const group = Boolean(t.text)
  const { niche, values } = saved
  const fields = t.fields || []
  const missing = missingFields(t, values)
  // Só pede o segmento quando o texto muda com ele.
  const askNiche = !niche && /<(peca|pecas|uso|mostra|medida)>/.test(group ? t.text : t.actions.map((a) => a.msg || '').join(' '))
  const text = (s) => fill(s, { niche, values })
  const tags = useMemo(() => (group ? [] : tagsOf(t).map((name) => ({ name, found: findTag(name, ctx.tags) }))), [group, t, ctx.tags])
  const byHand = group ? null : manualTag(t)
  const pairs = (t.pairs || []).map((id) => FLOWS.find((x) => x.id === id)).filter((x) => x && !flows.some((f) => f.name === x.name))
  const twin = t.trigger?.type === 'new_conversation' ? flows.find((f) => f.enabled && f.trigger?.type === 'new_conversation') : null
  const set = (id, value) => save({ values: { ...values, [id]: value } })

  const use = async () => {
    setTried(true)
    if (missing.length || askNiche) return
    setBusy(true)
    try {
      if (group) {
        await createTemplate({ name: t.name, body: text(t.text), mediaType: 'none', linkPreview: true })
        setDone(true)
        return
      }
      let all = ctx.tags
      try {
        for (const x of tags.filter((y) => !y.found)) {
          const { data } = await createCrmTag({ name: x.name, color: TAG_COLOR })
          all = [...all, data.tag]
        }
      } finally {
        // Se uma tag falhar no meio, as já criadas não são pedidas de novo.
        if (all !== ctx.tags) onTags(all)
      }
      onUse(flowToForm(compile(t, { tags: all, stages: ctx.stages, niche, values })))
    } catch (err) {
      toast.error(serverMessage(err, group ? 'Não deu para salvar o texto.' : 'Não deu para montar o fluxo.'))
    } finally {
      setBusy(false)
    }
  }
  const copy = async () => {
    setTried(true)
    if (missing.length || askNiche) return
    try {
      await navigator.clipboard.writeText(text(t.text))
      toast.success('Texto copiado.')
    } catch {
      toast.error('O navegador não deixou copiar. Selecione o texto e copie.')
    }
  }

  return (
    <Modal
      isOpen
      onClose={busy ? () => {} : onClose}
      title={t.name}
      size="lg"
      footer={
        done ? (
          <Button onClick={onClose}>Fechar</Button>
        ) : (
          <>
            {group ? <Button variant="secondary" onClick={copy}><Copy size={16} strokeWidth={1.8} aria-hidden /> Copiar</Button> : null}
            <Button onClick={use} loading={busy} disabled={blocked}>{group ? 'Salvar em modelos' : 'Montar este fluxo'}</Button>
          </>
        )
      }
    >
      <p className="text-sm text-ink2">{t.when}</p>
      <p className="mt-2 text-sm">{t.why}</p>

      {done ? (
        <p role="status" className="mt-5 rounded-xl border border-line bg-s1 px-4 py-3 text-sm">
          Salvo. Escolha os grupos e o horário em <Link to="/dashboard/automations/library" className="font-semibold underline">Modelos de mensagem</Link>.
        </p>
      ) : (
        <>
          {askNiche ? (
            <Select label="Seu segmento" value="" onChange={(e) => save({ niche: e.target.value })} className="mt-5 w-full" error={tried ? 'Escolha o segmento. O texto muda com ele.' : undefined}>
              <option value="">Escolha o segmento</option>
              {NICHES.map((n) => (
                <option key={n.id} value={n.id}>{n.name}</option>
              ))}
            </Select>
          ) : null}
          {fields.length ? (
            <div className="mt-5 grid gap-3.5">
              {fields.map((f) => (
                <Input key={f.id} label={f.label} value={values[f.id] || ''} placeholder={`Ex.: ${f.example}`} maxLength={400} onChange={(e) => set(f.id, e.target.value)} error={tried && missing.includes(f) ? 'Preencha para o texto não sair com buraco.' : undefined} />
              ))}
            </div>
          ) : null}

          <h3 className="mb-2 mt-6 text-sm font-semibold">{group ? 'Texto' : 'O que acontece'}</h3>
          {group ? (
            <Bubble text={text(t.text)} fields={fields} />
          ) : (
            <ol className="grid gap-2.5">
              {t.actions.map((a, i) => (
                <li key={i} className="text-sm">
                  {a.msg ? (
                    <>
                      {a.wait ? <span className="mb-1 block text-xs text-ink3">{waitText(a.wait)}</span> : null}
                      <Bubble text={text(a.msg)} fields={fields} />
                    </>
                  ) : (
                    <span className="text-ink2">{stepText(a, ctx)}</span>
                  )}
                </li>
              ))}
            </ol>
          )}

          {tags.length ? (
            <>
              <h3 className="mb-2 mt-6 text-sm font-semibold">Tags deste modelo</h3>
              <ul className="grid gap-1 text-sm">
                {tags.map((x) => (
                  <li key={x.name} className="flex justify-between gap-3">
                    <span>{x.found?.name || x.name}</span>
                    <span className="shrink-0 text-ink3">{x.found ? 'você já tem' : 'vou criar'}</span>
                  </li>
                ))}
              </ul>
              {byHand ? <p className="mt-2 text-sm text-ink2">Quem põe a tag {findTag(byHand, ctx.tags)?.name || byHand} é você ou a sua equipe, na conversa.</p> : null}
            </>
          ) : null}
          {pairs.length ? (
            <p className="mt-5 text-sm text-ink2">
              Funciona junto com{' '}
              {pairs.map((p, i) => (
                <span key={p.id}>
                  {i ? ' e ' : ''}
                  <button type="button" onClick={() => onPick(p.id)} className="font-semibold text-ink underline">{p.name}</button>
                </span>
              ))}
              . Monte esse também.
            </p>
          ) : null}
          {twin ? (
            <Notice title="Você já tem uma mensagem de chegada ligada" className="mt-5">
              Com o fluxo {twin.name} ligado, quem chega pode receber as duas. Deixe só um ligado.
            </Notice>
          ) : null}
        </>
      )}
    </Modal>
  )
}
