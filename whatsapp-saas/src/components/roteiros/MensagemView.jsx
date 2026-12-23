import { useState } from 'react'
import { Copy } from 'lucide-react'
import { Button } from '../common/Button.jsx'
import { Gaps, Pendencias } from './RoteiroParts.jsx'
import { nota, useCopy } from './useCopy.js'
import { fillGaps } from './roteiroText.js'

/** Uma mensagem pronta para enviar, balão a balão. */
export function MensagemView({ mensagem: m, action }) {
  const copy = useCopy()
  const [gaps, setGaps] = useState({})
  const f = (s) => fillGaps(s, gaps)
  const missing = (m.lacunas || []).some((g) => !gaps[g]?.trim())
  const many = m.mensagens.length > 1
  return (
    <article>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1 basis-[260px]">
          <h2 className="v-title text-xl leading-7">{f(m.titulo)}</h2>
          <p className="v-num mt-1 text-sm text-ink2">
            {many ? `${m.mensagens.length} mensagens em sequência` : '1 mensagem'}{m.situacao ? ` · nota ${nota(m.nota)} de 10` : ''}
          </p>
        </div>
        <div className="flex gap-2">
          {action}
          <Button onClick={() => copy(m.mensagens.map(f).join('\n\n'), 'Mensagem copiada.', missing)}><Copy size={16} strokeWidth={1.8} aria-hidden /> {many ? 'Copiar tudo' : 'Copiar'}</Button>
        </div>
      </div>
      <Pendencias item={m} />
      <Gaps list={m.lacunas} values={gaps} onChange={setGaps} />
      <ol className="mt-6 grid gap-2.5">
        {m.mensagens.map((t, i) => (
          <li key={i} className="flex items-start gap-3 rounded-xl border border-line bg-s1 py-3 pl-4 pr-2">
            <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-[15px] leading-[23px]">{f(t)}</p>
            {many ? (
              <button type="button" aria-label={`Copiar mensagem ${i + 1}`} onClick={() => copy(f(t), 'Mensagem copiada.', /\[[^\]]+\]/.test(f(t)))} className="grid size-9 shrink-0 place-items-center rounded-lg text-ink2 hover:bg-s2 hover:text-ink max-lg:size-11">
                <Copy size={16} strokeWidth={1.8} aria-hidden />
              </button>
            ) : null}
          </li>
        ))}
      </ol>
      {m.dica ? <p className="mt-5 text-sm"><span className="font-semibold">Para enviar:</span> {f(m.dica)}</p> : null}
    </article>
  )
}
