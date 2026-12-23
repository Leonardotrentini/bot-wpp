import { Button } from '../common/Button.jsx'

/** Aparece quando há mudança não salva. Some só depois que o servidor confirma. */
export function SaveBar({ dirty, saving, error, onSave, onDiscard }) {
  if (!dirty) return null
  return (
    <div data-selection-bar className="pointer-events-none sticky z-30 mt-6 flex justify-center" style={{ bottom: 'calc(var(--bar-h, 0px) + 16px)' }}>
      <div role="region" aria-label="Mudanças não salvas" className="v-in pointer-events-auto w-full max-w-[640px] rounded-xl border border-line bg-s3 py-2 pl-[18px] pr-2 shadow-xl max-lg:pl-3.5">
        <div className="flex items-center gap-2">
          <p className="min-w-0 flex-1 truncate text-sm font-semibold max-lg:text-[13px]">{saving ? 'Salvando' : 'Não salvo'}</p>
          <Button variant="ghost" onClick={onDiscard} disabled={saving}>Descartar</Button>
          <Button onClick={onSave} loading={saving}>Salvar</Button>
        </div>
        {error ? <p role="alert" className="pb-1 pr-2 pt-1.5 text-sm text-err">{error}</p> : null}
      </div>
    </div>
  )
}
