import { useState } from 'react'
import { Copy } from 'lucide-react'
import { Button } from '../common/Button.jsx'
import { Gaps, Pendencias } from './RoteiroParts.jsx'
import { fillGaps, roteiroAsText, timeline } from './roteiroText.js'
import { nota, useCopy } from './useCopy.js'

/** Um roteiro pronto para gravar: cena a cena, com o que filmar e o que falar. */
export function RoteiroView({ roteiro: r, action }) {
  const copyText = useCopy()
  const [gaps, setGaps] = useState({})
  const f = (s) => fillGaps(s, gaps)
  const missing = (r.lacunas || []).some((g) => !gaps[g]?.trim())
  const copy = () => copyText(roteiroAsText(r, gaps), 'Roteiro copiado.', missing)
  return (
    <article>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1 basis-[260px]">
          <h2 className="v-title text-xl leading-7">{f(r.titulo)}</h2>
          <p className="v-num mt-1 text-sm text-ink2">
            {r.duracao} segundos · {r.cenas.length} cenas{r.situacao ? ` · nota ${nota(r.nota)} de 10` : ''}
          </p>
        </div>
        <div className="flex gap-2">
          {action}
          <Button onClick={copy}><Copy size={16} strokeWidth={1.8} aria-hidden /> Copiar roteiro</Button>
        </div>
      </div>
      <Pendencias item={r} />
      <Gaps list={r.lacunas} values={gaps} onChange={setGaps} />
      <ol className="mt-6 overflow-hidden rounded-xl border border-line bg-s1">
        {timeline(r.cenas).map((c, i, all) => (
          <li key={i} className="flex gap-4 border-t border-line px-4 py-3.5 first:border-t-0 max-lg:flex-col max-lg:gap-1.5">
            <div className="w-[92px] shrink-0 text-xs leading-5 max-lg:flex max-lg:w-auto max-lg:gap-2">
              <span className="v-num block text-ink3">{c.from} a {c.to} s</span>
              {i === 0 || all[i - 1].bloco !== c.bloco ? <span className="block font-semibold text-go">{c.bloco}</span> : null}
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-[15px] font-medium leading-[23px]">{f(c.fala)}</p>
              <p className="mt-1.5 text-sm text-ink2"><span className="text-ink3">Filme:</span> {f(c.imagem)}</p>
              {c.textoNaTela ? <p className="mt-0.5 text-sm text-ink2"><span className="text-ink3">Na tela:</span> {f(c.textoNaTela)}</p> : null}
            </div>
          </li>
        ))}
      </ol>
      {r.dica ? <p className="mt-5 text-sm"><span className="font-semibold">Para gravar:</span> {f(r.dica)}</p> : null}
      {r.legenda ? <p className="mt-2 text-sm"><span className="font-semibold">Legenda:</span> {f(r.legenda)}</p> : null}
    </article>
  )
}
