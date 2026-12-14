/**
 * Quadros (vários Kanbans) — só aparece quando a flag está ligada (na conta ou no dono da empresa:
 * GET /crm/quadros → habilitado). Com a flag desligada nada daqui é renderizado.
 * Quadros são da empresa: só o dono cria/gerencia (podeGerenciar); vendedores usam.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Archive, ArrowDown, ArrowUp, GripVertical, Inbox, Kanban, Loader2, Pencil, Plus, Settings2, Star } from 'lucide-react'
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
  const [podeGerenciar, setPodeGerenciar] = useState(false)
  const [selectedId, setSelectedIdState] = useState(() => readStoredBoard(userId))

  const reload = useCallback(async () => {
    try {
      const { data } = await getCrmQuadros()
      setHabilitado(Boolean(data?.habilitado))
      setQuadros(Array.isArray(data?.quadros) ? data.quadros : [])
      setPodeGerenciar(Boolean(data?.podeGerenciar))
      return data
    } catch {
      setHabilitado(false)
      setQuadros([])
      setPodeGerenciar(false)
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

  // Respostas das rotas de quadros também trazem podeGerenciar junto da lista.
  const applyPayload = useCallback((data) => {
    if (Array.isArray(data?.quadros)) setQuadros(data.quadros)
    if (data && typeof data.podeGerenciar === 'boolean') setPodeGerenciar(data.podeGerenciar)
  }, [])

  return { habilitado, quadros, ativos, padrao, selected, setSelectedId, setQuadros, applyPayload, podeGerenciar, reload }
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

/** Abas de quadros acima do Kanban + "+ Novo quadro" e "Gerenciar" (só o dono). */
export function QuadrosBar({ ativos, selected, onSelect, podeGerenciar = false, onNew, onManage }) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-brand-800/80 bg-brand-950/40 px-3 py-2">
      <span className="flex items-center gap-1.5 text-xs uppercase tracking-wide text-stone-500">
        <Kanban className="h-3.5 w-3.5" /> Quadros
      </span>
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
        {podeGerenciar ? (
          <button
            type="button"
            onClick={onNew}
            className="flex items-center gap-1 rounded-lg border border-dashed border-brand-600 px-3 py-1 text-sm text-stone-400 transition hover:border-accent-500/60 hover:text-accent-200"
          >
            <Plus className="h-3.5 w-3.5" /> Novo quadro
          </button>
        ) : null}
      </div>
      {podeGerenciar ? (
        <Button size="sm" variant="ghost" onClick={onManage}>
          <Settings2 className="h-4 w-4" /> Gerenciar
        </Button>
      ) : null}
    </div>
  )
}

const MODELOS = [
  {
    id: 'agente-ia',
    label: 'Agente IA (8 etapas)',
    etapas: ['Novo', 'Qualificação', 'Negociação', 'Orçamento', 'Venda realizada', 'Descarte', 'Não agora', 'Personalizado'],
  },
  { id: 'principal', label: 'Copiar etapas do Principal', etapas: null },
  { id: 'branco', label: 'Em branco (só "Novo")', etapas: ['Novo'] },
]

/** Criar quadro: nome, modelo de etapas (editável, uma por linha) e se recebe os leads novos. */
export function NovoQuadroModal({ open, onClose, principalStages = [], onCreated }) {
  const toast = useToast()
  const [nome, setNome] = useState('')
  const [modelo, setModelo] = useState('agente-ia')
  const [texto, setTexto] = useState('')
  const [entrada, setEntrada] = useState(false)
  const [saving, setSaving] = useState(false)

  const etapasDoModelo = useCallback(
    (id) => {
      const m = MODELOS.find((x) => x.id === id)
      const list = m?.etapas || principalStages.map((s) => s.name)
      return list.join('\n')
    },
    [principalStages],
  )

  useEffect(() => {
    if (!open) return
    setNome('')
    setModelo('agente-ia')
    setTexto(etapasDoModelo('agente-ia'))
    setEntrada(false)
  }, [open, etapasDoModelo])

  const etapas = texto
    .split('\n')
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 30)

  const salvar = async () => {
    if (!nome.trim() || !etapas.length) return
    setSaving(true)
    try {
      const { data } = await createCrmQuadro({ nome: nome.trim(), etapas, entradaDeLeads: entrada })
      toast.success(`Quadro "${nome.trim()}" criado para toda a equipe.`)
      onCreated?.(data)
      onClose()
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Falha ao criar o quadro.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal isOpen={open} onClose={onClose} title="Novo quadro" size="md">
      <div className="space-y-4">
        <Input label="Nome do quadro" placeholder="Ex.: Agente IA" value={nome} onChange={(e) => setNome(e.target.value)} />
        <Select
          label="Etapas"
          value={modelo}
          onChange={(e) => {
            setModelo(e.target.value)
            setTexto(etapasDoModelo(e.target.value))
          }}
        >
          {MODELOS.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </Select>
        <div>
          <p className="mb-1 text-xs text-stone-500">Uma etapa por linha, na ordem das colunas. A primeira é a etapa padrão.</p>
          <textarea
            value={texto}
            onChange={(e) => setTexto(e.target.value)}
            rows={8}
            className="w-full rounded-xl border border-brand-700 bg-brand-900/60 px-3 py-2 text-sm text-stone-100 outline-none focus:border-accent-500/60"
          />
        </div>
        <label className="flex items-start gap-2 text-sm text-stone-300">
          <input type="checkbox" className="mt-0.5" checked={entrada} onChange={(e) => setEntrada(e.target.checked)} />
          <span>
            Receber os leads novos neste quadro
            <span className="block text-xs text-stone-500">Os leads que chegarem entram na primeira etapa dele (vale para toda a equipe).</span>
          </span>
        </label>
        <p className="text-xs text-stone-500">O quadro vale para toda a empresa: os vendedores passam a vê-lo também.</p>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button onClick={salvar} disabled={!nome.trim() || !etapas.length || saving}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Criar quadro
          </Button>
        </div>
      </div>
    </Modal>
  )
}

/** Criar, renomear, reordenar, definir entrada e arquivar quadros. Nunca apaga. */
export function QuadrosManagerModal({ open, onClose, quadros, setQuadros, applyPayload, stages, onChanged, onNew, onEditStages }) {
  const toast = useToast()
  const [busy, setBusy] = useState(null)
  const [dragId, setDragId] = useState(null)
  const [overId, setOverId] = useState(null)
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
      if (applyPayload) applyPayload(data)
      else if (Array.isArray(data?.quadros)) setQuadros(data.quadros)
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

  const saveOrder = (next) => void run('reorder', () => reorderCrmQuadros([...next, ...arquivados].map((q) => q.id)))

  const move = (idx, dir) => {
    const next = [...ativos]
    const j = idx + dir
    if (j < 0 || j >= next.length) return
    ;[next[idx], next[j]] = [next[j], next[idx]]
    saveOrder(next)
  }

  const dropBefore = (fromId, toId) => {
    if (!fromId || fromId === toId) return
    const next = ativos.filter((q) => q.id !== fromId)
    const from = ativos.find((q) => q.id === fromId)
    const at = next.findIndex((q) => q.id === toId)
    if (!from || at < 0) return
    next.splice(at, 0, from)
    saveOrder(next)
  }

  const destinoOptions = archiving
    ? (stages || []).filter((s) => {
        const b = stageBoardId(s, padraoId)
        return b && b !== archiving.id && ativos.some((q) => q.id === b)
      })
    : []

  return (
    <Modal isOpen={open} onClose={onClose} title="Gerenciar quadros" size="lg">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-stone-500">
            Os quadros valem para toda a empresa. Arraste para mudar a ordem das abas. Nada é apagado: quadros só são arquivados.
          </p>
          <Button size="sm" onClick={onNew}>
            <Plus className="h-4 w-4" /> Novo quadro
          </Button>
        </div>

        <div className="space-y-2">
          {ativos.map((q, i) => (
            <div
              key={q.id}
              onDragOver={(e) => {
                e.preventDefault()
                if (dragId && dragId !== q.id) setOverId(q.id)
              }}
              onDrop={(e) => {
                e.preventDefault()
                const fromId = dragId || e.dataTransfer.getData('text/plain')
                setDragId(null)
                setOverId(null)
                dropBefore(fromId, q.id)
              }}
              className={`flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 transition ${
                overId === q.id && dragId && dragId !== q.id
                  ? 'border-accent-500/70 bg-accent-500/10'
                  : dragId === q.id
                    ? 'border-brand-600 bg-brand-900/60 opacity-50'
                    : 'border-brand-700 bg-brand-900/60'
              }`}
            >
              <button
                type="button"
                draggable={!busy}
                onDragStart={(e) => {
                  setDragId(q.id)
                  e.dataTransfer.effectAllowed = 'move'
                  e.dataTransfer.setData('text/plain', q.id)
                }}
                onDragEnd={() => {
                  setDragId(null)
                  setOverId(null)
                }}
                className="cursor-grab touch-none rounded-lg p-1 text-stone-500 hover:bg-white/5 hover:text-stone-200 active:cursor-grabbing"
                title="Arrastar para reordenar"
                aria-label={`Arrastar quadro ${q.nome}`}
              >
                <GripVertical className="h-4 w-4" />
              </button>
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
                  <Button size="sm" variant="ghost" onClick={() => onEditStages?.(q.id)} title="Editar as etapas deste quadro">
                    <Kanban className="h-3.5 w-3.5" /> Etapas
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    title="Renomear"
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
