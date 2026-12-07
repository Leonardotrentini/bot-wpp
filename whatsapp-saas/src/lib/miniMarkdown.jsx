import { Fragment } from 'react'

/** Renderizador de Markdown mínimo (títulos, listas, parágrafos, **negrito**, *itálico*, `código`, [link](url)). */
function renderInline(text, keyPrefix = 'i') {
  const out = []
  const re = /(\*\*[^*]+\*\*|\*[^*\s][^*]*\*|`[^`]+`|\[[^\]]+\]\([^)]+\)|https?:\/\/[^\s)]+|[\w.+-]+@[\w-]+\.[\w.-]+)/g
  let last = 0
  let m
  let n = 0
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index))
    let tok = m[0]
    // Pontuação final da frase não faz parte do link/e-mail.
    if (/^(https?:|[\w.+-]+@)/.test(tok)) tok = tok.replace(/[.,;:]+$/, '')
    const key = `${keyPrefix}-${n++}`
    if (tok.startsWith('**')) out.push(<strong key={key} className="font-semibold text-stone-100">{tok.slice(2, -2)}</strong>)
    else if (tok.startsWith('`')) out.push(<code key={key} className="rounded bg-brand-900 px-1 py-0.5 text-[0.9em]">{tok.slice(1, -1)}</code>)
    else if (tok.startsWith('[')) {
      const mm = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(tok)
      out.push(<a key={key} href={mm[2]} className="text-accent-400 underline hover:text-accent-300" target={mm[2].startsWith('http') ? '_blank' : undefined} rel="noreferrer">{mm[1]}</a>)
    } else if (tok.startsWith('http')) out.push(<a key={key} href={tok} className="text-accent-400 underline hover:text-accent-300" target="_blank" rel="noreferrer">{tok}</a>)
    else if (tok.includes('@') && !tok.startsWith('*')) out.push(<a key={key} href={`mailto:${tok}`} className="text-accent-400 underline hover:text-accent-300">{tok}</a>)
    else out.push(<em key={key}>{tok.slice(1, -1)}</em>)
    last = m.index + tok.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

export function MiniMarkdown({ source }) {
  const lines = String(source || '').replace(/\r\n/g, '\n').split('\n')
  const blocks = []
  let para = []
  let list = null

  const flushPara = () => {
    if (para.length) blocks.push({ type: 'p', text: para.join(' ') })
    para = []
  }
  const flushList = () => {
    if (list) blocks.push(list)
    list = null
  }

  for (const raw of lines) {
    const line = raw.trimEnd()
    const h = /^(#{1,4})\s+(.*)$/.exec(line)
    const ul = /^\s*[-*•]\s+(.*)$/.exec(line)
    const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line)
    if (!line.trim()) {
      flushPara()
      flushList()
    } else if (/^\s*(---+|\*\*\*+)\s*$/.test(line)) {
      flushPara()
      flushList()
      blocks.push({ type: 'hr' })
    } else if (h) {
      flushPara()
      flushList()
      blocks.push({ type: 'h', level: h[1].length, text: h[2] })
    } else if (ul || ol) {
      flushPara()
      const kind = ul ? 'ul' : 'ol'
      if (!list || list.kind !== kind) {
        flushList()
        list = { type: 'list', kind, items: [] }
      }
      list.items.push((ul || ol)[1])
    } else {
      flushList()
      para.push(line.trim())
    }
  }
  flushPara()
  flushList()

  return (
    <>
      {blocks.map((b, i) => {
        if (b.type === 'hr') return <hr key={i} className="my-8 border-brand-800" />
        if (b.type === 'h') {
          const cls =
            b.level === 1
              ? 'mt-10 mb-4 text-3xl font-bold text-stone-50 font-heading'
              : b.level === 2
                ? 'mt-8 mb-3 text-xl font-semibold text-stone-50 font-heading'
                : 'mt-6 mb-2 text-base font-semibold text-stone-100'
          const Tag = `h${Math.min(b.level + 1, 4)}`
          return <Tag key={i} className={cls}>{renderInline(b.text, `h${i}`)}</Tag>
        }
        if (b.type === 'list') {
          const Tag = b.kind
          return (
            <Tag key={i} className={`my-3 space-y-1.5 pl-6 ${b.kind === 'ul' ? 'list-disc' : 'list-decimal'} marker:text-stone-500`}>
              {b.items.map((it, j) => <li key={j}>{renderInline(it, `l${i}-${j}`)}</li>)}
            </Tag>
          )
        }
        return <p key={i} className="my-3 leading-relaxed"><Fragment>{renderInline(b.text, `p${i}`)}</Fragment></p>
      })}
    </>
  )
}
