import { useRef, useState } from 'react'
import { FileUp } from 'lucide-react'
import { Button } from '../../common/Button.jsx'
import { Modal } from '../../common/Modal.jsx'
import { importCrmPack } from '../../../services/api.js'
import { plural, serverMessage } from './funnelHelpers.js'

/** Pacote: arquivo com tags, etapas e fluxos prontos. Só administração. */
export function PackPanel({ open, onClose, onImported }) {
  const input = useRef(null)
  const [state, setState] = useState({})
  const close = () => {
    if (state.busy) return
    setState({})
    onClose()
  }
  const send = async (file) => {
    if (!file) return
    setState({ busy: true })
    try {
      let pack
      try {
        pack = JSON.parse(await file.text())
      } catch {
        setState({ error: 'Este arquivo não é um pacote. Escolha o arquivo .json do pacote.' })
        return
      }
      const { data } = await importCrmPack(pack)
      setState({ done: data?.summary || data?.created || {}, name: data?.summary?.packName || pack?.name || file.name })
      onImported()
    } catch (err) {
      setState({ error: serverMessage(err, 'Não deu para importar o pacote.') })
    } finally {
      if (input.current) input.current.value = ''
    }
  }
  const count = (...keys) => {
    const v = keys.map((k) => state.done?.[k]).find((x) => x != null)
    return Array.isArray(v) ? v.length : Number(v) || 0
  }
  return (
    <Modal
      isOpen={open}
      onClose={close}
      title="Importar pacote"
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={state.busy}>
            {state.done ? 'Fechar' : 'Cancelar'}
          </Button>
          {state.done ? null : (
            <Button loading={state.busy} onClick={() => input.current?.click()}>
              {state.busy ? 'Importando…' : <><FileUp size={18} strokeWidth={1.6} aria-hidden /> Escolher arquivo</>}
            </Button>
          )}
        </>
      }
    >
      <input ref={input} type="file" accept="application/json,.json" className="hidden" onChange={(e) => send(e.target.files?.[0])} />
      {state.done ? (
        <div className="text-sm text-ink2">
          <p className="font-semibold text-ink">{state.name} importado</p>
          <p className="mt-1">
            {plural(count('stagesCreated', 'stages'), 'etapa nova', 'etapas novas')}, {plural(count('tagsCreated', 'tags'), 'tag nova', 'tags novas')} e {plural(count('flowsCreated', 'flows'), 'fluxo', 'fluxos')}.
          </p>
        </div>
      ) : (
        <p className="text-sm text-ink2">O pacote traz etapas, tags e fluxos prontos para esta conta. O que já existe continua como está. Confira os fluxos depois: alguns podem entrar ligados.</p>
      )}
      {state.error ? (
        <p role="alert" className="mt-3 text-sm text-err">
          {state.error}
        </p>
      ) : null}
    </Modal>
  )
}
