import { useState } from 'react'
import { Page } from '../layout/Page.jsx'
import { Button } from '../common/Button.jsx'
import { Input } from '../common/Input.jsx'
import { Notice } from '../common/States.jsx'
import { useHideBottomBar } from '../../contexts/SidebarContext.jsx'
import { useMobileLayout } from '../../hooks/useMediaQuery.js'
import { createTemplate, updateTemplate } from '../../services/api.js'
import { useLeaveGuard } from '../common/LeaveGuard.jsx'
import { MessageFields } from './MessageFields.jsx'
import { MessagePreview } from './MessagePreview.jsx'
import { errText, hasContent, messagePayload } from './sendForm.js'

/** Mensagem pronta: nome, texto, arquivo e prévia. */
export function TemplateEditor({ initial, members, onSaved, onClose }) {
  const phone = useMobileLayout()
  const [form, setForm] = useState(initial)
  const [dirty, setDirty] = useState(false)
  const [tried, setTried] = useState(false)
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState('')
  useHideBottomBar(phone)
  const { leave, guard } = useLeaveGuard({ dirty, onLeave: onClose })
  const set = (patch) => {
    setDirty(true)
    setForm((f) => ({ ...f, ...patch }))
  }
  const noName = !form.name.trim()
  const noContent = !hasContent(form)
  async function save() {
    setTried(true)
    if (noName || noContent) return
    setSaving(true)
    setFailure('')
    try {
      const payload = { name: form.name.trim(), ...messagePayload(form) }
      if (form.id) await updateTemplate(form.id, payload)
      else await createTemplate(payload)
      onSaved()
    } catch (err) {
      setFailure(errText(err, 'Não deu para salvar a mensagem.'))
      setSaving(false)
    }
  }
  const button = <Button size={phone ? 'lg' : 'md'} className={phone ? 'w-full' : ''} onClick={save} loading={saving}>Salvar</Button>
  return (
    <Page contentClassName="max-lg:flex max-lg:flex-col" title={form.id ? 'Editar mensagem' : 'Nova mensagem'} back={leave} actions={phone ? null : button}>
      {failure ? <Notice tone="err" title={failure} className="mb-5" /> : null}
      <div className="grid items-start gap-12 lg:grid-cols-[minmax(0,1fr)_360px] max-lg:mb-6 max-lg:gap-7">
        <div className="max-w-[760px] space-y-6">
          <div className="lg:max-w-[420px]">
            <Input label="Nome" value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="Ex.: Chegou coleção nova" maxLength={80} error={tried && noName ? 'Dê um nome para achar depois.' : undefined} />
          </div>
          <MessageFields label="Mensagem" value={form} onChange={set} members={members} groupIds={[]} error={tried && noContent ? 'Escreva o texto ou anexe um arquivo.' : undefined} />
        </div>
        <aside>
          <h2 className="mb-3 text-base font-semibold">Como o grupo recebe</h2>
          <MessagePreview content={form} />
        </aside>
      </div>
      {phone ? <footer data-selection-bar className="sticky bottom-0 z-20 -mx-4 -mb-6 mt-auto border-t border-line bg-bg px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-3">{button}</footer> : null}
      {guard}
    </Page>
  )
}
