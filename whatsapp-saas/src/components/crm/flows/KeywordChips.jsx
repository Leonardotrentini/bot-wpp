import { useState } from 'react'
import { X } from 'lucide-react'

const MAX = 20
const clean = (v) => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ')

/** Palavras em fichas: Enter, vírgula ou sair do campo guarda a palavra. */
export function KeywordChips({ keywords = [], onChange, error, label = 'Palavras' }) {
  const [draft, setDraft] = useState('')
  const add = (text) => {
    const next = [...keywords]
    for (const word of String(text).split(/[,;\n]/).map(clean)) if (word && !next.includes(word) && next.length < MAX) next.push(word)
    setDraft('')
    if (next.length !== keywords.length) onChange(next)
  }
  return (
    <div className="w-full">
      <label className={`flex min-h-9 w-full cursor-text flex-wrap items-center gap-1.5 rounded-lg border bg-s1 px-1.5 py-1 focus-within:border-go focus-within:shadow-[0_0_0_1px_var(--v-go)] max-lg:min-h-11 ${error ? 'border-err' : 'border-field'}`}>
        {keywords.map((word) => (
          <span key={word} className="inline-flex h-7 max-w-full items-center rounded-md bg-s3 pl-2 text-sm max-lg:h-8 max-lg:text-[15px]">
            <span className="truncate">{word}</span>
            <button type="button" aria-label={`Tirar ${word}`} onClick={() => onChange(keywords.filter((k) => k !== word))} className="relative grid h-7 w-7 shrink-0 place-items-center rounded-md text-ink3 after:absolute after:-inset-y-1.5 after:inset-x-0 hover:text-ink">
              <X size={14} strokeWidth={1.8} aria-hidden />
            </button>
          </span>
        ))}
        <input
          value={draft}
          aria-label={label}
          aria-invalid={error ? true : undefined}
          disabled={keywords.length >= MAX}
          placeholder={keywords.length >= MAX ? 'Até 20 palavras' : keywords.length ? 'Outra palavra' : 'Escreva e aperte Enter'}
          onChange={(e) => (/[,;\n]/.test(e.target.value) ? add(e.target.value) : setDraft(e.target.value))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              add(draft)
            } else if (e.key === 'Backspace' && !draft && keywords.length) onChange(keywords.slice(0, -1))
          }}
          onBlur={() => draft.trim() && add(draft)}
          className="h-7 min-w-[150px] flex-1 bg-transparent px-1.5 text-sm text-ink outline-none placeholder:text-ink3 focus-visible:outline-none max-lg:text-base"
        />
      </label>
      {error ? <p role="alert" className="mt-1.5 text-xs text-err">{error}</p> : null}
    </div>
  )
}
