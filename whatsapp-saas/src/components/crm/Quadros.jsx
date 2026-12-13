/**
 * Quadros (vários Kanbans por conta) — só aparece quando a flag da conta está ligada
 * (GET /crm/quadros → habilitado). Com a flag desligada nada daqui é renderizado.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Archive, ArrowDown, ArrowUp, Inbox, Loader2, Pencil, Plus, Settings2, Star } from 'lucide-react'
import { Button } from '../common/Button.jsx'
import { Modal } from '../common/Modal.jsx'
import { Input } from '../common/Input.jsx'
import { Select } from '../common/Select.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import {
  getCrmQuadros,
  createCrmQuadro,
  updateCrmQuadro,
  reorderCrmQuadros,
  archiveCrmQuadro,
  unarchiveCrmQuadro,
} from '../../services/api.js'

const storageKey = (userId) => `vesto.crm.quadro.${userId || 'anon'}`

function readStoredBoard(userId) {
  try {
    return window.localStorage.getItem(storageKey(userId)) || ''
  } catch {
    return ''
  }
}

function writeStoredBoard(userId, id) {
  try {
    if (id) window.localStorage.setItem(storageKey(userId), id)
    else window.localStorage.removeItem(storageKey(userId))
  } catch {
    /* localStorage indisponível (modo privado / bloqueado): só não lembra */
  }
}

/** Estado dos quadros da conta + quadro selecionado (lembrado no localStorage). */
export function useQuadros(userId) {
  const [habilitado, setHabilitado] = useState(false)
  const [quadros, setQuadros] = useState([])
  const [selectedId, setSelectedIdState] = useState(() => readStoredBoard(userId))

  const reload = useCallback(async () => {
    try {
      const { data } = await getCrmQuadros()
      setHabilitado(Boolean(data?.habilitado))
      setQuadros(Array.isArray(data?.quadros) ? data.quadros : [])
      return data
    } catch {
      setHabilitado(false)
      setQuadros([])
      return null
    }
  }, [])

  useEffect(() => {
    setSelectedIdState(readStoredBoard(userId))
    void reload()
  }, [userId, reload])

  const ativos = useMemo(() => quadros.filter((q) => !q.arquivado), [quadros])
  const padrao = ativos.find((q) => q.padrao) || ativos[0] || null
  const selected = ativos.find((q) => q.id === selectedId) || padrao

  const setSelectedId = useCallback(
    (id) => {
      setSelectedIdState(id)
      writeStoredBoard(userId, id)
    },
    [userId],
  )

  return { habilitado, quadros, ativos, padrao, selected, setSelectedId, setQuadros, reload }
}

/** Quadro efetivo de uma etapa (stages vêm com quadroId quando pedidas com quadroId=all). */
export function stageBoardId(stage, padraoId) {
  return stage?.quadroId || padraoId || null
}

/** Rótulo "Quadro › Etapa" (só quando há quadros). */
export function boardStageLabel(stage, quadros) {
  const q = (quadros || []).find((b) => b.id === stage?.quadroId)
  return q ? `${q.nome} › ${stage.name}` : stage?.name || ''
}

/** Abas de quadros acima do Kanban. */
export function QuadrosBar({ ativos, selected, onSelect, onManage }) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-brand-800/80 bg-brand-950/40 px-3 py-2">
      <span className="text-xs uppercase tracking-wide text-stone-500">Quadro</span>
      <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
        {ativos.map((q) => (
          <button
            key={q.id}
            type="button"
            onClick={() => onSelect(q.id)}
            className={`flex items-center gap-1.5 rounded-lg border px-3 py-1 text-sm transition ${
              selected?.id === q.id
                ? 'border-accent-500/50 bg-accent-500/15 text-stone-100'
                : 'border-brand-700 bg-brand-900/60 text-stone-400 hover:border-brand-600 hover:text-stone-200'
            }`}
            title={q.entradaDeLeads ? 'Recebe os leads novos' : undefined}
          >
            {q.entradaDeLeads ? <Inbox className="h-3.5 w-3.5 text-accent-300" /> : null}
            <span className="max-w-[14rem] truncate">{q.nome}</span>
            <span className="text-xs text-stone-500">{q.contatos ?? ''}</span>
          </button>
        ))}
      </div>
      <Button size="sm" variant="ghost" onClick={onManage}>
        <Settings2 className="h-4 w-4" /> Quadros
      </Button>
    </div>
  )
}

/** Criar, renomear, reordenar, definir entrada e arquivar quadros. Nunca apaga. */
export function QuadrosManagerModal({ open, onClose, quadros, setQuadros, stages, onChanged }) {
  const toast = useToast()
  const [novoNome, setNovoNome] = useState('')
  const [busy, setBusy] = useState(null)
  const [renaming, setRenaming] = useState(null)
  const [renameValue, setRenameValue] = useState('')
  const [archiving, setArchiving] = useState(null)
  const [moverPara, setMoverPara] = useState('')

  const ativos = quadros.filter((q) => !q.arquivado)
  const arquivados = quadros.filter((q) => q.arquivado)
  const padraoId = quadros.find((q) => q.padrao)?.id

  const run = async (key, fn, okMsg) => {
    setBusy(key)
    try {
      const { data } = await fn()
      if (Array.isArray(data?.quadros)) setQuadros(data.quadros)
      if (okMsg) toast.success(okMsg)
      onChanged?.()
      return data
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Falha ao salvar.')
      return null
    } finally {
      setBusy(null)
    }
  }

  const move = (idx, dir) => {
    const next = [...ativos]
    const j = idx + dir
    if (j < 0 || j >= next.length) return
    ;[next[idx], next[j]] = [next[j], next[idx]]
    void run('reorder', () => reorderCrmQuadros([...next, ...arquivados].map((q) => q.id)))
  }

  const destinoOptions = archiving
    ? (stages || []).filter((s) => {
        const b = stageBoardId(s, padraoId)
        return b && b !== archiving.id && ativos.some((q) => q.id === b)
      })
    : []

  return (
    <Modal isOpen={open} onClose={onClose} title="Quadros" size="lg">
      <div className="space-y-4">
        <div className="flex gap-2">
          <Input
            placeholder="Nome do novo quadro (ex.: Agente IA)"
            value={novoNome}
            onChange={(e) => setNovoNome(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && novoNome.trim()) {
                void run('create', () => createCrmQuadro({ nome: novoNome.trim() }), 'Quadro criado com a etapa "Novo".').then(
                  (d) => d && setNovoNome(''),
                )
              }
            }}
          />
          <Button
            onClick={() =>
              void run('create', () => createCrmQuadro({ nome: novoNome.trim() }), 'Quadro criado com a etapa "Novo".').then(
                (d) => d && setNovoNome(''),
              )
            }
            disabled={!novoNome.trim() || busy === 'create'}
          >
            {busy === 'create' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Criar
          </Button>
        </div>

        <div className="space-y-2">
          {ativos.map((q, i) => (
            <div key={q.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-brand-700 bg-brand-900/60 px-3 py-2">
              <div className="flex flex-col">
                <button type="button" className="text-stone-500 hover:text-stone-200 disabled:opacity-30" disabled={i === 0} onClick={() => move(i, -1)}>
                  <ArrowUp className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  className="text-stone-500 hover:text-stone-200 disabled:opacity-30"
                  disabled={i === ativos.length - 1}
                  onClick={() => move(i, 1)}
                >
                  <ArrowDown className="h-3.5 w-3.5" />
                </button>
              </div>
              {renaming === q.id ? (
                <div className="flex flex-1 gap-2">
                  <Input value={renameValue} onChange={(e) => setRenameValue(e.target.value)} />
                  <Button
                    size="sm"
                    onClick={() =>
                      void run('rename', () => updateCrmQuadro(q.id, { nome: renameValue.trim() }), 'Quadro renomeado.').then(
                        (d) => d && setRenaming(null),
                      )
                    }
                    disabled={!renameValue.trim()}
                  >
                    Salvar
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setRenaming(null)}>
                    Cancelar
                  </Button>
                </div>
              ) : (
                <>
                  <span className="min-w-0 flex-1 truncate text-sm text-stone-100">
                    {q.nome}
                    {q.padrao ? <span className="ml-2 text-xs text-stone-500">(padrão)</span> : null}
                  </span>
                  <span className="text-xs text-stone-500">
                    {q.etapas ?? 0} etapa(s) · {q.contatos ?? 0} contato(s)
                  </span>
                  {q.entradaDeLeads ? (
                    <span className="flex items-center gap-1 rounded-md bg-accent-500/15 px-2 py-0.5 text-xs text-accent-200">
                      <Inbox className="h-3 w-3" /> Entrada de leads
                    </span>
                  ) : (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void run(`entrada-${q.id}`, () => updateCrmQuadro(q.id, { entradaDeLeads: true }), `Leads novos agora entram em "${q.nome}".`)}
                      disabled={Boolean(busy)}
                    >
                      <Star className="h-3.5 w-3.5" /> Receber leads
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setRenaming(q.id)
                      setRenameValue(q.nome)
                    }}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                  {!q.padrao ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setArchiving(q)
                        setMoverPara('')
                      }}
                      disabled={q.entradaDeLeads}
                      title={q.entradaDeLeads ? 'Escolha outro quadro de entrada antes de arquivar' : 'Arquivar'}
                    >
                      <Archive className="h-3.5 w-3.5" />
                    </Button>
                  ) : null}
                </>
              )}
            </div>
          ))}
        </div>

        {arquivados.length > 0 ? (
          <div className="space-y-1">
            <p className="text-xs uppercase tracking-wide text-stone-500">Arquivados</p>
            {arquivados.map((q) => (
              <div key={q.id} className="flex items-center gap-2 rounded-lg border border-brand-800 px-3 py-1.5 text-sm text-stone-400">
                <span className="flex-1 truncate">{q.nome}</span>
                <Button size="sm" variant="ghost" onClick={() => void run(`un-${q.id}`, () => unarchiveCrmQuadro(q.id), 'Quadro reativado.')}>
                  Reativar
                </Button>
              </div>
            ))}
          </div>
        ) : null}

        {archiving ? (
          <div className="space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-100">
            <p>
              Arquivar <strong>{archiving.nome}</strong>? Nada é apagado.
              {archiving.contatos > 0
                ? ` Ele tem ${archiving.contatos} contato(s): escolha para onde movê-los antes.`
                : ' O quadro está vazio.'}
            </p>
            {archiving.contatos > 0 ? (
              <Select label="Mover os contatos para" value={moverPara} onChange={(e) => setMoverPara(e.target.value)}>
                <option value="">Escolha quadro › etapa</option>
                {destinoOptions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {boardStageLabel({ ...s, quadroId: stageBoardId(s, padraoId) }, quadros)}
                  </option>
                ))}
              </Select>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setArchiving(null)}>
                Cancelar
              </Button>
              <Button
                size="sm"
                variant="danger"
                disabled={(archiving.contatos > 0 && !moverPara) || busy === 'archive'}
                onClick={() =>
                  void run(
                    'archive',
                    () => archiveCrmQuadro(archiving.id, archiving.contatos > 0 ? { moverParaEtapaId: moverPara } : {}),
                    'Quadro arquivado.',
                  ).then((d) => d && setArchiving(null))
                }
              >
                {busy === 'archive' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Archive className="h-4 w-4" />} Arquivar
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </Modal>
  )
}

/**
 * "Mover para outro quadro": escolhe quadro + etapa. value = stageId ('' = Sem estágio, só no quadro de entrada).
 */
export function BoardStagePicker({ quadros, stages, value, onChange }) {
  const ativos = quadros.filter((q) => !q.arquivado)
  const padraoId = ativos.find((q) => q.padrao)?.id
  const current = stages.find((s) => s.id === value)
  const entrada = ativos.find((q) => q.entradaDeLeads)
  const [boardId, setBoardId] = useState(() => (current ? stageBoardId(current, padraoId) : entrada?.id || padraoId || ''))

  useEffect(() => {
    const cur = stages.find((s) => s.id === value)
    if (cur) setBoardId(stageBoardId(cur, padraoId))
  }, [value, stages, padraoId])

  const board = ativos.find((q) => q.id === boardId)
  const boardStages = stages.filter((s) => stageBoardId(s, padraoId) === boardId)

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Select
        label="Quadro"
        value={boardId}
        onChange={(e) => {
          const nextId = e.target.value
          setBoardId(nextId)
          const first = stages.find((s) => stageBoardId(s, padraoId) === nextId)
          const nb = ativos.find((q) => q.id === nextId)
          onChange(first ? first.id : nb?.entradaDeLeads ? '' : value)
        }}
      >
        {ativos.map((q) => (
          <option key={q.id} value={q.id}>
            {q.nome}
          </option>
        ))}
      </Select>
      <Select label="Etapa" value={value || ''} onChange={(e) => onChange(e.target.value)}>
        {board?.entradaDeLeads ? <option value="">Sem estágio</option> : null}
        {boardStages.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </Select>
    </div>
  )
}
