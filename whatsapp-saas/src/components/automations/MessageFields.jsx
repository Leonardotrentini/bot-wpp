import { useRef, useState } from 'react'
import { Paperclip } from 'lucide-react'
import { IconButton } from '../common/Button.jsx'
import { MessageComposer } from '../common/MessageComposer.jsx'
import { revokeMediaPreviewUrl } from '../common/MediaPreview.jsx'
import { Attachment, readAttachment } from './AttachMedia.jsx'
import { GROUP_FILE_ACCEPT, GROUP_FILE_HINT, hasMedia } from './sendForm.js'

/** Texto, menção, link e arquivo de uma mensagem para grupo. */
export function MessageFields({ value, onChange, members, groupIds, error, rows = 6, label }) {
  const fileRef = useRef(null)
  const [fileError, setFileError] = useState('')
  const [reading, setReading] = useState(false)
  async function pick(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setReading(true)
    const { patch, error: bad } = await readAttachment(file)
    setReading(false)
    setFileError(bad || '')
    if (!patch) return
    revokeMediaPreviewUrl(value.mediaPreviewUrl)
    onChange(patch)
  }
  return (
    <div className="space-y-3">
      <MessageComposer
        label={label}
        rows={rows}
        body={value.body}
        onBodyChange={(body) => onChange({ body })}
        mentionsJson={value.mentionsJson}
        onMentionsChange={(mentionsJson) => onChange({ mentionsJson })}
        linkPreview={value.linkPreview}
        onLinkPreviewChange={(linkPreview) => onChange({ linkPreview })}
        members={members}
        groupIds={groupIds}
        error={error}
        placeholder="Escreva o que o grupo vai receber"
        tools={
          <>
            <IconButton icon={Paperclip} label={hasMedia(value) ? 'Trocar arquivo' : 'Anexar arquivo'} onClick={() => fileRef.current?.click()} disabled={reading} />
            <input ref={fileRef} type="file" accept={GROUP_FILE_ACCEPT} onChange={pick} hidden aria-label="Arquivo da mensagem" />
          </>
        }
      />
      {reading ? <p role="status" className="text-sm text-ink2">Lendo o arquivo…</p> : null}
      {fileError ? <p role="alert" className="text-sm text-err">{fileError}</p> : null}
      <Attachment value={value} onChange={onChange} />
      {hasMedia(value) || reading ? null : <p className="text-xs text-ink3">{GROUP_FILE_HINT}</p>}
    </div>
  )
}
