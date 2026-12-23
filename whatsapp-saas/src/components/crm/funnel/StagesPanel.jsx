import { useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, Pencil, Trash2 } from 'lucide-react'
import { Button } from '../../common/Button.jsx'
import { ConfirmModal, Modal } from '../../common/Modal.jsx'
import { Select } from '../../common/Select.jsx'
import { useToast } from '../../../contexts/ToastContext.jsx'
import { createCrmStage, deleteCrmStage, getCrmConversations, patchCrmConversation, reorderCrmStages, updateCrmStage } from '../../../services/api.js'
import { stageBoardId } from '../Quadros.jsx'
import { NameColorForm } from './NameColorForm.jsx'
import { RowMenu } from './RowMenu.jsx'
import { Dot, useRowDrag } from './pieces.jsx'
import { move, nameKey, plural, serverMessage, STAGE_COLORS } from './funnelHelpers.js'

const PAGE = 200

/**
 * Conversas de uma etapa, lidas pelo quadro inteiro e separadas aqui: filtrar pela etapa no servidor
 * esconderia as da equipe, que usam cópias das etapas.
 */
async function readStage(stage, boardId, maxPages) {
  const found = new Map()
  let total = null
  for (let page = 0; page < maxPages; page += 1) {
    const { data } = await getCrmConversations({ ...(boardId ? { quadroId: boardId } : {}), limit: PAGE, offset: page * PAGE, ...(page ? { includeTotal: 0 } : {}) })
    const rows = data?.conversations || []
    if (!page) total = Number(data?.total) || rows.length
    for (const c of rows) if (c.kanbanStageId === stage.id) found.set(c.id, c)
    if (rows.length < PAGE || (page + 1) * PAGE >= total) return { rows: [...found.values()], complete: true }
  }
  return { rows: [...found.values()], complete: false }
}

export function StagesPanel({ open, onClose, stages: all, setStages, quadros, initialBoardId, onChanged }) {
  const toast = useToast()
  const ativos = quadros?.ativos || []
  const padraoId = quadros?.padrao?.id || null
  const [boardId, setBoardId] = useState('')
  const board = ativos.find((q) => q.id === (boardId || initialBoardId)) || quadros?.selected || null
  const readOnly = Boolean(board && !board.padrao && board.daEmpresa && !quadros.podeGerenciar && board.permissao !== 'editar_etapas')
  const list = useMemo(() => (board ? all.filter((s) => stageBoardId(s, padraoId) === board.id) : all), [all, board, padraoId])
  const [editing, setEditing] = useState(null)
  const [ordering, setOrdering] = useState(false)
  /** { stage, rows|null, complete, moving, target, done, busy } */
  const [removing, setRemoving] = useState(null)

  const saveOrder = async (from, to) => {
    const next = move(list, from, to)
    if (next === list || ordering) return
    const before = all
    const ids = new Set(list.map((s) => s.id))
    setStages([...all.filter((s) => !ids.has(s.id)), ...next.map((s, i) => ({ ...s, sortOrder: i }))])
    setOrdering(true)
    try {
      await reorderCrmStages(next.map((s) => s.id))
      onChanged?.()
    } catch (err) {
      setStages(before)
      toast.error(serverMessage(err, 'Não deu para mudar a ordem.'))
    } finally {
      setOrdering(false)
    }
  }
  const drag = useRowDrag(saveOrder, readOnly || ordering)

  const create = async (form) => {
    if (list.some((s) => nameKey(s.name) === nameKey(form.name))) return 'Já existe uma etapa com esse nome neste quadro.'
    try {
      const { data } = await createCrmStage(board ? { ...form, quadroId: board.id } : form)
      setStages((prev) => [...prev, data.stage])
      toast.success('Etapa criada.')
      onChanged?.()
      return ''
    } catch (err) {
      return serverMessage(err, 'Não deu para criar a etapa.')
    }
  }
  const update = async (stage, form) => {
    try {
      const { data } = await updateCrmStage(stage.id, form)
      setStages((prev) => prev.map((s) => (s.id === stage.id ? { ...s, ...data.stage, quadroId: s.quadroId } : s)))
      setEditing(null)
      toast.success('Etapa salva.')
      onChanged?.()
      return ''
    } catch (err) {
      return serverMessage(err, 'Não deu para salvar a etapa.')
    }
  }

  const askRemove = async (stage) => {
    setRemoving({ stage, rows: null, complete: false })
    const read = await readStage(stage, board?.id, 1).catch(() => null)
    setRemoving((r) => (r?.stage.id === stage.id && !r.moving ? { ...r, ...(read || {}), failed: !read } : r))
  }
  const remove = async () => {
    const { stage } = removing
    setRemoving((r) => ({ ...r, busy: true }))
    try {
      await deleteCrmStage(stage.id)
      setStages((prev) => prev.filter((s) => s.id !== stage.id))
      setRemoving(null)
      toast.success('Etapa excluída.')
      onChanged?.({ stageRemoved: stage.id })
    } catch (err) {
      setRemoving((r) => ({ ...r, busy: false }))
      toast.error(serverMessage(err, 'Não deu para excluir a etapa.'))
    }
  }
  const moveAll = async () => {
    const { stage, target } = removing
    if (!target) {
      toast.info('Escolha a etapa de destino.')
      return
    }
    setRemoving((r) => ({ ...r, busy: true, done: 0 }))
    try {
      const { rows } = await readStage(stage, board?.id, 50)
      setRemoving((r) => ({ ...r, rows, count: rows.length }))
      let failed = 0
      for (const [i, c] of rows.entries()) {
        await patchCrmConversation(c.id, { kanbanStageId: target }).catch(() => {
          failed += 1
        })
        setRemoving((r) => ({ ...r, done: i + 1 }))
      }
      const check = await readStage(stage, board?.id, 50)
      setRemoving({ stage, ...check })
      onChanged?.()
      if (failed) toast.error(`${plural(failed, 'conversa não foi movida', 'conversas não foram movidas')}. Tente de novo.`)
      else toast.success(`${plural(rows.length, 'conversa movida', 'conversas movidas')}.`)
    } catch (err) {
      setRemoving((r) => ({ ...r, busy: false }))
      toast.error(serverMessage(err, 'Não deu para mover as conversas.'))
    }
  }

  const r = removing
  const known = r?.rows && r.complete
  const n = r?.rows?.length || 0
  return (
    <>
      <Modal isOpen={open} onClose={onClose} title="Etapas do funil" size="md">
        <div className="grid gap-4">
          {ativos.length > 1 && board ? (
            <Select
              label="Quadro"
              value={board.id}
              onChange={(e) => {
                setBoardId(e.target.value)
                setEditing(null)
              }}
            >
              {ativos.map((q) => (
                <option key={q.id} value={q.id}>
                  {q.nome}
                </option>
              ))}
            </Select>
          ) : null}
          {readOnly ? <p className="text-sm text-ink2">As etapas deste quadro são definidas pelo dono.</p> : null}
          <ul className="divide-y divide-line rounded-xl border border-line">
            {list.map((s, i) => (
              <li key={s.id} {...drag.row(i)} className={drag.rowClass(i)}>
                {editing === s.id ? (
                  <div className="p-3">
                    <NameColorForm initial={s} placeholder="Nome da etapa" colorLabel="Cor da etapa" submitLabel="Salvar" onSubmit={(f) => update(s, f)} onCancel={() => setEditing(null)} />
                  </div>
                ) : (
                  <div className={`flex min-h-12 items-center gap-3 pr-1.5 ${readOnly ? 'pl-4' : 'pl-2 max-lg:pl-4'}`}>
                    {readOnly ? null : drag.handle(i, `Arrastar ${s.name}`)}
                    <Dot color={s.color} className="h-2.5 w-2.5" />
                    <span className="min-w-0 flex-1 truncate text-sm font-medium max-lg:text-base">{s.name}</span>
                    {s.isDefault ? <span className="shrink-0 text-xs text-ink3 max-lg:hidden">recebe contatos novos</span> : null}
                    {readOnly ? null : (
                      <RowMenu
                        label={`Mais opções de ${s.name}`}
                        items={[
                          { label: 'Editar', icon: Pencil, onSelect: () => setEditing(s.id) },
                          { label: 'Subir', icon: ArrowUp, disabled: i === 0 || ordering, onSelect: () => saveOrder(i, i - 1) },
                          { label: 'Descer', icon: ArrowDown, disabled: i === list.length - 1 || ordering, onSelect: () => saveOrder(i, i + 1) },
                          { divider: true },
                          { label: 'Excluir', icon: Trash2, danger: true, onSelect: () => askRemove(s) },
                        ]}
                      />
                    )}
                  </div>
                )}
              </li>
            ))}
            {list.length ? null : <li className="px-4 py-5 text-sm text-ink2">Nenhuma etapa neste quadro.</li>}
          </ul>
          {readOnly ? null : (
            <NameColorForm
              key={board?.id || 'unico'}
              placeholder="Nova etapa"
              colorLabel="Cor da etapa"
              submitLabel="Adicionar"
              nextColor={(c) => STAGE_COLORS[(STAGE_COLORS.indexOf(c) + 1) % STAGE_COLORS.length]}
              onSubmit={create}
            />
          )}
        </div>
      </Modal>
      <ConfirmModal
        isOpen={Boolean(r)}
        onClose={() => (r?.busy ? undefined : setRemoving(null))}
        onConfirm={r?.moving ? moveAll : remove}
        title={r?.moving ? 'Mover conversas antes' : `Excluir a etapa ${r?.stage.name || ''}?`}
        variant={r?.moving ? 'primary' : 'danger'}
        confirmLabel={r?.moving ? 'Mover conversas' : 'Excluir etapa'}
        loadingLabel={r?.moving ? (r.count ? `Movendo ${r.done} de ${r.count}…` : 'Movendo…') : 'Excluindo…'}
        loading={Boolean(r?.busy)}
        extraAction={
          r && !r.moving && list.length > 1 && !(known && n === 0) ? (
            <Button variant="secondary" disabled={r.busy} onClick={() => setRemoving((x) => ({ ...x, moving: true, target: '' }))}>
              Mover conversas antes
            </Button>
          ) : null
        }
        message={
          !r ? null : r.moving ? (
            'Mover pode acionar os fluxos ligados à etapa de destino.'
          ) : known && n === 0 ? (
            <>
              <b className="font-semibold text-ink">{r.stage.name}</b> não tem conversas.
            </>
          ) : known ? (
            <>
              <b className="font-semibold text-ink">{r.stage.name}</b> tem {plural(n, 'conversa', 'conversas')}. {n === 1 ? 'Ela fica sem etapa e aparece' : 'Elas ficam sem etapa e aparecem'} só em “Sem etapa”, no quadro que recebe contatos novos.
            </>
          ) : (
            'As conversas desta etapa ficam sem etapa e aparecem só em “Sem etapa”, no quadro que recebe contatos novos.'
          )
        }
      >
        {r && !r.moving && board?.daEmpresa ? <p className="mt-2 text-sm text-ink2">A etapa some também para a equipe.</p> : null}
        {r?.moving ? (
          <div className="mt-4">
            <Select label="Mover para" value={r.target} disabled={r.busy} onChange={(e) => setRemoving((x) => ({ ...x, target: e.target.value }))}>
              <option value="">Escolha a etapa</option>
              {list
                .filter((s) => s.id !== r.stage.id)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
            </Select>
          </div>
        ) : null}
      </ConfirmModal>
    </>
  )
}
