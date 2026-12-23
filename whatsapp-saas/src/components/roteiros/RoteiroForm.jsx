import { useState } from 'react'
import { Check } from 'lucide-react'
import { Button } from '../common/Button.jsx'
import { Input } from '../common/Input.jsx'
import { FieldError, FieldLabel } from '../common/Field.jsx'
import { Select } from '../common/Select.jsx'
import { Segmented } from '../common/Tabs.jsx'
import { Textarea } from '../common/Textarea.jsx'
import { Referencia } from './Referencia.jsx'
import { FORMATO, destinosDe, pedidoProblems } from './roteiroText.js'

const MAX_NICHOS = 3
const PRODUTO = [
  ['preco', 'Preço', 'Ex.: R$ 39,90 no atacado', 80],
  ['tecido', 'Tecido', 'Ex.: suplex com elastano, não marca', 200],
  ['tamanhos', 'Tamanhos', 'Ex.: P ao GG', 120],
  ['cores', 'Cores', 'Ex.: preto, marrom e vinho', 200],
  ['paraQuem', 'Para quem é', 'Ex.: lojista de moda fitness', 200],
]

const options = (map) => Object.entries(map).map(([value, label]) => ({ value, label }))

/** Opção de marcar, em forma de botão. */
function Chip({ on, off, type = 'checkbox', name, title, onChange, children }) {
  return (
    <label title={title} className={`relative inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border px-3 text-sm has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-go max-lg:h-11 ${on ? 'border-go bg-sel font-semibold' : 'border-line bg-s1 text-ink2 hover:text-ink'} ${off ? 'cursor-not-allowed opacity-45' : ''}`}>
      <input type={type} name={name} className="sr-only" checked={on} disabled={off} onChange={onChange} />
      {on ? <Check size={15} strokeWidth={2.2} className="text-go" aria-hidden /> : null}
      {children}
    </label>
  )
}

/** Pedido do roteiro. O pai guarda o rascunho para não perder nada ao trocar de aba. */
export function RoteiroForm({ opcoes, pedido, onChange, onSubmit, busy, disabled }) {
  const [tried, setTried] = useState(false)
  const [lendo, setLendo] = useState(false)
  const bad = pedidoProblems(pedido)
  const { nichos, tipos, estilos = [], etapas = [] } = opcoes
  const video = pedido.formato === 'video'
  const destinos = destinosDe(pedido.formato)
  const onde = video ? 'Para onde vai o vídeo' : 'Para onde vai a mensagem'
  const set = (patch) => onChange({ ...pedido, ...patch })
  const setProduto = (k, v) => set({ produto: { ...pedido.produto, [k]: v } })
  const full = pedido.nichos.length >= MAX_NICHOS
  const flip = (key, id) => set({ [key]: pedido[key].includes(id) ? pedido[key].filter((x) => x !== id) : [...pedido[key], id] })
  // Quem estava na primeira opção segue na primeira do outro formato; grupo e produto continuam escolhidos.
  const setFormato = (formato) => {
    const [first] = Object.keys(destinosDe(formato))
    const keep = pedido.destino !== Object.keys(destinos)[0] && destinosDe(formato)[pedido.destino]
    setLendo(false)
    set({ formato, destino: keep ? pedido.destino : first })
  }
  const what = !video ? 'mensagem' : pedido.referencia ? 'variação' : 'roteiro'
  // O vídeo já diz o tipo e o jeito de gravar; a pessoa ainda pode trocar.
  const setReferencia = (r) => onChange((p) => ({ ...p, referencia: r, ...(r ? { tipos: [r.angulo], estilo: r.estilo } : {}) }))
  const submit = (e) => {
    e.preventDefault()
    setTried(true)
    if (Object.keys(bad).length) return
    onSubmit()
  }
  return (
    <form onSubmit={submit} noValidate className="grid grid-cols-[minmax(0,1fr)] gap-7">
      <div>
        <FieldLabel>O que você quer gerar</FieldLabel>
        <Segmented label="O que você quer gerar" value={pedido.formato} onChange={setFormato} options={options(FORMATO)} />
      </div>
      <div>
        <FieldLabel>{onde}</FieldLabel>
        <Segmented label={onde} value={pedido.destino} onChange={(destino) => set({ destino })} options={options(destinos)} />
      </div>
      {!video && etapas.length && pedido.destino === 'conversa' ? (
        <Select label="Momento da conversa" value={pedido.etapa} onChange={(e) => set({ etapa: e.target.value })} className="w-full lg:w-[300px]">
          {etapas.map((x) => <option key={x.id} value={x.id}>{x.nome}</option>)}
        </Select>
      ) : null}
      {video ? <Referencia value={pedido.referencia} onChange={setReferencia} onBusy={setLendo} disabled={disabled} /> : null}
      {video && estilos.length ? (
        <fieldset className="min-w-0">
          <legend className="mb-1.5 text-sm font-semibold">Estilo do vídeo</legend>
          <div className="flex flex-wrap gap-2">
            {estilos.map((x) => <Chip key={x.id} type="radio" name="estilo" on={pedido.estilo === x.id} onChange={() => set({ estilo: x.id })}>{x.nome}</Chip>)}
          </div>
        </fieldset>
      ) : null}
      <fieldset className="min-w-0">
        <legend className="mb-1.5 text-sm font-semibold">
          {video ? 'Tipo de roteiro' : 'Tipo de mensagem'}
        </legend>
        <div className="flex flex-wrap gap-2">
          {tipos.map((x) => <Chip key={x.id} type="radio" name="tipo" on={pedido.tipos.includes(x.id)} onChange={() => set({ tipos: [x.id] })}>{x.nome}</Chip>)}
        </div>
        <FieldError>{tried ? bad.tipos : ''}</FieldError>
      </fieldset>
      <fieldset className="min-w-0">
        <legend className="mb-1.5 text-sm font-semibold">
          Segmento <span className="ml-1 font-normal text-ink3">até {MAX_NICHOS}</span>
        </legend>
        <div className="flex flex-wrap gap-2">
          {nichos.map((x) => {
            const on = pedido.nichos.includes(x.id)
            return <Chip key={x.id} title={x.exemplo} on={on} off={full && !on} onChange={() => flip('nichos', x.id)}>{x.nome}</Chip>
          })}
        </div>
        <FieldError>{tried ? bad.nichos : ''}</FieldError>
      </fieldset>
      {pedido.destino === 'produto' ? (
        <section className="grid gap-3.5">
          <Input label="Qual é o produto" value={pedido.produto.nome} maxLength={120} placeholder="Ex.: legging cintura alta com bolso" onChange={(e) => setProduto('nome', e.target.value)} error={tried ? bad.produto : undefined} />
          <div className="grid gap-3.5 lg:grid-cols-2">
            {PRODUTO.map(([k, label, placeholder, max]) => (
              <Input key={k} label={label} value={pedido.produto[k]} maxLength={max} placeholder={placeholder} onChange={(e) => setProduto(k, e.target.value)} />
            ))}
          </div>
          <Textarea label="Detalhes que merecem aparecer" rows={3} maxLength={500} value={pedido.produto.detalhes} placeholder="Ex.: bolso cabe celular, costura reforçada, cós duplo" onChange={(e) => setProduto('detalhes', e.target.value)} />
        </section>
      ) : null}
      <section className="grid gap-3.5">
        <div>
          <h2 className="text-base font-semibold">O que é verdade na sua loja</h2>
          <p className="mt-0.5 text-sm text-ink2">Opcional. O que faltar vira um espaço para você completar; nada é inventado.</p>
        </div>
        <div>
          <FieldLabel>Você vende para</FieldLabel>
          <Segmented label="Você vende para" value={pedido.venda} onChange={(venda) => set({ venda })} options={[{ value: 'atacado', label: 'Revenda' }, { value: 'varejo', label: 'Cliente final' }, { value: 'ambos', label: 'Os dois' }]} />
        </div>
        <Textarea label="Oferta" rows={2} maxLength={400} value={pedido.oferta} placeholder="Ex.: a partir de 6 peças misturadas, preço de atacado" onChange={(e) => set({ oferta: e.target.value })} />
        <Textarea label="Diferenciais" rows={2} maxLength={600} value={pedido.diferenciais} placeholder="Ex.: fabricação própria, sem etiqueta, envio no mesmo dia" onChange={(e) => set({ diferenciais: e.target.value })} />
        <Textarea label="Prova que você pode mostrar" rows={2} maxLength={400} value={pedido.prova} placeholder="Ex.: vídeo de cliente recebendo, com autorização" onChange={(e) => set({ prova: e.target.value })} />
      </section>
      <div>
        <Button type="submit" size="lg" loading={busy} disabled={disabled || lendo} className="max-lg:w-full">Gerar {what}</Button>
        <p className="mt-2 text-xs text-ink3">Sai um por vez. O texto aparece na tela assim que fica pronto, e um juiz ainda confere.</p>
      </div>
    </form>
  )
}
