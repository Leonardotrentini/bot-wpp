import { useState } from 'react'
import { Plus, RotateCcw, X } from 'lucide-react'
import { Button, IconButton } from '../common/Button.jsx'
import { DarkDropdown } from '../common/DarkDropdown.jsx'
import { Input } from '../common/Input.jsx'
import { ConfirmModal, Modal } from '../common/Modal.jsx'
import { Notice } from '../common/States.jsx'
import { Textarea } from '../common/Textarea.jsx'
import { Toggle } from '../common/Toggle.jsx'
import { clock, plural, shortDate, whenText } from '../automations/sendForm.js'
import { Fold, Setting, useFolds } from './Fold.jsx'
import { actionDetail, actionText, wouldGoInactive } from './groupConfig.js'

const TYPES = { text: 'Texto', image: 'Imagem', audio: 'Áudio', video: 'Vídeo', document: 'Documento' }
const ACTIONS = [
  { value: 'avisar', label: 'Avisar', effect: 'recebe um aviso' },
  { value: 'deletar', label: 'Apagar a mensagem', effect: 'tem a mensagem apagada' },
  { value: 'silenciar', label: 'Silenciar a pessoa', effect: 'fica sem poder falar no grupo' },
  { value: 'remover', label: 'Remover a pessoa', effect: 'é removido do grupo' },
]
const ROUTINES = [
  { value: 'privacidade', label: 'Abrir e fechar o grupo' },
  { value: 'mensagem-fixada', label: 'Mensagem fixada' },
  { value: 'limpeza', label: 'Limpeza de mensagens' },
  { value: 'alerta', label: 'Alerta' },
]
const lines = (t) => String(t || '').split('\n').filter((x) => x.trim()).length

/** Lista curta: escreve, adiciona, tira no x. */
function ItemList({ label, hint, items, onChange, placeholder, clean = (t) => t.trim(), check, inputMode }) {
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const add = (e) => {
    e.preventDefault()
    const item = clean(text)
    const bad = !item ? 'Escreva antes de adicionar.' : items.includes(item) ? 'Já está na lista.' : check?.(item)
    if (bad) return setError(bad)
    onChange([...items, item])
    setText('')
  }
  return (
    <div>
      <form onSubmit={add} className="flex items-start gap-2" noValidate>
        <div className="min-w-0 flex-1"><Input label={label} placeholder={placeholder} inputMode={inputMode} value={text} error={error} onChange={(e) => { setText(e.target.value); setError('') }} /></div>
        <Button type="submit" variant="secondary" className="mt-[26px]">Adicionar</Button>
      </form>
      {hint ? <p className="mt-1.5 text-xs text-ink3">{hint}</p> : null}
      {items.length ? (
        <ul className="mt-2">
          {items.map((it) => (
            <li key={it} className="flex min-h-10 items-center border-b border-line text-sm last:border-0">
              <span className="v-num min-w-0 flex-1 truncate">{it}</span>
              <IconButton icon={X} size={18} label={`Tirar ${it}`} onClick={() => onChange(items.filter((x) => x !== it))} />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

function RoutineModal({ busy, onAdd, onClose }) {
  const [type, setType] = useState('privacidade')
  const [description, setDescription] = useState('')
  const [error, setError] = useState('')
  const submit = () => (description.trim() ? onAdd({ type, description: description.trim() }) : setError('Escreva o que a rotina faz e quando.'))
  return (
    <Modal isOpen onClose={onClose} title="Nova rotina" size="sm" footer={<><Button variant="ghost" onClick={onClose}>Cancelar</Button><Button onClick={submit} loading={busy}>Criar rotina</Button></>}>
      <div className="space-y-4">
        <div>
          <p className="mb-1.5 text-sm font-semibold">Tipo</p>
          <DarkDropdown ariaLabel="Tipo de rotina" value={type} onChange={(e) => setType(e.target.value)} options={ROUTINES} />
        </div>
        <Textarea label="O que faz e quando" rows={3} value={description} error={error} onChange={(e) => { setDescription(e.target.value); setError('') }} placeholder="Ex.: fechar às 22:00 e abrir às 8:00" />
      </div>
    </Modal>
  )
}

export function GroupRules({ rules, setRules, errors, dirty, members, routines, snapshots, auditLog, busy, onAddRoutine, onToggleRoutine, onDeleteRoutine, onSnapshot, onRollback }) {
  const fold = useFolds('inativos')
  const [win, setWin] = useState(null)
  const [now] = useState(() => Date.now())
  const g = rules.governance
  const inactive = rules.statusRules
  const set = (patch) => setRules((r) => ({ ...r, governance: { ...r.governance, ...patch } }))
  const setInactive = (patch) => setRules((r) => ({ ...r, statusRules: { ...r.statusRules, ...patch } }))
  const setWord = (id, patch) => set({ keywordRules: g.keywordRules.map((k) => (k.id === id ? { ...k, ...patch } : k)) })
  const count = members.filter((m) => wouldGoInactive(m, inactive, now)).length
  const blocked = Object.entries(TYPES).filter(([k]) => g.mediaPolicies[k] === false).map(([, v]) => v.toLowerCase())
  const windowText = g.postingWindowEnabled ? `Das ${clock(g.postingStart)} às ${clock(g.postingEnd)}` : 'Qualquer horário'
  const guards = [g.antiFloodPerMinute && `${g.antiFloodPerMinute} por minuto`, g.removeForeignNumbers && 'só números do Brasil', g.blockedDdis.length && plural(g.blockedDdis.length, 'país bloqueado', 'países bloqueados')].filter(Boolean)
  const closeWhenDone = async (job) => {
    if (await job) setWin(null)
  }
  return (
    <div className="pt-1">
      <Fold title="Participantes inativos" summary={inactive.enabled ? `Depois de ${inactive.inactiveAfterHours} horas sem falar` : 'Desligado'} error={errors.hours} {...fold('inativos')}>
        <Setting title="Marcar como inativo quem para de falar" control={<Toggle checked={inactive.enabled} onChange={(enabled) => setInactive({ enabled })} ariaLabel="Marcar como inativo quem para de falar" />}>
          Muda só a situação no Vesto. Ninguém sai do grupo. Administradores ficam de fora.
        </Setting>
        {inactive.enabled ? (
          <>
            <div className="max-w-56"><Input label="Horas sem falar" type="number" min={1} max={8760} inputMode="numeric" value={inactive.inactiveAfterHours} error={errors.hours} onChange={(e) => setInactive({ inactiveAfterHours: e.target.value })} /></div>
            <p className="text-sm text-ink2" aria-live="polite">{count ? `Ao salvar, ${plural(count, 'participante passa', 'participantes passam')} a inativo${count > 1 ? 's' : ''}.` : 'Ao salvar, ninguém muda de situação agora.'}</p>
          </>
        ) : null}
      </Fold>

      <Notice tone="info" className="my-4" title="As regras abaixo ficam só guardadas">O Vesto ainda não aplica estas regras sozinho no WhatsApp.</Notice>

      <Fold title="Horário e tipos de mensagem" summary={`${windowText}${blocked.length ? `, sem ${blocked.join(', ')}` : ''}`} error={errors.window} {...fold('horario')}>
        <Setting title="Só permitir mensagens em um horário" control={<Toggle checked={g.postingWindowEnabled} onChange={(postingWindowEnabled) => set({ postingWindowEnabled })} ariaLabel="Só permitir mensagens em um horário" />}>
          Fora do horário, só administradores falam.
        </Setting>
        {g.postingWindowEnabled ? (
          <div className="grid max-w-sm grid-cols-2 gap-3">
            <Input label="Das" type="time" value={g.postingStart} error={errors.window} onChange={(e) => set({ postingStart: e.target.value })} />
            <Input label="Até" type="time" value={g.postingEnd} onChange={(e) => set({ postingEnd: e.target.value })} />
          </div>
        ) : null}
        <fieldset>
          <legend className="mb-1.5 text-sm font-semibold">Tipos permitidos</legend>
          <div className="flex flex-wrap gap-x-6">
            {Object.entries(TYPES).map(([k, name]) => (
              <label key={k} className="flex min-h-9 cursor-pointer items-center gap-2.5 text-sm max-lg:min-h-11">
                <input type="checkbox" className="vg-checkbox" checked={g.mediaPolicies[k] !== false} onChange={(e) => set({ mediaPolicies: { ...g.mediaPolicies, [k]: e.target.checked } })} />{name}
              </label>
            ))}
          </div>
        </fieldset>
      </Fold>

      <Fold title="Proteção" summary={guards.join(', ').replace(/^s/, 'S') || 'Nenhuma'} error={errors.flood} {...fold('protecao')}>
        <div className="max-w-72"><Input label="Limite de mensagens por minuto" type="number" min={1} inputMode="numeric" placeholder="Sem limite" value={g.antiFloodPerMinute ?? ''} error={errors.flood} onChange={(e) => set({ antiFloodPerMinute: e.target.value === '' ? null : Number(e.target.value) })} /></div>
        <Setting title="Remover números de fora do Brasil" control={<Toggle checked={g.removeForeignNumbers} onChange={(removeForeignNumbers) => set({ removeForeignNumbers })} ariaLabel="Remover números de fora do Brasil" />}>
          Pessoas com número de fora do Brasil serão removidas deste grupo.
        </Setting>
        <ItemList label="Países bloqueados" placeholder="Ex.: +1" inputMode="tel" hint="O código do país, com o sinal de mais." items={g.blockedDdis} onChange={(blockedDdis) => set({ blockedDdis })} clean={(t) => (t.replace(/\D/g, '') ? `+${t.replace(/\D/g, '')}` : '')} check={(t) => (t.length > 5 ? 'Use só o código do país.' : '')} />
        <Textarea label="Sempre permitidos" rows={3} placeholder="Um número por linha" value={g.whitelist} onChange={(e) => set({ whitelist: e.target.value })} />
        <Textarea label="Sempre bloqueados" rows={3} placeholder="Um número por linha" value={g.blacklist} onChange={(e) => set({ blacklist: e.target.value })} />
        {lines(g.whitelist) + lines(g.blacklist) ? <p className="text-xs text-ink3">{plural(lines(g.whitelist), 'permitido', 'permitidos')}, {plural(lines(g.blacklist), 'bloqueado', 'bloqueados')}</p> : null}
      </Fold>

      <Fold title="Palavras" summary={g.keywordRules.map((k) => k.keyword).filter(Boolean).join(', ') || 'Nenhuma'} error={errors.words} {...fold('palavras')}>
        {g.keywordRules.map((k) => (
          <div key={k.id} className="border-b border-line pb-4">
            <div className="flex items-start gap-2 max-sm:flex-wrap">
              <div className="min-w-0 flex-1 max-sm:basis-full"><Input aria-label="Palavra" placeholder="Palavra" value={k.keyword} error={errors.words?.[k.id]} onChange={(e) => setWord(k.id, { keyword: e.target.value })} /></div>
              <DarkDropdown className="w-52 max-sm:min-w-0 max-sm:flex-1" ariaLabel="O que fazer" value={k.action} onChange={(e) => setWord(k.id, { action: e.target.value })} options={ACTIONS} />
              <IconButton icon={X} label={`Tirar ${k.keyword || 'palavra'}`} onClick={() => set({ keywordRules: g.keywordRules.filter((x) => x.id !== k.id) })} />
            </div>
            {k.keyword.trim() ? <p className="mt-1.5 text-sm text-ink2">Quem escrever “{k.keyword.trim()}” {ACTIONS.find((a) => a.value === k.action)?.effect}.</p> : null}
          </div>
        ))}
        <Button variant="secondary" onClick={() => set({ keywordRules: [...g.keywordRules, { id: crypto.randomUUID(), keyword: '', action: 'avisar' }] })}><Plus size={18} strokeWidth={1.6} aria-hidden />Adicionar palavra</Button>
      </Fold>

      <Fold title="Rotinas" summary={routines.length ? `${routines.filter((r) => r.enabled).length} de ${routines.length} ligadas` : 'Nenhuma'} {...fold('rotinas')}>
        {routines.length ? (
          <ul>
            {routines.map((r) => {
              const name = ROUTINES.find((x) => x.value === r.type)?.label || r.type
              return (
                <li key={r.id} className="flex min-h-14 items-center gap-3 border-b border-line py-2">
                  <span className="min-w-0 flex-1 text-sm"><b className="block font-semibold">{name}</b><span className="block text-ink2">{r.description}</span></span>
                  <Toggle checked={r.enabled} disabled={busy} onChange={() => onToggleRoutine(r)} ariaLabel={`Rotina ${name}`} />
                  <IconButton icon={X} size={18} label={`Excluir rotina ${name}`} disabled={busy} onClick={() => setWin({ type: 'delete-routine', item: r, name })} />
                </li>
              )
            })}
          </ul>
        ) : null}
        <Button variant="secondary" onClick={() => setWin({ type: 'routine' })}><Plus size={18} strokeWidth={1.6} aria-hidden />Nova rotina</Button>
      </Fold>

      <Fold title="Avançado" summary={`Administradores${g.admins.length ? `: ${g.admins.length}` : ''}`} {...fold('avancado')}>
        <Setting title="Administradores podem tudo neste grupo" control={<Toggle checked={g.adminsFullAccess} onChange={(adminsFullAccess) => set({ adminsFullAccess })} ariaLabel="Administradores podem tudo neste grupo" />}>
          Enviar, moderar, exportar e mudar configurações.
        </Setting>
        <ItemList label="Administradores" placeholder="E-mail ou telefone" items={g.admins} onChange={(admins) => set({ admins })} />
      </Fold>

      <Fold title="Cópias de segurança" summary={snapshots[0] ? `Última em ${shortDate(snapshots[0].at)}` : 'Nenhuma'} {...fold('copias')}>
        <p className="text-sm text-ink2">Guarda as regras, as rotinas e a mensagem de entrada e saída como estão agora.</p>
        {snapshots.length ? (
          <ul>
            {snapshots.map((s) => (
              <li key={s.id} className="flex min-h-12 items-center gap-3 border-b border-line text-sm">
                <span className="v-num min-w-0 flex-1">{whenText(s.at)}</span>
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => setWin({ type: 'rollback', item: s })}><RotateCcw size={16} strokeWidth={1.6} aria-hidden />Voltar a esta</Button>
              </li>
            ))}
          </ul>
        ) : null}
        <Button variant="secondary" onClick={onSnapshot} disabled={busy || dirty}>Criar cópia</Button>
        {dirty ? <p className="text-xs text-ink3">Salve as mudanças antes de criar a cópia.</p> : null}
      </Fold>

      <Fold title="Histórico" summary={auditLog.length ? `Últimas ${auditLog.length} mudanças` : 'Nada ainda'} {...fold('historico')}>
        {auditLog.length ? (
          <ul>
            {auditLog.map((e) => (
              <li key={e.id} className="flex gap-4 border-b border-line py-2.5 text-sm">
                <span className="min-w-0 flex-1">{actionText(e.action)}{actionDetail(e) ? <span className="text-ink2">: {actionDetail(e)}</span> : null}</span>
                <span className="v-num shrink-0 text-xs leading-5 text-ink3">{whenText(e.at)}</span>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-ink2">As mudanças deste grupo aparecem aqui.</p>}
      </Fold>

      {win?.type === 'routine' ? <RoutineModal busy={busy} onClose={() => setWin(null)} onAdd={(r) => closeWhenDone(onAddRoutine(r))} /> : null}
      <ConfirmModal
        isOpen={win?.type === 'delete-routine'}
        onClose={() => setWin(null)}
        onConfirm={() => closeWhenDone(onDeleteRoutine(win.item))}
        loading={busy}
        title="Excluir rotina?"
        message={`“${win?.name || ''}” sai deste grupo.`}
        confirmLabel="Excluir"
      />
      <ConfirmModal
        isOpen={win?.type === 'rollback'}
        onClose={() => setWin(null)}
        onConfirm={() => closeWhenDone(onRollback(win.item))}
        loading={busy}
        title="Voltar a esta cópia?"
        message={`As regras voltam a ser as de ${shortDate(win?.item?.at)}. As de agora são substituídas, e também as rotinas e a mensagem de entrada e saída.`}
        confirmLabel="Voltar"
        variant="primary"
      />
    </div>
  )
}
