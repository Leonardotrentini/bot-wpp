import { Link } from 'react-router-dom'
import { useEffect } from 'react'
import { LandingFooter } from '../components/layout/LandingFooter.jsx'
import { LandingHeader } from '../components/layout/LandingHeader.jsx'
import { headingId, MiniMarkdown } from '../lib/miniMarkdown.jsx'
import legalRaw from '../content/legal/politica-privacidade-vesto.md?raw'

/**
 * Divide o arquivo único em duas partes: Política de Privacidade e Termos de Uso.
 * A parte "Termos" começa no primeiro título (# ou ##) que contém "termos de uso" ou "termos e condições".
 */
function splitLegal(raw) {
  const text = String(raw || '').replace(/\r\n/g, '\n')
  const lines = text.split('\n')
  const idx = lines.findIndex((l) => /^#{1,2}\s+.*termos\s+(de\s+uso|e\s+condi)/i.test(l))
  if (idx < 0) return { privacidade: text, termos: text }
  return {
    privacidade: lines.slice(0, idx).join('\n').trim(),
    termos: lines.slice(idx).join('\n').trim(),
  }
}

const PARTS = splitLegal(legalRaw)

const TABS = [
  { to: '/privacidade', kind: 'privacidade', label: 'Privacidade' },
  { to: '/termos', kind: 'termos', label: 'Termos de uso' },
]
const sectionsOf = (source) => [...source.matchAll(/^## (.+)$/gm)].map((m) => m[1].trim())

function LegalPage({ kind }) {
  const source = PARTS[kind]
  const sections = sectionsOf(source)
  useEffect(() => {
    document.title = `${kind === 'termos' ? 'Termos de uso' : 'Política de privacidade'} · Vesto`
    window.scrollTo(0, 0)
  }, [kind])

  return (
    <div className="min-h-dvh bg-bg text-ink">
      <LandingHeader simple />
      <div className="mx-auto max-w-[1160px] px-5 pb-16 pt-6 lg:px-8 lg:pt-10">
        <nav aria-label="Documentos" className="mb-6 flex gap-5">
          {TABS.map((t) => (
            <Link key={t.kind} to={t.to} aria-current={t.kind === kind ? 'page' : undefined} className={`relative pb-3 pt-3 text-[15px] ${t.kind === kind ? 'v-cut-x font-semibold' : 'font-medium text-ink2 hover:text-ink'}`}>{t.label}</Link>
          ))}
        </nav>
        <div className="flex gap-16">
          {sections.length > 1 ? (
            <nav aria-label="Neste documento" className="sticky top-24 hidden w-[240px] shrink-0 self-start lg:block">
              <ul className="space-y-0.5">
                {sections.map((s) => <li key={s}><a href={`#${headingId(s)}`} className="block py-1 text-sm text-ink2 hover:text-ink">{s}</a></li>)}
              </ul>
            </nav>
          ) : null}
          <main className="min-w-0 max-w-[68ch] flex-1 text-base leading-7 text-ink2"><MiniMarkdown source={source} /></main>
        </div>
      </div>
      <LandingFooter />
    </div>
  )
}

export function Privacidade() {
  return <LegalPage kind="privacidade" />
}

export function Termos() {
  return <LegalPage kind="termos" />
}
