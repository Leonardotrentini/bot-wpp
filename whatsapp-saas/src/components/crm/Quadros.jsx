/**
 * Quadros (vários Kanbans) — só aparece quando a flag está ligada (na conta ou no dono da empresa:
 * GET /crm/quadros → habilitado). Com a flag desligada nada daqui é renderizado.
 * Quadros são da empresa: só o dono cria/gerencia (podeGerenciar); vendedores usam.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Archive, ArrowDown, ArrowUp, Check, GripVertical, Inbox, Kanban, Loader2, Pencil, Plus, Settings2, Star, Trash2, Users } from 'lucide-react'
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
  setCrmQuadroEquipe,
} from '../../services/api.js'
import { loadQuadrosWithRetry, normalizeQuadros, readQuadrosCache, writeQuadrosCache } from '../../lib/quadrosState.js'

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
  const [initial] = useState(() => readQuadrosCache(userId))
  const [habilitado, setHabilitado] = useState(initial.habilitado)
  const [quadros, setQuadros] = useState(initial.quadros)
  const [podeGerenciar, setPodeGerenciar] = useState(initial.podeGerenciar)
  const [vendedores, setVendedores] = useState(initial.vendedores)
  const [selectedId, setSelectedIdState] = useState(() => readStoredBoard(userId))
  const loadRef = useRef(null)

  const applyAll = useCallback((data) => {
    const next = normalizeQuadros(data)
    setHabilitado(next.habilitado)
    setQuadros(next.quadros)
    setPodeGerenciar(next.podeGerenciar)
    setVendedores(next.vendedores)
  }, [])

  // Falha/timeout mantém a última lista conhecida e tenta de novo; só o servidor pode dizer que está desligado.
  const reload = useCallback(() => {
    loadRef.current?.cancel()
    loadRef.current = loadQuadrosWithRetry(getCrmQuadros, (data) => {
      applyAll(data)
      writeQuadrosCache(userId, data)
    })
    return loadRef.current.promise
  }, [userId, applyAll])

  useEffect(() => {
    setSelectedIdState(readStoredBoard(userId))
    applyAll(readQuadrosCache(userId))
    void reload()
    return () => loadRef.current?.cancel()
  }, [userId, reload, applyAll])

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
    if (Array.isArray(data?.vendedores)) setVendedores(data.vendedores)
  }, [])

  return { habilitado, quadros, ativos, padrao, selected, setSelectedId, setQuadros, applyPayload, podeGerenciar, vendedores, reload }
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

const PERMISSOES = [
  // usar: só usa o que já existe (move os próprios contatos, tags, conversas). editar_etapas: também mexe nas etapas.
  { id: 'usar', label: 'Apenas mover e adicionar tags' },
  { id: 'editar_etapas', label: 'Controle total' },
]

function LeadsCheck({ checked, disabled, onChange }) {
  return (
    <label
      className={`flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-xs transition ${
        checked && !disabled ? 'border-accent-500/50 bg-accent-500/15 text-accent-100' : 'border-brand-700 text-stone-400'
      } ${disabled ? 'opacity-40' : 'cursor-pointer'}`}
      title="Os leads novos desta pessoa entram na primeira etapa deste quadro"
    >
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <Inbox className="h-3.5 w-3.5" /> Recebe leads novos
    </label>
  )
}

/**
 * Equipe do quadro: quem atua, a permissão e quem recebe os leads novos aqui (por pessoa).
 * itens = [{ userId, nome, naEquipe, permissao, recebeLeads, contatos? }]. Linha do dono opcional (sempre atua).
 */
export function EquipeLista({ itens, onChange, disabled = false, donoRecebeLeads, onDonoRecebeLeads }) {
  const set = (userId, patch) => onChange(itens.map((it) => (it.userId === userId ? { ...it, ...patch } : it)))
  return (
    <div className="space-y-2">
      {onDonoRecebeLeads ? (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-brand-700/60 bg-brand-900/50 px-3 py-2">
          <span className="flex min-w-0 flex-1 items-center gap-2 text-sm text-stone-200">
            <input type="checkbox" checked disabled />
            <span className="truncate">Você (dono)</span>
            <span className="text-xs text-stone-500">· atua em todos</span>
          </span>
          <LeadsCheck checked={Boolean(donoRecebeLeads)} disabled={disabled} onChange={onDonoRecebeLeads} />
        </div>
      ) : null}
      {itens.map((it) => (
        <div key={it.userId} className="flex flex-wrap items-center gap-2 rounded-xl border border-brand-700/60 bg-brand-900/50 px-3 py-2">
          <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-sm text-stone-200">
            <input
              type="checkbox"
              checked={it.naEquipe}
              disabled={disabled}
              onChange={(e) => set(it.userId, { naEquipe: e.target.checked, ...(e.target.checked ? {} : { recebeLeads: false }) })}
            />
            <span className="truncate">{it.nome}</span>
            {it.contatos ? <span className="text-xs text-stone-500">· {it.contatos} contato(s) aqui</span> : null}
          </label>
          <select
            value={it.permissao || 'usar'}
            disabled={disabled || !it.naEquipe}
            onChange={(e) => set(it.userId, { permissao: e.target.value })}
            className="rounded-lg border border-brand-700 bg-brand-950 px-2 py-1.5 text-xs text-stone-200 focus:border-accent-500/50 focus:outline-none disabled:opacity-40"
            aria-label={`Permissão de ${it.nome}`}
          >
            {PERMISSOES.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
          <LeadsCheck checked={Boolean(it.recebeLeads)} disabled={disabled || !it.naEquipe} onChange={(v) => set(it.userId, { recebeLeads: v })} />
        </div>
      ))}
      <p className="text-xs text-stone-500">
        "Recebe leads novos": os leads que chegarem para essa pessoa entram na primeira etapa deste quadro. Quem não marcar continua recebendo onde
        está hoje (normalmente o Principal). Contatos que já existem não mudam.
      </p>
    </div>
  )
}

const CORES_NOVAS = ['#38bdf8', '#60a5fa', '#a78bfa', '#f472b6', '#fb923c', '#facc15', '#34d399', '#f87171', '#94a3b8']
const nomeKey = (n) => String(n || '').trim().toLowerCase()

/**
 * Criar quadro: nome + etapas no estilo da tela Estágios (criar com cor, ou escolher as que já existem na conta),
 * arrastar para ordenar; a primeira é a etapa padrão. Opção de receber os leads novos.
 */
export function NovoQuadroModal({ open, onClose, existingStages = [], vendedores = [], onCreated }) {
  const toast = useToast()
  const [nome, setNome] = useState('')
  const [etapas, setEtapas] = useState([])
  const [novaEtapa, setNovaEtapa] = useState('')
  const [novaCor, setNovaCor] = useState(CORES_NOVAS[0])
  const [entrada, setEntrada] = useState(false)
  const [saving, setSaving] = useState(false)
  const [dragIdx, setDragIdx] = useState(null)
  const [overIdx, setOverIdx] = useState(null)
  const [equipe, setEquipe] = useState([])

  useEffect(() => {
    if (!open) return
    // Equipe: ninguém vem marcado. O dono escolhe quem atua (quem fica desmarcado não ganha nada na conta).
    setEquipe(vendedores.map((v) => ({ userId: v.userId, nome: v.nome, naEquipe: false, permissao: 'usar', recebeLeads: false })))
    setNome('')
    setEtapas([])
    setNovaEtapa('')
    setNovaCor(CORES_NOVAS[0])
    setEntrada(false)
  }, [open, vendedores])

  // Etapas que já existem na conta (todos os quadros), sem repetir nome.
  const existentes = useMemo(() => {
    const seen = new Set()
    const out = []
    for (const s of existingStages) {
      const k = nomeKey(s.name)
      if (!k || seen.has(k)) continue
      seen.add(k)
      out.push({ nome: s.name, cor: s.color || '#64748b' })
    }
    return out
  }, [existingStages])

  const jaTem = (n) => etapas.some((e) => nomeKey(e.nome) === nomeKey(n))
  // Chip marcado só quando a etapa foi reaproveitada pelo chip (cópia). Digitar um nome igual cria uma etapa nova.
  const jaCopiou = (n) => etapas.some((e) => e.copia && nomeKey(e.nome) === nomeKey(n))

  const adicionar = (n, cor, copia = false) => {
    const nomeLimpo = String(n || '').trim().slice(0, 40)
    if (!nomeLimpo) return
    if (jaTem(nomeLimpo)) {
      toast.error(`A etapa "${nomeLimpo}" já está na lista.`)
      return
    }
    setEtapas((prev) => [...prev, { nome: nomeLimpo, cor, copia }])
  }

  const criarNova = () => {
    if (!novaEtapa.trim()) return
    adicionar(novaEtapa, novaCor)
    setNovaEtapa('')
    setNovaCor(CORES_NOVAS[(CORES_NOVAS.indexOf(novaCor) + 1) % CORES_NOVAS.length])
  }

  // Reaproveitar = COPIAR nome e cor para o quadro novo. A etapa original fica onde está, com os contatos dela.
  const alternarExistente = (e) => {
    if (jaCopiou(e.nome)) setEtapas((prev) => prev.filter((x) => !(x.copia && nomeKey(x.nome) === nomeKey(e.nome))))
    else adicionar(e.nome, e.cor, true)
  }

  const moverPara = (from, to) => {
    if (from == null || from === to) return
    setEtapas((prev) => {
      const next = [...prev]
      const [item] = next.splice(from, 1)
      next.splice(to, 0, item)
      return next
    })
  }

  const salvar = async () => {
    if (!nome.trim() || !etapas.length) return
    setSaving(true)
    try {
      const { data } = await createCrmQuadro({
        nome: nome.trim(),
        etapas: etapas.map((e) => ({ nome: e.nome, cor: /^#[0-9a-fA-F]{6}$/.test(e.cor) ? e.cor : undefined })),
        entradaDeLeads: entrada,
        ...(vendedores.length
          ? { equipe: equipe.filter((e) => e.naEquipe).map((e) => ({ userId: e.userId, permissao: e.permissao, recebeLeads: Boolean(e.recebeLeads) })) }
          : {}),
      })
      toast.success(`Quadro "${nome.trim()}" criado.`)
      onCreated?.(data)
      onClose()
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Falha ao criar o quadro.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal isOpen={open} onClose={onClose} title="Novo quadro" size="lg">
      <div className="space-y-5">
        <Input label="Nome do quadro" placeholder="Ex.: Agente IA" value={nome} onChange={(e) => setNome(e.target.value)} />

        <div>
          <p className="mb-2 text-sm text-stone-300">Etapas</p>
          <div className="flex gap-2">
            <input
              value={novaEtapa}
              onChange={(e) => setNovaEtapa(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  criarNova()
                }
              }}
              placeholder="Nova etapa…"
              className="flex-1 rounded-xl border border-brand-700 bg-brand-900/60 px-3 py-2 text-sm text-stone-100 placeholder:text-stone-500 outline-none focus:border-accent-500/60"
            />
            <input
              type="color"
              value={novaCor}
              onChange={(e) => setNovaCor(e.target.value)}
              className="h-10 w-12 cursor-pointer rounded-lg border border-brand-700 bg-brand-900"
              title="Cor da etapa"
            />
            <Button size="sm" onClick={criarNova} disabled={!novaEtapa.trim()} title="Adicionar etapa">
              <Plus className="h-4 w-4" />
            </Button>
          </div>

          {existentes.length > 0 ? (
            <div className="mt-3">
              <p className="mb-1.5 text-xs text-stone-500">
                Ou copie etapas que você já tem (só o nome e a cor; a original continua no quadro dela, com os contatos):
              </p>
              <div className="flex flex-wrap gap-1.5">
                {existentes.map((e) => {
                  const on = jaCopiou(e.nome)
                  return (
                    <button
                      key={nomeKey(e.nome)}
                      type="button"
                      onClick={() => alternarExistente(e)}
                      className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition ${
                        on
                          ? 'border-accent-500/50 bg-accent-500/15 text-stone-100'
                          : 'border-brand-700 bg-brand-900/60 text-stone-400 hover:border-brand-600 hover:text-stone-200'
                      }`}
                      title={on ? 'Tirar a cópia do quadro novo' : 'Copiar para o quadro novo'}
                    >
                      {on ? <Check className="h-3 w-3 text-accent-300" /> : <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: e.cor }} />}
                      {e.nome}
                    </button>
                  )
                })}
              </div>
            </div>
          ) : null}

          <p className="mt-4 text-xs text-stone-500">
            Arraste pelo ícone <GripVertical className="mx-0.5 inline h-3.5 w-3.5 align-text-bottom" /> para reordenar as colunas. A
            primeira é a etapa padrão.
          </p>
          <div className="mt-2 space-y-2">
            {etapas.length === 0 ? (
              <p className="rounded-xl border border-dashed border-brand-700 px-3 py-4 text-center text-sm text-stone-500">
                Nenhuma etapa ainda: crie acima ou escolha entre as que você já tem.
              </p>
            ) : null}
            {etapas.map((e, i) => (
              <div
                key={nomeKey(e.nome)}
                onDragOver={(ev) => {
                  ev.preventDefault()
                  if (dragIdx != null && dragIdx !== i) setOverIdx(i)
                }}
                onDrop={(ev) => {
                  ev.preventDefault()
                  moverPara(dragIdx, i)
                  setDragIdx(null)
                  setOverIdx(null)
                }}
                className={`flex items-center gap-2 rounded-xl border bg-brand-900/50 px-3 py-2 transition ${
                  overIdx === i && dragIdx !== i
                    ? 'border-accent-500/70 bg-accent-500/10'
                    : dragIdx === i
                      ? 'border-brand-600 opacity-50'
                      : 'border-brand-700/60'
                }`}
              >
                <button
                  type="button"
                  draggable
                  onDragStart={(ev) => {
                    setDragIdx(i)
                    ev.dataTransfer.effectAllowed = 'move'
                    ev.dataTransfer.setData('text/plain', String(i))
                  }}
                  onDragEnd={() => {
                    setDragIdx(null)
                    setOverIdx(null)
                  }}
                  className="cursor-grab touch-none rounded-lg p-1 text-stone-500 transition hover:bg-white/5 hover:text-stone-200 active:cursor-grabbing"
                  title="Arrastar para reordenar"
                  aria-label={`Arrastar etapa ${e.nome}`}
                >
                  <GripVertical className="h-4 w-4" />
                </button>
                <label className="relative h-3 w-3 shrink-0 cursor-pointer rounded-full" style={{ backgroundColor: e.cor }} title="Trocar a cor">
                  <input
                    type="color"
                    value={e.cor}
                    onChange={(ev) => setEtapas((prev) => prev.map((x, j) => (j === i ? { ...x, cor: ev.target.value } : x)))}
                    className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                  />
                </label>
                <span className="flex-1 truncate text-sm text-stone-200">{e.nome}</span>
                {e.copia ? <span className="rounded-full border border-brand-700 px-2 py-0.5 text-xs text-stone-500">cópia</span> : null}
                {i === 0 ? (
                  <span className="rounded-full border border-brand-600 px-2 py-0.5 text-xs text-stone-400">padrão</span>
                ) : null}
                <button
                  type="button"
                  onClick={() => setEtapas((prev) => prev.filter((_, j) => j !== i))}
                  className="rounded-lg p-1.5 text-stone-500 transition hover:bg-white/5 hover:text-red-400"
                  title="Tirar etapa"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>

        {vendedores.length > 0 ? (
          <div>
            <p className="mb-1 flex items-center gap-1.5 text-sm text-stone-300">
              <Users className="h-4 w-4" /> Equipe do quadro
            </p>
            <p className="mb-2 text-xs text-stone-500">
              Quem fica marcado vê o quadro. <strong className="text-stone-400">Apenas mover e adicionar tags</strong>: usa o que já foi
              criado (move os próprios contatos, põe tags, atende). <strong className="text-stone-400">Controle total</strong>: também cria,
              renomeia, reordena e exclui as etapas do quadro, para toda a equipe. Criar quadros e mexer na equipe continua só com você.
            </p>
            <EquipeLista itens={equipe} onChange={setEquipe} donoRecebeLeads={entrada} onDonoRecebeLeads={setEntrada} />
          </div>
        ) : (
          <label className="flex items-start gap-2 text-sm text-stone-300">
            <input type="checkbox" className="mt-0.5" checked={entrada} onChange={(e) => setEntrada(e.target.checked)} />
            <span>
              Receber os leads novos neste quadro
              <span className="block text-xs text-stone-500">Os leads que chegarem entram na primeira etapa dele.</span>
            </span>
          </label>
        )}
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
  const [equipeDe, setEquipeDe] = useState(null)
  const [equipeDraft, setEquipeDraft] = useState([])
  const [equipeMover, setEquipeMover] = useState('')
  const [equipePendente, setEquipePendente] = useState(null)
  const [donoLeads, setDonoLeads] = useState(false)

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
            Os quadros são da empresa: você cria e gerencia aqui, e cada pessoa marcada na equipe recebe o quadro na conta dela, com
            as mesmas etapas. Quem não está na equipe não vê o quadro. O Principal é de cada conta. Arraste para mudar a ordem das
            abas. Nada é apagado: quadros só são arquivados.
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
                      title="Leads novos de você e de todos que atuam neste quadro passam a entrar aqui (para escolher por pessoa, use Equipe)"
                    >
                      <Star className="h-3.5 w-3.5" /> Receber leads
                    </Button>
                  )}
                  {!q.padrao && Array.isArray(q.equipe) && q.equipe.length > 0 ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      title="Quem atua neste quadro e as permissões"
                      onClick={() => {
                        setEquipeDe(q)
                        setEquipeDraft(q.equipe.map((e) => ({ ...e })))
                        setDonoLeads(Boolean(q.entradaDeLeads))
                        setEquipeMover('')
                        setEquipePendente(null)
                      }}
                    >
                      <Users className="h-3.5 w-3.5" /> Equipe
                    </Button>
                  ) : null}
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

        {equipeDe ? (
          <div className="space-y-3 rounded-xl border border-accent-500/30 bg-accent-500/5 p-3 text-sm text-stone-200">
            <p className="flex items-center gap-1.5">
              <Users className="h-4 w-4" /> Equipe de <strong>{equipeDe.nome}</strong>
            </p>
            <EquipeLista
              itens={equipeDraft}
              onChange={setEquipeDraft}
              disabled={busy === 'equipe'}
              donoRecebeLeads={donoLeads}
              onDonoRecebeLeads={setDonoLeads}
            />
            {equipePendente ? (
              <div className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-amber-100">
                <p>{equipePendente.message} Nada é apagado.</p>
                <Select label="Mover os contatos para" value={equipeMover} onChange={(e) => setEquipeMover(e.target.value)}>
                  <option value="">Escolha quadro › etapa</option>
                  {(stages || [])
                    .filter((s) => {
                      const b = stageBoardId(s, padraoId)
                      return b && b !== equipeDe.id && ativos.some((q) => q.id === b)
                    })
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {boardStageLabel({ ...s, quadroId: stageBoardId(s, padraoId) }, quadros)}
                      </option>
                    ))}
                </Select>
              </div>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setEquipeDe(null)}>
                Cancelar
              </Button>
              <Button
                size="sm"
                disabled={busy === 'equipe' || (equipePendente && !equipeMover)}
                onClick={async () => {
                  setBusy('equipe')
                  try {
                    const { data } = await setCrmQuadroEquipe(equipeDe.id, {
                      equipe: equipeDraft.map((e) => ({
                        userId: e.userId,
                        naEquipe: e.naEquipe,
                        permissao: e.permissao,
                        recebeLeads: Boolean(e.naEquipe && e.recebeLeads),
                      })),
                      donoRecebeLeads: donoLeads,
                      ...(equipeMover ? { moverParaEtapaId: equipeMover } : {}),
                    })
                    if (applyPayload) applyPayload(data)
                    toast.success('Equipe do quadro atualizada.')
                    setEquipeDe(null)
                    onChanged?.()
                  } catch (err) {
                    const d = err?.response?.data
                    if (d?.error === 'QUADRO_COM_CONTATOS') setEquipePendente(d)
                    else toast.error(d?.message || 'Falha ao salvar a equipe.')
                  } finally {
                    setBusy(null)
                  }
                }}
              >
                {busy === 'equipe' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Salvar equipe
              </Button>
            </div>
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
