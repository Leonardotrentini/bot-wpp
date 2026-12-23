import { useEffect, useRef, useState } from 'react'
import { Upload, X } from 'lucide-react'
import { Button, IconButton } from '../common/Button.jsx'
import { serverMessage } from '../crm/funnel/funnelHelpers.js'
import { roteirosApi } from '../../services/roteirosApi.js'
import { MAX_ANALISE_S, erroDoVideo, lerVideo } from './lerVideo.js'

/** Vídeo que a pessoa gostou: vira um raio X, e o roteiro sai como variação dele. */
export function Referencia({ value, onChange, onBusy, disabled }) {
  const fileRef = useRef(null)
  const live = useRef(0)
  const [step, setStep] = useState('')
  const [error, setError] = useState('')
  const [info, setInfo] = useState(null)
  useEffect(() => () => { live.current = -1 }, [])

  const stop = (next = '') => {
    setStep(next)
    onBusy(Boolean(next))
  }
  const pick = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const turn = ++live.current
    const mine = () => live.current === turn
    setError('')
    setInfo(null)
    onChange(null)
    stop('Lendo o vídeo')
    try {
      const { envio, ...rest } = await lerVideo(file, (p) => mine() && setStep(`Lendo o vídeo, ${Math.round(p * 100)}%`))
      if (!mine()) return
      setInfo({ ...rest, name: file.name })
      setStep('Fazendo o raio X')
      const { data } = await roteirosApi.raioX(envio)
      if (!mine()) return
      onChange(data.raioX)
      stop()
    } catch (err) {
      if (!mine()) return
      setInfo(null)
      setError(erroDoVideo(err) || serverMessage(err, 'Não deu para analisar este vídeo. Tente de novo.'))
      stop()
    }
  }
  const clear = () => {
    live.current++
    setInfo(null)
    setError('')
    onChange(null)
    stop()
  }

  return (
    <section>
      <h2 className="text-sm font-semibold">Vídeo de referência <span className="ml-1 font-normal text-ink3">opcional</span></h2>
      <p className="mt-0.5 text-sm text-ink2">Um vídeo que funcionou. A IA faz o raio X e escreve uma variação para a sua loja.</p>
      <input ref={fileRef} type="file" accept="video/*" hidden aria-label="Vídeo de referência" onChange={pick} />
      {step || value ? (
        <div className="mt-2.5 rounded-xl border border-line bg-s1 p-3">
          <div className="flex items-center gap-3">
            {info?.capa ? <img src={info.capa} alt="" className="h-14 w-10 shrink-0 rounded-md bg-s2 object-cover" /> : null}
            <div className="min-w-0 flex-1 text-sm leading-5" role="status">
              <p className="truncate font-semibold">{step || 'Raio X pronto'}</p>
              <p className="truncate text-ink2">{step ? info?.name || 'Só alguns quadros e o som são enviados' : value.resumo}</p>
            </div>
            <IconButton icon={X} label={step ? 'Cancelar' : 'Tirar o vídeo'} onClick={clear} />
          </div>
          {value && !step ? <RaioX r={value} info={info} /> : null}
        </div>
      ) : (
        <Button variant="secondary" className="mt-2.5 max-lg:w-full" disabled={disabled} onClick={() => fileRef.current?.click()}>
          <Upload size={16} strokeWidth={1.8} aria-hidden /> Escolher vídeo
        </Button>
      )}
      {error ? <p role="alert" className="mt-2 text-sm text-err">{error}</p> : null}
    </section>
  )
}

export function RaioX({ r, info }) {
  const notes = [info?.cortado ? `Analisei os primeiros ${MAX_ANALISE_S} segundos.` : '', r.fala ? '' : 'Sem a fala: usei só as imagens.'].filter(Boolean).join(' ')
  return (
    <details className="group mt-2 border-t border-line pt-1 text-sm">
      <summary className="flex min-h-9 cursor-pointer items-center font-medium text-go max-lg:min-h-11">
        <span className="group-open:hidden">Ver o raio X</span>
        <span className="hidden group-open:inline">Esconder o raio X</span>
      </summary>
      <dl className="grid gap-3 pb-1 pt-1.5 leading-5">
        <div><dt className="font-semibold">Gancho</dt><dd className="text-ink2">{r.gancho}</dd></div>
        <div><dt className="font-semibold">Por que prende</dt><dd className="text-ink2">{r.porQuePrende}</dd></div>
        <div>
          <dt className="font-semibold">Partes</dt>
          <dd>
            <ol className="mt-1 grid gap-1.5">
              {r.partes.map((p, i) => (
                <li key={i} className="flex gap-3 text-ink2"><span className="v-num w-16 shrink-0 text-ink3">{Math.round(p.inicio)} a {Math.round(p.fim)} s</span><span className="min-w-0"><span className="text-ink">{p.funcao}.</span> {p.acontece}</span></li>
              ))}
            </ol>
          </dd>
        </div>
        {r.manter.length ? <div><dt className="font-semibold">O que a variação mantém</dt><dd className="text-ink2">{r.manter.join('. ').replace(/\.\./g, '.')}</dd></div> : null}
      </dl>
      {notes ? <p className="pb-1 pt-2 text-xs text-ink3">{notes}</p> : null}
    </details>
  )
}
