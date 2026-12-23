import { useState } from 'react'
import { Check, Star } from 'lucide-react'
import { Button } from '../common/Button.jsx'
import { Input } from '../common/Input.jsx'
import { serverMessage } from '../crm/funnel/funnelHelpers.js'
import { useToast } from '../../contexts/ToastContext.jsx'
import { roteirosApi } from '../../services/roteirosApi.js'

const NOMES = ['', 'Não serve', 'Fraco', 'Dá para usar', 'Bom', 'Perfeito']

/** Nota de quem usa. Ela entra no próximo pedido como exemplo do que repetir ou evitar. */
export function Estrelas({ id, item, value, motivos, onSaved }) {
  const toast = useToast()
  const [mine, setMine] = useState(value || { estrelas: 0, motivos: [], comentario: '' })
  const [over, setOver] = useState(0)
  const [saving, setSaving] = useState(false)
  const [sent, setSent] = useState(Boolean(value?.comentario))
  const save = async (next, done) => {
    const old = mine
    setMine(next)
    setSaving(true)
    try {
      await roteirosApi.avaliar(id, { tipo: item.tipo, ...next })
      onSaved(item.tipo, next)
      done?.()
    } catch (err) {
      setMine(old)
      toast.error(serverMessage(err, 'Não deu para guardar a nota. Tente de novo.'))
    } finally {
      setSaving(false)
    }
  }
  const n = over || mine.estrelas
  const good = mine.estrelas >= 4
  const list = (good ? motivos?.bom : motivos?.ruim) || []
  const rate = (estrelas) => save({ ...mine, estrelas, motivos: (estrelas >= 4) === good ? mine.motivos : [] })
  return (
    <section aria-label="Sua nota" className="mt-8 rounded-xl border border-line bg-s1 px-4 py-4">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <div className="min-w-0 flex-1 basis-[220px]">
          <h3 className="text-base font-semibold">Quanto vale este {item.mensagens ? 'texto' : 'roteiro'}?</h3>
          <p className="mt-0.5 text-sm text-ink2" role="status">{mine.estrelas ? 'Anotado. Os próximos levam a sua nota em conta.' : 'Sua nota ensina os próximos.'}</p>
        </div>
        <div className="flex items-center gap-2">
          <div role="radiogroup" aria-label="Estrelas" className="-mx-1.5 flex" onMouseLeave={() => setOver(0)}>
            {[1, 2, 3, 4, 5].map((x) => (
              <label key={x} onMouseEnter={() => setOver(x)} className="grid size-11 cursor-pointer place-items-center rounded-lg has-focus-visible:outline-2 has-focus-visible:outline-go">
                <input type="radio" name={`nota-${id}-${item.tipo}`} className="sr-only" checked={mine.estrelas === x} disabled={saving} onChange={() => rate(x)} aria-label={`${x} ${x === 1 ? 'estrela' : 'estrelas'}, ${NOMES[x]}`} />
                <Star size={26} strokeWidth={1.5} aria-hidden className={x <= n ? 'fill-gold text-gold' : 'text-ink3'} />
              </label>
            ))}
          </div>
          <span className="w-[88px] text-sm text-ink2 max-sm:hidden">{NOMES[n]}</span>
        </div>
      </div>
      {mine.estrelas ? (
        <div className="mt-4 border-t border-line pt-4">
          <p className="text-sm font-semibold">{good ? 'O que ficou bom' : 'O que faltou'}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {list.map((m) => {
              const on = mine.motivos.includes(m)
              return (
                <button key={m} type="button" aria-pressed={on} disabled={saving} onClick={() => save({ ...mine, motivos: on ? mine.motivos.filter((x) => x !== m) : [...mine.motivos, m] })} className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-sm max-lg:h-11 ${on ? 'border-go bg-sel font-semibold' : 'border-line text-ink2 hover:text-ink'}`}>
                  {on ? <Check size={15} strokeWidth={2.2} className="text-go" aria-hidden /> : null}{m}
                </button>
              )
            })}
          </div>
          <form className="mt-3 flex items-end gap-2 max-sm:flex-col max-sm:items-stretch" onSubmit={(e) => { e.preventDefault(); save({ ...mine, comentario: mine.comentario.trim() }, () => setSent(true)) }}>
            <div className="min-w-0 flex-1">
              <Input label="Quer explicar?" value={mine.comentario} maxLength={300} placeholder={good ? 'Ex.: o começo parece eu falando' : 'Ex.: eu nunca falaria assim'} onChange={(e) => { setSent(false); setMine({ ...mine, comentario: e.target.value }) }} />
            </div>
            <Button type="submit" variant="secondary" loading={saving} disabled={sent || !mine.comentario.trim()}>{sent ? 'Guardado' : 'Guardar'}</Button>
          </form>
        </div>
      ) : null}
    </section>
  )
}
