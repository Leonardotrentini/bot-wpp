import { Input } from '../common/Input.jsx'
import { gapLabel } from './roteiroText.js'

/** O que olhar antes de usar: a crítica do juiz e o que ele não achou nos dados da loja. */
export function Pendencias({ item }) {
  const fraco = item.aprovado === false
  const conferir = item.conferir || []
  if (!fraco && !conferir.length) return null
  return (
    <div role="status" className="mt-4 grid gap-3 rounded-xl border border-warn/35 bg-warn-bg px-4 py-3 text-sm">
      {fraco ? <Pontos title="Vale melhorar antes de usar" list={item.pendencias || []} /> : null}
      {conferir.length ? <Pontos title="Confira se é verdade na sua loja" list={conferir} /> : null}
    </div>
  )
}

function Pontos({ title, list }) {
  return (
    <div>
      <p className="font-semibold">{title}</p>
      <ul className="mt-1 list-disc pl-5 text-ink2">{list.map((p) => <li key={p}>{p}</li>)}</ul>
    </div>
  )
}

/** Campos para completar o que a loja não informou. */
export function Gaps({ list, values, onChange }) {
  if (!list?.length) return null
  return (
    <section className="mt-6">
      <h3 className="text-sm font-semibold">Complete com os dados da sua loja</h3>
      <div className="mt-2.5 grid gap-3 lg:grid-cols-2">
        {list.map((g) => (
          <Input key={g} label={gapLabel(g)} value={values[g] || ''} maxLength={120} onChange={(e) => onChange((old) => ({ ...old, [g]: e.target.value }))} />
        ))}
      </div>
    </section>
  )
}
