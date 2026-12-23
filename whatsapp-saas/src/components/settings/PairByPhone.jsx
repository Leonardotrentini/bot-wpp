import { useEffect, useState } from 'react'
import { Check, Copy, RotateCcw } from 'lucide-react'
import { Button } from '../common/Button.jsx'
import { Input } from '../common/Input.jsx'
import { Notice } from '../common/States.jsx'
import { Trilho } from '../common/Trilho.jsx'
import { copyText } from './helpers.js'
import { formatWhatsapp, isValidWhatsappPhone } from './waPhone.js'

export function Steps({ children }) {
  return <ol className="list-decimal space-y-3 pl-5 text-sm leading-5 marker:font-semibold marker:text-go max-lg:space-y-2.5 max-lg:text-base max-lg:leading-[22px]">{children}</ol>
}
export function Waiting({ children, step = 0 }) {
  return (
    <div role="status">
      <Trilho total={3} index={step} label={children} />
      <p className="mt-2 text-xs text-ink2 max-lg:text-[15px]">{children}</p>
    </div>
  )
}

/** Oito casas, com um traço no meio, como o WhatsApp mostra. */
function CodeBoxes({ code }) {
  const chars = String(code).replace(/[^a-z0-9]/gi, '').toUpperCase().split('')
  const half = Math.ceil(chars.length / 2)
  const box = (c, i) => (
    <span key={i} className="v-title grid h-[52px] min-w-0 flex-1 place-items-center rounded-lg border border-field text-[22px]">{c}</span>
  )
  return (
    <div role="img" aria-label={`Código ${chars.join(' ')}`} className="flex items-center gap-1.5">
      {chars.slice(0, half).map(box)}
      <i className="h-0.5 w-2 shrink-0 bg-ink3" />
      {chars.slice(half).map((c, i) => box(c, i + half))}
    </div>
  )
}

/** Ligar pelo número: pede o número, mostra o código e espera a pessoa digitar no celular. */
export function PairByPhone({ code, pairedPhone, busy, onGenerate, heading: Heading = 'h2' }) {
  const [phone, setPhone] = useState('')
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [changing, setChanging] = useState(false)
  const [hadCode, setHadCode] = useState(false)
  useEffect(() => {
    if (code) {
      setHadCode(true)
      setChanging(false)
    }
    setCopied(false)
  }, [code])

  const valid = isValidWhatsappPhone(phone)
  const target = phone || pairedPhone
  const generate = async (number) => {
    setCopied(false)
    setError('')
    const problem = await onGenerate(number)
    if (problem) setError(problem)
    else setChanging(false) // o servidor pode devolver o mesmo código
  }
  const submit = (e) => {
    e.preventDefault()
    if (!valid) setError('Confira o número: DDD e 9 dígitos, como 11 98571-2645.')
    else generate(phone)
  }

  if (code && !changing) {
    return (
      <div className="space-y-5">
        <Heading className="v-title text-2xl leading-[30px]">Digite este código no WhatsApp</Heading>
        <CodeBoxes code={code} />
        <Button
          size="lg"
          className="w-full max-lg:!h-[50px] max-lg:!text-base"
          onClick={async () => setCopied(await copyText(String(code).replace(/[^a-z0-9]/gi, '')))}
        >
          {copied ? <Check size={18} aria-hidden /> : <Copy size={18} strokeWidth={1.6} aria-hidden />}
          {copied ? 'Código copiado' : 'Copiar código'}
        </Button>
        <Steps>
          <li>Abra o WhatsApp e toque em <b className="font-semibold">Aparelhos conectados</b>.</li>
          <li>Toque em <b className="font-semibold">Conectar um aparelho</b> e depois em <b className="font-semibold">Conectar com número</b>.</li>
          <li>Cole o código.</li>
        </Steps>
        <Waiting>Esperando você digitar o código</Waiting>
        {error ? <p role="alert" className="text-sm text-err">{error}</p> : null}
        <div className="flex flex-wrap items-center gap-x-2">
          <Button variant="ghost" className="-ml-3.5" loading={busy} disabled={!target} onClick={() => generate(target)}>
            <RotateCcw size={18} strokeWidth={1.6} aria-hidden /> {busy ? 'Gerando código' : 'Gerar outro'}
          </Button>
          <Button variant="ghost" disabled={busy} onClick={() => setChanging(true)}>Trocar número</Button>
        </div>
      </div>
    )
  }
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <Heading className="v-title text-2xl leading-[30px]">Conectar com o número</Heading>
      {hadCode && !code ? <Notice title="O código venceu.">Gere outro e digite no WhatsApp em até 4 minutos.</Notice> : null}
      <div>
        <Input
          label="Número do WhatsApp"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          placeholder="11 98571-2645"
          value={phone}
          disabled={busy}
          onChange={(e) => {
            setPhone(e.target.value)
            setError('')
          }}
          error={error}
        />
        {!error ? <p className="mt-1.5 text-sm text-ink2">{valid ? formatWhatsapp(phone) : 'Com DDD. Use o mesmo número que está no seu celular.'}</p> : null}
      </div>
      <Button type="submit" size="lg" className="w-full" loading={busy}>
        {busy ? 'Gerando código' : hadCode && !code ? 'Gerar outro' : 'Gerar código'}
      </Button>
    </form>
  )
}
