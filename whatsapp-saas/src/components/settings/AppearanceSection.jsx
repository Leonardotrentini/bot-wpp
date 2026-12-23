import { useReduceMotion, useTheme } from '../../hooks/useTheme.js'
import { Toggle } from '../common/Toggle.jsx'
import { SectionTitle } from '../layout/Page.jsx'
import { Row, RowList } from './parts.jsx'

const THEMES = [
  { id: 'dark', label: 'Escuro', faces: ['dark'] },
  { id: 'light', label: 'Claro', faces: ['light'] },
  { id: 'auto', label: 'Automático', faces: ['dark', 'light'] },
]
// Cores fixas: a amostra mostra o outro tema, então não pode mudar junto com o atual.
const FACE = {
  dark: { bg: '#0B0D0C', line: '#2A302C', go: '#1B7A55' },
  light: { bg: '#F4F6F4', line: '#DCE1DD', go: '#17694A' },
}

function Face({ tone }) {
  const c = FACE[tone]
  return (
    <span className="flex flex-1 flex-col gap-2 p-3.5" style={{ background: c.bg }}>
      <i className="h-1.5 w-3/5 rounded-full" style={{ background: c.line }} />
      <i className="h-1.5 rounded-full" style={{ background: c.line }} />
      <i className="h-1.5 rounded-full" style={{ background: c.line }} />
      <i className="mt-2 h-[18px] w-11 max-w-full rounded-[5px]" style={{ background: c.go }} />
    </span>
  )
}

export function AppearanceSection() {
  const [theme, setTheme] = useTheme()
  const [reduce, setReduce] = useReduceMotion()
  return (
    <div className="space-y-8">
      <section>
        <SectionTitle>Tema</SectionTitle>
        <div role="radiogroup" aria-label="Tema" className="grid grid-cols-3 gap-4 max-lg:gap-3">
          {THEMES.map((t) => {
            const on = theme === t.id
            return (
              <label key={t.id} className="block cursor-pointer">
                <input type="radio" name="tema" value={t.id} checked={on} onChange={() => setTheme(t.id)} className="peer sr-only" aria-label={t.label} />
                <span
                  className={`flex h-28 overflow-hidden rounded-xl border border-line peer-focus-visible:outline-2 peer-focus-visible:outline-offset-4 peer-focus-visible:outline-go ${on ? 'outline-2 outline-offset-2 outline-go' : ''}`}
                  aria-hidden
                >
                  {t.faces.map((f) => <Face key={f} tone={f} />)}
                </span>
                <span className="mt-2.5 flex min-h-6 items-center gap-1.5 text-sm font-semibold">
                  <span className={`h-[18px] w-[18px] shrink-0 rounded-full max-sm:hidden ${on ? 'border-[5.5px] border-go' : 'border-[1.5px] border-field'}`} aria-hidden />
                  <span>{t.label}</span>
                </span>
              </label>
            )
          })}
        </div>
      </section>
      <RowList>
        <Row title="Reduzir movimento" detail="Troca as animações por mudanças imediatas">
          <Toggle checked={reduce} onChange={setReduce} ariaLabel="Reduzir movimento" />
        </Row>
      </RowList>
    </div>
  )
}
