import { Check, Plus, X } from 'lucide-react'
import { IconButton } from '../../common/Button.jsx'
import { KeywordChips } from './KeywordChips.jsx'
import { useMobileLayout } from '../../../hooks/useMediaQuery.js'
import { InlineSelect, NoReplyField, StageSelect, TagSelect } from './fields.jsx'
import { PICK_STAGE, TRIGGERS, extrasOf, inlineTag } from './flowText.js'

/** A frase do Quando: "O cliente não responde por 2 dias e tem a tag Orçamento". */
export function FlowTriggerFields({ form, set, tags, stages, error, extraError }) {
  const phone = useMobileLayout()
  const t = form.trigger
  const setTrigger = (patch) => set({ trigger: { ...t, ...patch } })
  const extras = extrasOf(form)
  const tag = inlineTag(form)
  const setTag = (tagId) => set({ extraTriggers: extras.map((x) => (x === tag ? { ...x, tagId } : x)) })
  const stageOptions = [...(t.stageId === PICK_STAGE ? [[PICK_STAGE, 'Escolher etapa']] : []), ['', 'Qualquer etapa'], ['__none__', 'Sem etapa']]
  const pick = (type) => type !== t.type && set({ trigger: { type }, extraTriggers: extras.filter((x) => x.type !== type) })
  return (
    <div data-problem={error || (tag && extraError) ? '' : undefined}>
      {phone ? (
        <div role="radiogroup" aria-label="Quando" className="mb-4 border-y border-line">
          {TRIGGERS.map(([id, label]) => (
            <button key={id} type="button" role="radio" aria-checked={t.type === id} onClick={() => pick(id)} className={`-mx-4 flex min-h-[52px] w-[calc(100%+32px)] items-center gap-3 border-t border-line px-4 text-left text-base first:border-t-0 ${t.type === id ? 'v-cut-y relative bg-sel font-semibold' : ''}`}>
              <span className="min-w-0 flex-1">{label}</span>
              {t.type === id ? <Check size={18} strokeWidth={2} className="shrink-0 text-go" aria-hidden /> : null}
            </button>
          ))}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2 text-sm text-ink2 max-lg:text-[15px]">
        {phone ? null : (
          <InlineSelect label="Quando" value={t.type} menu={250} options={TRIGGERS} className="w-auto max-w-full" onChange={pick} />
        )}
        {t.type === 'no_reply' ? (
          <>
            {phone ? 'Sem resposta por' : 'por'}
            <NoReplyField trigger={t} onChange={setTrigger} />
          </>
        ) : null}
        {t.type === 'tag_added' ? <TagSelect tags={tags} value={t.tagId} onChange={(tagId) => setTrigger({ tagId })} error={error} /> : null}
        {t.type === 'stage_change' ? <StageSelect stages={stages} value={t.stageId || ''} lead={stageOptions} onChange={(stageId) => setTrigger({ stageId: stageId || null })} error={error} /> : null}
        {t.type === 'contact_reply' ? (
          <InlineSelect label="Quantas vezes" value={t.firstReplyOnly ? 'primeira' : 'sempre'} options={[['sempre', 'toda vez'], ['primeira', 'só na primeira vez']]} onChange={(v) => setTrigger({ firstReplyOnly: v === 'primeira' })} />
        ) : null}
        {tag ? (
          <span className="flex items-center gap-2.5">
            <span className="whitespace-nowrap">e tem a tag</span>
            <TagSelect label="Só com a tag" tags={tags} value={tag.tagId} onChange={setTag} error={extraError} />
            <IconButton icon={X} size={18} label="Valer com qualquer tag" className="-ml-1.5" onClick={() => set({ extraTriggers: extras.filter((x) => x !== tag) })} />
          </span>
        ) : (
          <button type="button" onClick={() => set({ extraTriggers: [{ type: 'has_tag', tagId: '' }, ...extras] })} className="inline-flex h-9 items-center gap-2 rounded-lg px-2.5 text-sm font-medium text-ink2 hover:bg-s2 hover:text-ink max-lg:h-11 max-lg:text-[15px]">
            <Plus size={18} strokeWidth={1.6} aria-hidden />
            Só com a tag
          </button>
        )}
      </div>
      {t.type === 'keyword' ? (
        <div className="mt-2.5">
          <KeywordChips keywords={t.keywords || []} onChange={(keywords) => setTrigger({ keywords })} error={error} />
          <p className="mt-1.5 text-xs text-ink3">Vale com letra maiúscula ou minúscula.</p>
        </div>
      ) : error ? (
        <p role="alert" className="mt-1.5 text-xs text-err">{error}</p>
      ) : null}
      {tag && extraError ? <p role="alert" className="mt-1.5 text-xs text-err">{extraError}</p> : null}
      {t.type === 'stage_change' && t.stageId !== PICK_STAGE ? <p className="mt-2 text-xs text-ink3">Vale para quem entrar na etapa depois que você ligar. Quem já está nela não recebe.</p> : null}
    </div>
  )
}
