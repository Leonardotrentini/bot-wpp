import { Bot, CheckCheck, CircleDot, Clock, Columns3, FileText, Film, Image as ImageIcon, Mic, OctagonX, Tag } from 'lucide-react'
import { ImageMediaPreview, VideoMediaPreview } from '../common/MediaPreview.jsx'
import { actionText } from './flows/flowText.js'
import { FLOW_MEDIA_LABELS, flowMessageHasContent } from '../../lib/flowMedia.js'
import { formatActionDelay } from '../../lib/flowActionDelay.js'
import { formatRecordingDelay } from '../../lib/flowRecordingDelay.js'

const ICON = { add_tag: Tag, remove_tag: Tag, move_stage: Columns3, assign_ai: Bot, set_status: CircleDot, stop_flows: OctagonX }
const MEDIA_ICON = { image: ImageIcon, video: Film, audio: Mic, document: FileText }
const LINK = /(https?:\/\/[^\s]+)/g

const sample = (text) => String(text || '').trim().replace(/\{primeiro_nome\}/gi, 'Dani').replace(/\{nome\}/gi, 'Dani Souza')

function Bubble({ children }) {
  return (
    <div className="ml-auto w-fit max-w-[92%] rounded-xl bg-out px-3 py-2 text-sm leading-5 text-ink max-lg:text-[15px] max-lg:leading-[22px]">
      {children}
      <p className="v-num mt-1 flex items-center justify-end gap-1 text-xs text-ink2">
        10:00
        <CheckCheck size={14} strokeWidth={1.8} className="text-go" aria-hidden />
      </p>
    </div>
  )
}
const Text = ({ body }) => (
  <p className="whitespace-pre-wrap break-words">
    {sample(body).split(LINK).map((part, i) => (i % 2 ? <span key={i} className="text-go underline underline-offset-2">{part}</span> : part))}
  </p>
)
function Media({ action }) {
  const src = action.mediaPreviewUrl || action.mediaBase64 || null
  if (src && action.mediaType === 'audio') return <audio src={src} controls preload="metadata" className="h-10 w-60 max-w-full" />
  if (src && action.mediaType === 'image') return <ImageMediaPreview src={src} alt="Foto da mensagem" className="mb-1 max-h-48 w-full rounded-lg object-cover" />
  if (src && action.mediaType === 'video') return <VideoMediaPreview src={src} mediaName={action.mediaName} compact className="mb-1 max-h-48 w-full rounded-lg" />
  const Icon = MEDIA_ICON[action.mediaType] || FileText
  return (
    <p className="flex items-center gap-2 py-1">
      <Icon size={18} strokeWidth={1.6} className="shrink-0" aria-hidden />
      <span className="truncate">{action.mediaName || FLOW_MEDIA_LABELS[action.mediaType] || 'Arquivo'}</span>
    </p>
  )
}

/** Como o cliente recebe, passo a passo. */
export function FlowPreview({ flow, tags = [], stages = [], agents = [] }) {
  const steps = (flow?.actions || []).filter((a) => a.type !== 'send_message' || flowMessageHasContent(a))
  if (!steps.length) return <div className="rounded-xl border border-line bg-s1 px-4 py-6 text-center text-sm text-ink3">A mensagem aparece aqui.</div>
  return (
    <div className="space-y-3 rounded-xl border border-line bg-s1 px-3.5 py-5">
      {steps.map((a, i) => {
        const wait = formatActionDelay(a)
        const recording = a.mediaType === 'audio' ? formatRecordingDelay(a) : ''
        const variants = a.type === 'send_message' ? [a.body, ...(a.bodyVariants || [])].filter((v) => String(v || '').trim()).length : 0
        const media = a.mediaType && a.mediaType !== 'none'
        const body = String(a.body || '').trim() || (media ? '' : String(a.bodyVariants?.find((v) => String(v || '').trim()) || ''))
        const Icon = ICON[a.type] || CircleDot
        const text = actionText(a, { tags, stages, agents })
        return (
          <div key={a._key || i} className="space-y-2">
            {wait ? (
              <p className="flex items-center justify-center gap-1.5 text-xs text-ink2">
                <Clock size={14} strokeWidth={1.6} aria-hidden />
                Espera {wait}
              </p>
            ) : null}
            {recording ? (
              <p className="flex items-center justify-center gap-1.5 text-xs text-ink2">
                <Mic size={14} strokeWidth={1.6} aria-hidden />
                {recording}
              </p>
            ) : null}
            {a.type !== 'send_message' ? (
              <p className="flex items-start gap-2 text-sm text-ink2">
                <Icon size={18} strokeWidth={1.6} className="mt-px shrink-0" aria-hidden />
                {text.charAt(0).toUpperCase() + text.slice(1)}
              </p>
            ) : media && a.mediaType === 'audio' ? (
              <>
                <Bubble><Media action={a} /></Bubble>
                {body ? <Bubble><Text body={body} /></Bubble> : null}
              </>
            ) : (
              <Bubble>
                {media ? <Media action={a} /> : null}
                {body ? <Text body={body} /> : null}
              </Bubble>
            )}
            {variants > 1 ? <p className="text-right text-xs text-ink3">Sorteia entre {variants} textos</p> : null}
          </div>
        )
      })}
    </div>
  )
}
