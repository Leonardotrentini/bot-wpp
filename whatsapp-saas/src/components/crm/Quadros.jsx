/**
 * Quadros (vários Kanbans) — só aparece quando a flag está ligada (na conta ou no dono da empresa:
 * GET /crm/quadros → habilitado). Com a flag desligada nada daqui é renderizado.
 * Quadros são da empresa: só o dono cria/gerencia (podeGerenciar); vendedores usam.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Archive, ArrowDown, ArrowUp, Check, Columns3, Inbox, Pencil, Plus, Settings2, Trash2, UsersRound } from 'lucide-react'
import { Button } from '../common/Button.jsx'
import { Menu } from '../common/Menu.jsx'
import { ConfirmModal, Modal } from '../common/Modal.jsx'
import { Input } from '../common/Input.jsx'
import { Select } from '../common/Select.jsx'
import { Tabs } from '../common/Tabs.jsx'
import { FieldLabel } from '../common/Field.jsx'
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
import { NameColorForm } from './funnel/NameColorForm.jsx'
import { RowMenu } from './funnel/RowMenu.jsx'
import { ColorField, Dot, useRowDrag } from './funnel/pieces.jsx'
import { move, nameKey, plural, serverMessage, STAGE_COLORS } from './funnel/funnelHelpers.js'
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
  /** O servidor já respondeu nesta visita. */
  const [ready, setReady] = useState(false)
  /** A primeira tentativa terminou, com ou sem resposta: a tela não precisa mais esperar. */
  const [tried, setTried] = useState(false)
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
      setReady(true)
      writeQuadrosCache(userId, data)
    })
    const { promise } = loadRef.current
    void promise.then(() => setTried(true))
    return promise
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

  return { habilitado, quadros, ativos, padrao, selected, setSelectedId, setQuadros, applyPayload, podeGerenciar, vendedores, reload, ready, tried }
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

/** Abas de quadros + "Novo quadro" e "Organizar quadros" (só o dono). */
export function QuadrosBar({ ativos, selected, onSelect, podeGerenciar = false, onNew, onManage }) {
  return (
    <div className="flex items-center gap-2">
      <Tabs label="Quadros" tabs={ativos.map((q) => ({ id: q.id, label: q.nome }))} active={selected?.id} onChange={onSelect} className="min-w-0 flex-1" />
      {podeGerenciar ? (
        <Menu
          label="Quadros"
          icon={Settings2}
          items={[
            { label: 'Novo quadro', icon: Plus, onSelect: onNew },
            { label: 'Organizar quadros', icon: Settings2, onSelect: onManage },
          ]}
        />
      ) : null}
    </div>
  )
}

const PERMISSOES = [
  // usar: só usa o que já existe. editar_etapas: também mexe nas etapas do quadro, para toda a equipe.
  { id: 'usar', label: 'Só mover e pôr tags' },
  { id: 'editar_etapas', label: 'Controle total das etapas' },
]

function CheckRow({ checked, disabled, onChange, children, className = '' }) {
  return (
    <label className={`flex min-h-9 min-w-0 items-center gap-2.5 text-sm max-lg:min-h-11 max-lg:text-base ${disabled ? 'opacity-60' : 'cursor-pointer'} ${className}`}>
      <input type="checkbox" className="vg-checkbox shrink-0" checked={checked} disabled={disabled} onChange={(e) => onChange?.(e.target.checked)} />
      {children}
    </label>
  )
}

/**
 * Equipe do quadro: quem atua, a permissão e quem recebe os contatos novos aqui (por pessoa).
 * itens = [{ userId, nome, naEquipe, permissao, recebeLeads, contatos? }]. Linha do dono opcional (sempre atua).
 */
export function EquipeLista({ itens, onChange, disabled = false, donoRecebeLeads, onDonoRecebeLeads }) {
  const set = (userId, patch) => onChange(itens.map((it) => (it.userId === userId ? { ...it, ...patch } : it)))
  return (
    <div>
      <ul className="divide-y divide-line rounded-xl border border-line px-4 py-1">
        {onDonoRecebeLeads ? (
          <li className="py-1.5">
            <p className="flex min-h-9 items-center gap-1.5 text-sm font-semibold max-lg:text-base">
              Você <span className="font-normal text-ink3">sempre vê todos os quadros</span>
            </p>
            <CheckRow checked={Boolean(donoRecebeLeads)} disabled={disabled} onChange={onDonoRecebeLeads}>
              Recebe contatos novos aqui
            </CheckRow>
          </li>
        ) : null}
        {itens.map((it) => (
          <li key={it.userId} className="py-1.5">
            <CheckRow checked={it.naEquipe} disabled={disabled} onChange={(on) => set(it.userId, { naEquipe: on, ...(on ? {} : { recebeLeads: false }) })}>
              <span className="truncate font-semibold">{it.nome}</span>
              {it.contatos ? <span className="shrink-0 text-ink3">{plural(it.contatos, 'contato aqui', 'contatos aqui')}</span> : null}
            </CheckRow>
            {it.naEquipe ? (
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1 pb-1.5 pl-7">
                <Select className="w-[230px] max-lg:w-full" aria-label={`O que ${it.nome} pode fazer`} value={it.permissao || 'usar'} disabled={disabled} onChange={(e) => set(it.userId, { permissao: e.target.value })}>
                  {PERMISSOES.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </Select>
                <CheckRow checked={Boolean(it.recebeLeads)} disabled={disabled} onChange={(v) => set(it.userId, { recebeLeads: v })}>
                  Recebe contatos novos aqui
                </CheckRow>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-ink3">
        Quem recebe contatos novos aqui: eles entram na primeira etapa deste quadro. Para os outros, continuam entrando onde entram hoje. Os contatos que já existem não mudam.
      </p>
    </div>
  )
}

/** Criar quadro: nome, etapas novas ou copiadas (com cor e ordem), equipe e quem recebe os contatos novos. */
export function NovoQuadroModal({ open, onClose, existingStages = [], vendedores = [], onCreated }) {
  const toast = useToast()
  const [nome, setNome] = useState('')
  const [etapas, setEtapas] = useState([])
  const [entrada, setEntrada] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [equipe, setEquipe] = useState([])
  const drag = useRowDrag((from, to) => setEtapas((prev) => move(prev, from, to)), saving)

  const wasOpen = useRef(false)
  useEffect(() => {
    // Só na abertura: a equipe relida no meio não pode apagar o que já foi preenchido.
    if (open && !wasOpen.current) {
      setEquipe(vendedores.map((v) => ({ userId: v.userId, nome: v.nome, naEquipe: false, permissao: 'usar', recebeLeads: false })))
      setNome('')
      setEtapas([])
      setEntrada(false)
      setError('')
    }
    wasOpen.current = open
  }, [open, vendedores])

  // Etapas que já existem na conta (todos os quadros), sem repetir nome.
  const existentes = useMemo(() => {
    const seen = new Map()
    for (const s of existingStages) {
      const k = nameKey(s.name)
      if (k && !seen.has(k)) seen.set(k, { nome: s.name, cor: s.color || '#64748b' })
    }
    return [...seen.values()]
  }, [existingStages])

  const jaTem = (n) => etapas.some((e) => nameKey(e.nome) === nameKey(n))
  // Marcada só quando a etapa veio copiada. Digitar um nome igual cria uma etapa nova.
  const jaCopiou = (n) => etapas.some((e) => e.copia && nameKey(e.nome) === nameKey(n))
  const adicionar = (n, cor, copia = false) => {
    if (jaTem(n)) return `A etapa ${n} já está na lista.`
    setEtapas((prev) => [...prev, { nome: n, cor, copia }])
    return ''
  }
  // Copiar leva só nome e cor. A etapa original fica onde está, com os contatos dela.
  const alternar = (e) => {
    if (jaCopiou(e.nome)) setEtapas((prev) => prev.filter((x) => !(x.copia && nameKey(x.nome) === nameKey(e.nome))))
    else {
      const problema = adicionar(e.nome, e.cor, true)
      if (problema) toast.info(problema)
    }
  }

  const salvar = async () => {
    setSaving(true)
    setError('')
    try {
      const { data } = await createCrmQuadro({
        nome: nome.trim(),
        etapas: etapas.map((e) => ({ nome: e.nome, cor: /^#[0-9a-fA-F]{6}$/.test(e.cor) ? e.cor : undefined })),
        entradaDeLeads: entrada,
        ...(vendedores.length
          ? { equipe: equipe.filter((e) => e.naEquipe).map((e) => ({ userId: e.userId, permissao: e.permissao, recebeLeads: Boolean(e.recebeLeads) })) }
          : {}),
      })
      toast.success(`Quadro ${nome.trim()} criado.`)
      onCreated?.(data)
      onClose()
    } catch (err) {
      setError(serverMessage(err, 'Não deu para criar o quadro.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      isOpen={open}
      onClose={() => (saving ? undefined : onClose())}
      title="Novo quadro"
      size="md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button onClick={salvar} disabled={!nome.trim() || !etapas.length} loading={saving}>
            Criar quadro
          </Button>
        </>
      }
    >
      <div className="grid gap-6">
        <Input label="Nome do quadro" placeholder="Pós-venda" value={nome} maxLength={40} onChange={(e) => setNome(e.target.value)} />

        <div className="grid gap-3">
          <FieldLabel>Etapas</FieldLabel>
          {etapas.length ? (
            <ul className="-mt-1 divide-y divide-line rounded-xl border border-line">
              {etapas.map((e, i) => (
                <li key={nameKey(e.nome)} {...drag.row(i)} className={`flex min-h-12 items-center gap-2 pl-2 pr-1.5 ${drag.rowClass(i)}`}>
                  {drag.handle(i, `Arrastar ${e.nome}`)}
                  <ColorField value={e.cor} label={`Cor de ${e.nome}`} onChange={(cor) => setEtapas((prev) => prev.map((x, j) => (j === i ? { ...x, cor } : x)))} />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium max-lg:text-base">{e.nome}</span>
                  {i === 0 ? <span className="shrink-0 text-xs text-ink3">primeira</span> : null}
                  <RowMenu
                    label={`Mais opções de ${e.nome}`}
                    items={[
                      { label: 'Subir', icon: ArrowUp, disabled: i === 0, onSelect: () => setEtapas((p) => move(p, i, i - 1)) },
                      { label: 'Descer', icon: ArrowDown, disabled: i === etapas.length - 1, onSelect: () => setEtapas((p) => move(p, i, i + 1)) },
                      { label: 'Tirar', icon: Trash2, danger: true, onSelect: () => setEtapas((p) => p.filter((_, j) => j !== i)) },
                    ]}
                  />
                </li>
              ))}
            </ul>
          ) : null}
          <NameColorForm
            placeholder="Nova etapa"
            colorLabel="Cor da etapa"
            submitLabel="Adicionar"
            nextColor={(c) => STAGE_COLORS[(STAGE_COLORS.indexOf(c) + 1) % STAGE_COLORS.length]}
            onSubmit={async (f) => adicionar(f.name, f.color)}
          />
          {existentes.length ? (
            <div>
              <p className="mb-2 text-sm text-ink2">Ou copie das que você já tem. Vai só o nome e a cor.</p>
              <div className="flex flex-wrap gap-2">
                {existentes.map((e) => {
                  const on = jaCopiou(e.nome)
                  return (
                    <button
                      key={nameKey(e.nome)}
                      type="button"
                      aria-pressed={on}
                      onClick={() => alternar(e)}
                      className={`flex h-8 max-w-full items-center gap-2 rounded-lg border px-2.5 text-sm max-lg:h-11 ${on ? 'border-go bg-sel font-semibold text-ink' : 'border-line text-ink2 hover:bg-s2 hover:text-ink'}`}
                    >
                      {on ? <Check size={14} strokeWidth={2} className="text-go" aria-hidden /> : <Dot color={e.cor} />}
                      <span className="truncate">{e.nome}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          ) : null}
        </div>

        {vendedores.length ? (
          <div>
            <FieldLabel>Quem usa este quadro</FieldLabel>
            <EquipeLista itens={equipe} onChange={setEquipe} disabled={saving} donoRecebeLeads={entrada} onDonoRecebeLeads={setEntrada} />
          </div>
        ) : (
          <CheckRow checked={entrada} disabled={saving} onChange={setEntrada}>
            Os contatos novos entram neste quadro
          </CheckRow>
        )}
        {error ? (
          <p role="alert" className="text-sm text-err">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  )
}

function DestinoSelect({ quadros, stages, exceto, padraoId, value, onChange, disabled }) {
  const ativos = quadros.filter((q) => !q.arquivado)
  const destinos = (stages || []).filter((s) => {
    const b = stageBoardId(s, padraoId)
    return b && b !== exceto && ativos.some((q) => q.id === b)
  })
  return (
    <Select label="Mover os contatos para" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      <option value="">Escolha a etapa</option>
      {destinos.map((s) => (
        <option key={s.id} value={s.id}>
          {boardStageLabel({ ...s, quadroId: stageBoardId(s, padraoId) }, quadros)}
        </option>
      ))}
    </Select>
  )
}

function EquipeModal({ quadro, quadros, stages, padraoId, onClose, onSaved }) {
  const toast = useToast()
  const [itens, setItens] = useState(() => quadro.equipe.map((e) => ({ ...e })))
  const [dono, setDono] = useState(Boolean(quadro.entradaDeLeads))
  const [pendente, setPendente] = useState(null)
  const [mover, setMover] = useState('')
  const [busy, setBusy] = useState(false)
  const salvar = async () => {
    setBusy(true)
    try {
      const { data } = await setCrmQuadroEquipe(quadro.id, {
        equipe: itens.map((e) => ({ userId: e.userId, naEquipe: e.naEquipe, permissao: e.permissao, recebeLeads: Boolean(e.naEquipe && e.recebeLeads) })),
        donoRecebeLeads: dono,
        ...(mover ? { moverParaEtapaId: mover } : {}),
      })
      toast.success('Equipe do quadro salva.')
      onSaved(data)
    } catch (err) {
      const d = err?.response?.data
      if (d?.error === 'QUADRO_COM_CONTATOS') setPendente(d)
      else toast.error(serverMessage(err, 'Não deu para salvar a equipe.'))
      setBusy(false)
    }
  }
  return (
    <Modal
      isOpen
      onClose={() => (busy ? undefined : onClose())}
      title={`Equipe de ${quadro.nome}`}
      size="md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button onClick={salvar} loading={busy} disabled={Boolean(pendente && !mover)}>
            Salvar equipe
          </Button>
        </>
      }
    >
      <EquipeLista itens={itens} onChange={setItens} disabled={busy} donoRecebeLeads={dono} onDonoRecebeLeads={setDono} />
      {pendente ? (
        <div role="alert" className="mt-4 grid gap-3 rounded-xl border border-warn/35 bg-warn-bg p-4 text-sm">
          <p>{serverMessage({ response: { data: pendente } }, '')} Nada é apagado.</p>
          <DestinoSelect quadros={quadros} stages={stages} exceto={quadro.id} padraoId={padraoId} value={mover} onChange={setMover} disabled={busy} />
        </div>
      ) : null}
    </Modal>
  )
}

function Renomear({ quadro, onSave, onCancel, busy }) {
  const [nome, setNome] = useState(quadro.nome)
  return (
    <form
      className="flex items-start gap-2 p-3"
      onSubmit={(e) => {
        e.preventDefault()
        if (nome.trim()) onSave(nome.trim())
      }}
    >
      <div className="min-w-0 flex-1">
        <Input
          aria-label="Nome do quadro"
          autoFocus
          maxLength={40}
          value={nome}
          onChange={(e) => setNome(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return
            e.stopPropagation()
            onCancel()
          }}
        />
      </div>
      <Button variant="ghost" onClick={onCancel} disabled={busy}>
        Cancelar
      </Button>
      <Button type="submit" disabled={!nome.trim()} loading={busy}>
        Salvar
      </Button>
    </form>
  )
}

/** Criar, renomear, ordenar, escolher quem recebe contatos novos e arquivar quadros. Nunca apaga. */
export function QuadrosManagerModal({ open, onClose, quadros, setQuadros, applyPayload, stages, onChanged, onNew, onEditStages }) {
  const toast = useToast()
  const [busy, setBusy] = useState(null)
  const [renaming, setRenaming] = useState(null)
  const [archiving, setArchiving] = useState(null)
  const [moverPara, setMoverPara] = useState('')
  const [equipeDe, setEquipeDe] = useState(null)

  const ativos = quadros.filter((q) => !q.arquivado)
  const arquivados = quadros.filter((q) => q.arquivado)
  const padraoId = quadros.find((q) => q.padrao)?.id
  const apply = (data) => {
    if (applyPayload) applyPayload(data)
    else if (Array.isArray(data?.quadros)) setQuadros(data.quadros)
  }

  const run = async (key, fn, okMsg) => {
    setBusy(key)
    try {
      const { data } = await fn()
      apply(data)
      if (okMsg) toast.success(okMsg)
      onChanged?.()
      return data || true
    } catch (err) {
      toast.error(serverMessage(err, 'Não deu para salvar.'))
      return null
    } finally {
      setBusy(null)
    }
  }
  const order = (from, to) => {
    const next = move(ativos, from, to)
    if (next !== ativos) void run('ordem', () => reorderCrmQuadros([...next, ...arquivados].map((q) => q.id)))
  }
  const drag = useRowDrag(order, Boolean(busy))

  return (
    <>
      <Modal
        isOpen={open}
        onClose={onClose}
        title="Quadros"
        size="md"
        footer={
          <Button variant="secondary" onClick={onNew}>
            <Plus size={18} strokeWidth={1.8} aria-hidden /> Novo quadro
          </Button>
        }
      >
        <p className="mb-3 text-sm text-ink2">Cada pessoa da equipe vê só os quadros em que você a colocou.</p>
        <ul className="divide-y divide-line rounded-xl border border-line">
          {ativos.map((q, i) => (
            <li key={q.id} {...drag.row(i)} className={drag.rowClass(i)}>
              {renaming === q.id ? (
                <Renomear
                  quadro={q}
                  busy={busy === 'nome'}
                  onCancel={() => setRenaming(null)}
                  onSave={(nome) => void run('nome', () => updateCrmQuadro(q.id, { nome }), 'Quadro renomeado.').then((d) => d && setRenaming(null))}
                />
              ) : (
                <div className="flex min-h-14 items-center gap-2 py-2 pl-2 pr-1.5 max-lg:pl-4">
                  {drag.handle(i, `Arrastar ${q.nome}`)}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold max-lg:text-base">{q.nome}</p>
                    <p className="text-xs text-ink3 max-lg:text-sm">
                      {plural(q.etapas ?? 0, 'etapa', 'etapas')}, {plural(q.contatos ?? 0, 'contato', 'contatos')}
                      {q.entradaDeLeads ? <span className="text-ink2">. Recebe os contatos novos</span> : null}
                    </p>
                  </div>
                  <RowMenu
                    label={`Mais opções de ${q.nome}`}
                    items={[
                      { label: 'Renomear', icon: Pencil, onSelect: () => setRenaming(q.id) },
                      { label: 'Etapas', icon: Columns3, onSelect: () => onEditStages?.(q.id) },
                      !q.padrao && q.equipe?.length ? { label: 'Equipe', icon: UsersRound, onSelect: () => setEquipeDe(q) } : null,
                      q.entradaDeLeads
                        ? null
                        : {
                            label: 'Receber os contatos novos',
                            icon: Inbox,
                            hint: 'Vale para você e para a equipe do quadro',
                            onSelect: () => void run('entrada', () => updateCrmQuadro(q.id, { entradaDeLeads: true }), `Os contatos novos agora entram em ${q.nome}.`),
                          },
                      { divider: true },
                      { label: 'Subir', icon: ArrowUp, disabled: i === 0 || Boolean(busy), onSelect: () => order(i, i - 1) },
                      { label: 'Descer', icon: ArrowDown, disabled: i === ativos.length - 1 || Boolean(busy), onSelect: () => order(i, i + 1) },
                      q.padrao ? null : { divider: true },
                      q.padrao
                        ? null
                        : {
                            label: 'Arquivar',
                            icon: Archive,
                            disabled: q.entradaDeLeads,
                            hint: q.entradaDeLeads ? 'Antes, escolha outro quadro para os contatos novos' : undefined,
                            onSelect: () => {
                              setMoverPara('')
                              setArchiving(q)
                            },
                          },
                    ]}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
        {arquivados.length ? (
          <div className="mt-5">
            <p className="mb-1 text-xs text-ink3">Arquivados</p>
            <ul className="divide-y divide-line">
              {arquivados.map((q) => (
                <li key={q.id} className="flex min-h-12 items-center gap-3 text-sm text-ink2">
                  <span className="min-w-0 flex-1 truncate">{q.nome}</span>
                  <Button variant="ghost" size="sm" disabled={Boolean(busy)} onClick={() => void run('reativar', () => unarchiveCrmQuadro(q.id), 'Quadro de volta.')}>
                    Reativar
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </Modal>
      {equipeDe ? (
        <EquipeModal
          quadro={equipeDe}
          quadros={quadros}
          stages={stages}
          padraoId={padraoId}
          onClose={() => setEquipeDe(null)}
          onSaved={(data) => {
            apply(data)
            setEquipeDe(null)
            onChanged?.()
          }}
        />
      ) : null}
      <ConfirmModal
        isOpen={Boolean(archiving)}
        onClose={() => (busy ? undefined : setArchiving(null))}
        onConfirm={() => {
          if (archiving.contatos > 0 && !moverPara) {
            toast.info('Escolha a etapa de destino.')
            return
          }
          void run('arquivar', () => archiveCrmQuadro(archiving.id, archiving.contatos > 0 ? { moverParaEtapaId: moverPara } : {}), 'Quadro arquivado.').then((d) => d && setArchiving(null))
        }}
        title={`Arquivar ${archiving?.nome || ''}?`}
        confirmLabel="Arquivar quadro"
        loadingLabel="Arquivando…"
        variant="primary"
        loading={busy === 'arquivar'}
        message={archiving?.contatos > 0 ? `Nada é apagado. O quadro tem ${plural(archiving.contatos, 'contato', 'contatos')}: escolha para onde vão.` : 'Nada é apagado. O quadro está vazio e pode voltar quando você quiser.'}
      >
        {archiving?.contatos > 0 ? (
          <div className="mt-4">
            <DestinoSelect quadros={quadros} stages={stages} exceto={archiving.id} padraoId={padraoId} value={moverPara} onChange={setMoverPara} disabled={Boolean(busy)} />
          </div>
        ) : null}
      </ConfirmModal>
    </>
  )
}

/**
 * "Mover para outro quadro": escolhe quadro + etapa. value = stageId ('' = Sem etapa, só no quadro de entrada).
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
        {board?.entradaDeLeads ? <option value="">Sem etapa</option> : null}
        {boardStages.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </Select>
    </div>
  )
}
