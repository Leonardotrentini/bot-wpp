import { X } from 'lucide-react'
import { IconButton } from '../common/Button.jsx'
import { KeywordChips } from './flows/KeywordChips.jsx'
import { InlineSelect, NoReplyField, StageSelect, TagChecks, TagSelect } from './flows/fields.jsx'
import { EXTRAS, STATUS } from './flows/flowText.js'
import { emptyExtraTrigger } from '../../lib/flowTriggers.js'

/** Uma condição a mais: "Não tem a tag VIP", "Está na etapa Negociação". */
export function FlowExtraTriggerRow({ extra, index, primaryType, tags, stages, onChange, onRemove, error, omit }) {
  const type = extra?.type === 'tag_added' ? 'has_tag' : extra?.type || 'has_tag'
  const options = EXTRAS.filter(([id]) => id === type || (id !== primaryType && id !== omit))
  if (type === 'status_is') options.push(['status_is', 'A conversa está'])
  const set = (data) => onChange(index, data)
  return (
    <div data-problem={error ? '' : undefined} className="border-t border-line py-2.5 first:border-t-0">
      <div className="flex items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <InlineSelect label="Condição" value={type} menu={270} options={options} onChange={(next) => next !== type && onChange(index, emptyExtraTrigger(next))} />
          {type === 'has_tag' || type === 'not_has_tag' ? <TagSelect tags={tags} value={extra.tagId} onChange={(tagId) => set({ tagId })} error={error} /> : null}
          {type === 'stage_change' ? <StageSelect stages={stages} value={extra.stageId} lead={[['', 'Escolher etapa'], ['__none__', 'Sem etapa']]} onChange={(stageId) => set({ stageId })} error={error} /> : null}
          {type === 'status_is' ? <InlineSelect label="Situação" value={extra.status} options={STATUS} onChange={(status) => set({ status })} /> : null}
          {type === 'no_reply' ? <NoReplyField trigger={extra} onChange={set} /> : null}
        </div>
        <IconButton icon={X} size={18} label="Tirar condição" onClick={() => onRemove(index)} />
      </div>
      {type === 'keyword' ? <div className="mt-2"><KeywordChips keywords={extra.keywords || []} onChange={(keywords) => set({ keywords })} error={error} /></div> : null}
      {type === 'contact_reply' ? <div className="mt-2"><TagChecks label="Tags" tags={tags} value={extra.tagIds} onChange={(tagIds) => set({ tagIds })} /></div> : null}
      {error && type !== 'keyword' ? <p role="alert" className="mt-1.5 text-xs text-err">{error}</p> : null}
    </div>
  )
}
