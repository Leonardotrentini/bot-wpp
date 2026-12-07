import { Link } from 'react-router-dom'
import { useEffect } from 'react'
import { BrandLogo } from '../components/common/BrandLogo.jsx'
import { MiniMarkdown } from '../lib/miniMarkdown.jsx'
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

function LegalPage({ kind }) {
  const isTerms = kind === 'termos'
  const title = isTerms ? 'Termos de Uso' : 'Política de Privacidade'

  useEffect(() => {
    document.title = `${title} — Vesto Group`
  }, [title])

  return (
    <div className="min-h-screen bg-brand-950 text-stone-300">
      <header className="border-b border-brand-800">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-4">
          <Link to="/" aria-label="Vesto Group"><BrandLogo /></Link>
          <nav className="flex gap-5 text-sm">
            <Link to="/privacidade" className={isTerms ? 'text-stone-400 hover:text-accent-400' : 'font-semibold text-accent-400'}>Privacidade</Link>
            <Link to="/termos" className={isTerms ? 'font-semibold text-accent-400' : 'text-stone-400 hover:text-accent-400'}>Termos de Uso</Link>
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-10 text-[15px]">
        <article>
          <MiniMarkdown source={isTerms ? PARTS.termos : PARTS.privacidade} />
        </article>
      </main>
      <footer className="border-t border-brand-800 py-8 text-center text-xs text-stone-500">
        © {new Date().getFullYear()} Vesto Group. Todos os direitos reservados.
      </footer>
    </div>
  )
}

export function Privacidade() {
  return <LegalPage kind="privacidade" />
}

export function Termos() {
  return <LegalPage kind="termos" />
}
