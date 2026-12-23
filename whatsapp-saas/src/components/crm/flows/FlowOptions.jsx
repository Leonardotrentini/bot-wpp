import { Plus, X } from 'lucide-react'
import { Button, IconButton } from '../../common/Button.jsx'
import { Input } from '../../common/Input.jsx'
import { Toggle } from '../../common/Toggle.jsx'
import { FlowExtraTriggerRow } from '../FlowExtraTriggerRow.jsx'
import { NumberField, TagChecks } from './fields.jsx'
import { extrasOf, inlineTag, serverOnly, serverOnlyText } from './flowText.js'
import { emptyExtraTrigger } from '../../../lib/flowTriggers.js'
import { normalizeFlowCooldown } from '../../../lib/flowMedia.js'

const Block = ({ children }) => <div className="border-t border-line py-4 first:border-t-0 first:pt-0">{children}</div>
const Hint = ({ children, inset }) => <p className={`mt-1 text-xs text-ink3 ${inset ? 'pl-[50px]' : ''}`}>{children}</p>

/** Mais opções: outras condições, repetição, horário de silêncio e resposta da equipe. */
export function FlowOptions({ form, set, tags, stages, errors = {} }) {
  const extras = extrasOf(form)
  const tag = inlineTag(form)
  const setExtras = (extraTriggers) => set({ extraTriggers })
  const t = form.trigger
  const quiet = form.quietHours
  const fixed = serverOnly(form)
  return (
    <div>
      <Block>
        <h3 className="text-sm font-semibold">Só se também</h3>
        {t.type === 'contact_reply' ? (
          <div className="mt-2.5">
            <p className="mb-2 text-sm text-ink2">O contato tem uma destas tags. Sem marcar, vale para todos.</p>
            <TagChecks label="O contato tem uma destas tags" tags={tags} value={t.tagIds} onChange={(tagIds) => set({ trigger: { ...t, tagIds } })} />
          </div>
        ) : null}
        <div className="mt-1">
          {extras.map((x, i) =>
            x === tag ? null : (
              <FlowExtraTriggerRow
                key={i}
                extra={x}
                index={i}
                primaryType={t.type}
                omit={tag ? undefined : 'has_tag'}
                tags={tags}
                stages={stages}
                error={errors[i]}
                onChange={(at, patch) => setExtras(extras.map((e, k) => (k !== at ? e : patch.type && patch.type !== e.type ? patch : { ...e, ...patch })))}
                onRemove={(at) => setExtras(extras.filter((_, k) => k !== at))}
              />
            ),
          )}
          {fixed.map((c, i) => (
            <div key={`${c.type}${i}`} className="flex items-center gap-2 border-t border-line py-2.5 first:border-t-0">
              <span className="min-w-0 flex-1 text-sm">
                {serverOnlyText(c).replace(/^./, (l) => l.toUpperCase())}
                <span className="mt-0.5 block text-xs text-ink3">Regra criada fora desta tela. Você pode tirar, mas não criar de novo por aqui.</span>
              </span>
              <IconButton icon={X} size={18} label="Tirar condição" onClick={() => set({ conditions: form.conditions.filter((x) => x !== c) })} />
            </div>
          ))}
        </div>
        {extras.length < 10 ? (
          <Button variant="ghost" size="sm" className="-ml-3" onClick={() => setExtras([...extras, emptyExtraTrigger('not_has_tag')])}>
            <Plus size={18} strokeWidth={1.6} aria-hidden /> Adicionar condição
          </Button>
        ) : null}
      </Block>
      {t.type === 'no_reply' ? (
        <Block>
          <Toggle checked={t.onlyAfterFlowCreated !== false} onChange={(on) => set({ trigger: { ...t, onlyAfterFlowCreated: on } })} label="Só conversas que começarem depois de ligar" />
          <Hint inset>Desligado, também vale para conversas antigas.</Hint>
        </Block>
      ) : null}
      <Block>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="max-[480px]:w-full">Não repetir para a mesma pessoa por</span>
          <NumberField label="Horas sem repetir" min={0} max={720} value={normalizeFlowCooldown(form.cooldownPerContactHours)} onChange={(cooldownPerContactHours) => set({ cooldownPerContactHours })} />
          horas
        </div>
        <Hint>Com 0, pode repetir sempre.</Hint>
      </Block>
      <Block>
        <Toggle checked={quiet?.enabled === true} onChange={(on) => set({ quietHours: on ? { enabled: true, start: '22:00', end: '08:00' } : null })} label="Horário de silêncio" />
        {quiet?.enabled ? (
          <div className="mt-3 flex items-center gap-2 pl-[50px] text-sm text-ink2">
            Das
            <div className="w-28"><Input type="time" aria-label="Começo do silêncio" value={quiet.start} onChange={(e) => e.target.value && set({ quietHours: { ...quiet, start: e.target.value } })} /></div>
            às
            <div className="w-28"><Input type="time" aria-label="Fim do silêncio" value={quiet.end} onChange={(e) => e.target.value && set({ quietHours: { ...quiet, end: e.target.value } })} /></div>
          </div>
        ) : null}
        <Hint inset>O que cairia nesse horário sai no fim dele. Horário de São Paulo.</Hint>
      </Block>
      <Block>
        <Toggle checked={form.cancelIfHumanReplies !== false} onChange={(cancelIfHumanReplies) => set({ cancelIfHumanReplies })} label="Parar se alguém da equipe responder antes" />
        <Hint inset>Cancela o que ainda está esperando para sair. Também para se o contato sair da etapa ou perder a tag do fluxo.</Hint>
      </Block>
    </div>
  )
}
