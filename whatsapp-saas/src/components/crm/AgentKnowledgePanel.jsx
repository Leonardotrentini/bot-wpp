import { useCallback, useEffect, useState } from 'react'
import { FileText, Plus, Trash2 } from 'lucide-react'
import { IconButton } from '../common/Button.jsx'
import { ConfirmModal } from '../common/Modal.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { addCrmAgentKnowledge, deleteCrmAgentKnowledge, getCrmAgentKnowledge } from '../../services/api.js'
import { Callout, Field, TextArea } from './agentsV2/ui.jsx'

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

export function AgentKnowledgePanel({ agentId, knowledgeText, onChange }) {
  const toast = useToast()
  const [items, setItems] = useState([])
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [asking, setAsking] = useState(null)

  const load = useCallback(async () => {
    if (!agentId) return
    setLoading(true)
    try {
      const { data } = await getCrmAgentKnowledge(agentId)
      setItems(data.items || [])
      setFailed(false)
    } catch {
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }, [agentId])

  useEffect(() => {
    load()
  }, [load])

  const uploadFile = async (file) => {
    if (!agentId || !file) return
    setUploading(true)
    try {
      const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')
      const isText = file.type.startsWith('text/') || file.name.toLowerCase().endsWith('.txt')
      if (!isPdf && !isText) {
        toast.error('Envie um PDF ou um arquivo .txt.')
        return
      }
      const buffer = await file.arrayBuffer()
      const base64 = isPdf ? arrayBufferToBase64(buffer) : undefined
      let contentText = ''
      if (isText) {
        contentText = await file.text()
      }
      await addCrmAgentKnowledge(agentId, {
        name: file.name,
        type: isPdf ? 'pdf' : 'text',
        contentText,
        base64: isPdf ? base64 : undefined,
        mimeType: file.type,
      })
      toast.success('Documento guardado.')
      load()
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Não deu para enviar o documento.')
    } finally {
      setUploading(false)
    }
  }

  const remove = async (kid) => {
    if (!agentId) return
    try {
      await deleteCrmAgentKnowledge(agentId, kid)
      setItems((prev) => prev.filter((i) => i.id !== kid))
      toast.success('Documento removido.')
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Não deu para remover.')
    }
  }

  return (
    <div className="space-y-6">
      <Field label="O que o agente precisa saber" hint="Separe por assunto: preços, pedido mínimo, prazos, pagamento. Use links completos.">
        <TextArea value={knowledgeText || ''} onChange={(v) => onChange({ knowledgeText: v })} rows={8} />
      </Field>
      <Field label="Documentos" hint={agentId ? 'PDF ou .txt de até 5 MB. PDF que é só foto não dá para ler.' : 'Salve o agente uma vez para poder anexar.'}>
        {agentId && (
          <>
            {failed && (
              <Callout tone="error" className="mb-2.5">
                Não deu para carregar os documentos.{' '}
                <button type="button" onClick={load} className="underline underline-offset-4">
                  Tentar de novo
                </button>
              </Callout>
            )}
            {loading && !items.length && <p className="mb-2.5 text-sm text-ink2">Carregando documentos…</p>}
            {items.length > 0 && (
              <ul className="mb-2.5 divide-y divide-line rounded-xl border border-line bg-s1">
                {items.map((item) => (
                  <li key={item.id} className="flex min-h-12 items-center gap-2.5 pl-3.5 pr-1.5 text-sm">
                    <FileText size={18} strokeWidth={1.6} className="shrink-0 text-ink3" aria-hidden />
                    <span className="min-w-0 flex-1 truncate text-ink">{item.name}</span>
                    <IconButton icon={Trash2} size={18} label={`Remover ${item.name}`} onClick={() => setAsking(item)} />
                  </li>
                ))}
              </ul>
            )}
            <label className={`inline-flex h-8 cursor-pointer items-center gap-2 rounded-lg border border-line bg-s1 px-3 text-sm font-semibold text-ink focus-within:border-go hover:bg-s2 max-lg:h-10 ${uploading ? 'pointer-events-none opacity-60' : ''}`}>
              <Plus size={16} strokeWidth={1.6} aria-hidden /> {uploading ? 'Enviando…' : 'PDF ou texto'}
              <input
                type="file"
                accept=".pdf,.txt,text/plain,application/pdf"
                className="sr-only"
                disabled={uploading}
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) uploadFile(f)
                  e.target.value = ''
                }}
              />
            </label>
          </>
        )}
      </Field>
      <ConfirmModal
        isOpen={Boolean(asking)}
        onClose={() => setAsking(null)}
        onConfirm={() => {
          remove(asking.id)
          setAsking(null)
        }}
        title="Remover documento"
        message={`O agente deixa de usar ${asking?.name || 'este documento'} agora, mesmo sem salvar.`}
        confirmLabel="Remover documento"
      />
    </div>
  )
}
