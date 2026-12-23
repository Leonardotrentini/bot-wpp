import { FieldError } from '../common/Field.jsx'

const CUSTOMER = [
  ['new', 'Cliente novo'],
  ['returning', 'Já comprou antes'],
]

export function CustomerType({ value, onChange, error }) {
  return (
    <div>
      <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Tipo de cliente">
        {CUSTOMER.map(([id, label]) => {
          const on = value === id
          return (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => onChange(id)}
              className={`flex min-h-11 items-center justify-center rounded-lg border px-2 text-sm transition-colors duration-[120ms] max-lg:min-h-[52px] ${on ? 'border-go bg-sel font-semibold text-ink' : error ? 'border-err text-ink' : 'border-line font-medium text-ink2 hover:text-ink'}`}
            >
              {label}
            </button>
          )
        })}
      </div>
      <FieldError>{error}</FieldError>
    </div>
  )
}

/** Quanto a venda fica em ouro na janela antes de fechar: o ouro enche em 600 ms e assenta. */
export const GOLD_MS = 850
export const goldMoment = () => new Promise((r) => setTimeout(r, GOLD_MS))

/** Valor grande no meio da janela, com o R$ junto. `sold`: a venda foi registrada, o valor vira ouro. */
export function BigAmount({ value, onChange, onBlur, hint, error, label, inputRef, focusFirst = true, sold = false }) {
  if (sold) {
    return (
      <div className="py-2 text-center" role="status">
        <p className="v-title relative inline-block whitespace-nowrap text-[40px] leading-[49px] text-ink" data-vendido>
          R$ {value}
          <span className="v-gold absolute inset-0 text-gold" aria-hidden>R$ {value}</span>
        </p>
        <p className="mt-2 h-5"><span className="sr-only">Venda registrada</span></p>
      </div>
    )
  }
  return (
    <div className="py-2 text-center">
      <label className="v-title inline-flex max-w-full items-baseline justify-center gap-2 text-[40px] leading-[48px] text-ink">
        <span aria-hidden>R$</span>
        <input
          ref={inputRef}
          type="text"
          inputMode="decimal"
          data-grande
          data-autofocus={focusFirst || undefined}
          aria-label={label}
          aria-invalid={error ? true : undefined}
          value={value}
          onChange={(e) => onChange(e.target.value.replace(/[^\d.,]/g, ''))}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={onBlur}
          placeholder="0,00"
          style={{ width: `${Math.max(3.6, value.replace(/\D/g, '').length + (value.match(/\D/g) || []).length * 0.45 + 0.3)}ch`, fontSize: '40px' }}
          className="min-w-0 max-w-[260px] border-b text-center border-field bg-transparent outline-none placeholder:text-ink3 focus:border-go"
        />
      </label>
      {error ? <p role="alert" className="mt-2 text-sm text-err">{error}</p> : hint ? <p className="mt-2 text-sm text-ink2">{hint}</p> : null}
    </div>
  )
}
