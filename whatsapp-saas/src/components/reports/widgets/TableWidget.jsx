import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ExternalLink, ImageIcon } from 'lucide-react'
import { Spinner } from '../../common/Spinner.jsx'
import { Modal } from '../../common/Modal.jsx'
import { Button } from '../../common/Button.jsx'
import { getMetaAdPreview } from '../../../services/api.js'

function AdThumbnail({ src, onClick, alt }) {
  const [failed, setFailed] = useState(false)

  const inner = failed || !src ? (
    <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-s2 text-ink3">
      <ImageIcon className="h-5 w-5" />
    </div>
  ) : (
    <img
      src={src}
      alt={alt || ''}
      className="h-12 w-12 shrink-0 rounded-lg bg-s2 object-cover"
      loading="lazy"
      onError={() => setFailed(true)}
    />
  )

  if (onClick) {
    return (
      <button type="button" onClick={onClick} aria-label={`Ver prévia de ${alt || 'anúncio'}`} className="shrink-0 rounded-lg">
        {inner}
      </button>
    )
  }

  return inner
}

function truncateUrl(url) {
  try {
    const parsed = new URL(url)
    const path = parsed.pathname.length > 28 ? `${parsed.pathname.slice(0, 28)}…` : parsed.pathname
    return `${parsed.hostname}${path}`
  } catch {
    return url
  }
}

function AdPreviewModal({ item, onClose }) {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [preview, setPreview] = useState(null)

  useEffect(() => {
    if (!item?.previewAdId) return undefined
    let cancelled = false
    setLoading(true)
    setError(null)
    setPreview(null)
    getMetaAdPreview(item.previewAdId)
      .then(({ data }) => {
        if (cancelled) return
        setPreview(data)
      })
      .catch((err) => {
        if (cancelled) return
        setError(err?.response?.data?.message || 'Não foi possível carregar a prévia deste anúncio.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [item?.previewAdId])

  return (
    <Modal
      isOpen={Boolean(item)}
      onClose={onClose}
      title={item?.label || 'Prévia do anúncio'}
      size="lg"
      footer={
        <>
          {item?.adsManagerUrl ? (
            <a href={item.adsManagerUrl} target="_blank" rel="noopener noreferrer">
              <Button variant="secondary" type="button">
                Gerenciador de Anúncios
                <ExternalLink className="h-3.5 w-3.5" />
              </Button>
            </a>
          ) : null}
          <Button variant="ghost" onClick={onClose}>
            Fechar
          </Button>
        </>
      }
    >
      {item?.sub ? <p className="mb-3 text-xs text-ink3">{item.sub}</p> : null}

      {loading ? (
        <div className="flex min-h-[280px] items-center justify-center gap-2 text-sm text-ink2">
          <Spinner label="Carregando prévia" />
        </div>
      ) : null}

      {!loading && error ? (
        <div className="space-y-3 text-ink2">
          <p>{error}</p>
          {item?.thumbnail ? (
            <img
              src={item.thumbnail}
              alt={item.label || ''}
              className="mx-auto max-h-64 rounded-xl border border-line object-contain"
            />
          ) : null}
          {item?.adsManagerUrl ? (
            <a
              href={item.adsManagerUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-semibold text-go hover:underline"
            >
              Abrir no Gerenciador de Anúncios
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          ) : null}
        </div>
      ) : null}

      {!loading && !error && preview ? (
        <div className="flex justify-center overflow-hidden rounded-xl border border-line bg-[#fff]">
          {preview.iframeSrc ? (
            <iframe
              title={`Prévia ${item?.label || ''}`}
              src={preview.iframeSrc}
              className="h-[520px] w-full max-w-[360px] border-0 bg-[#fff]"
              sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
            />
          ) : (
            <div
              className="w-full max-w-[420px] bg-[#fff] p-2 [&_iframe]:mx-auto [&_iframe]:max-w-full"
              // HTML vem da Graph API (previews) — mesmo conteúdo do botão Prévia do Ads Manager.
              dangerouslySetInnerHTML={{ __html: preview.html || '' }}
            />
          )}
        </div>
      ) : null}
    </Modal>
  )
}

const OFF = <p className="text-ink2">Conecte seus anúncios para ver estes dados.</p>
const NONE = <p className="text-ink2">Sem dados no período.</p>

export function TableWidget({ payload }) {
  const { columns = [], rows = [], unavailable } = payload || {}
  if (unavailable) return OFF
  if (!rows.length) return NONE
  return (
    <div className="vg-scrollbar overflow-x-auto">
      <table className="w-full text-left">
        <thead>
          <tr className="text-xs text-ink3">
            {columns.map((col, i) => <th key={col.key} className={`whitespace-nowrap pb-2 font-normal ${i ? 'pl-4 text-right' : ''}`}>{col.label}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={row.id || i} className="h-11 border-t border-line">
              {columns.map((col, ci) => (
                <td key={col.key} className={ci ? 'v-num whitespace-nowrap pl-4 text-right' : 'font-semibold'}>
                  {ci === 0 && row.link ? <Link to={row.link} className="hover:text-go">{row[col.key]}</Link> : row[col.key]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function ListWidget({ payload }) {
  const { items = [], unavailable } = payload || {}
  const [previewItem, setPreviewItem] = useState(null)
  if (unavailable) return OFF
  if (!items.length) return NONE
  const out = { target: '_blank', rel: 'noopener noreferrer' }
  return (
    <>
      <ul>
        {items.map((item, index) => {
          const openPreview = item.previewAdId ? () => setPreviewItem(item) : null
          const href = item.href || item.storyUrl || item.adsManagerUrl || item.destinationUrl || null
          return (
            <li key={`${item.id || item.label}-${index}`} className="flex min-h-11 items-center gap-3 max-sm:flex-wrap border-t border-line py-2 first:border-t-0">
              {item.thumbnail || openPreview || href ? <AdThumbnail src={item.thumbnail} onClick={openPreview} alt={item.label} /> : null}
              <div className="min-w-0 flex-1">
                {openPreview ? (
                  <button type="button" onClick={openPreview} title="Ver prévia do anúncio" className="block max-w-full truncate text-left font-semibold hover:text-go max-lg:py-2.5">{item.label}</button>
                ) : href ? (
                  <a href={href} {...out} className="block truncate font-semibold hover:text-go">{item.label}</a>
                ) : (
                  <p className="line-clamp-2">{item.label}</p>
                )}
                {item.sub ? <p className="truncate text-xs text-ink2">{item.sub}</p> : null}
                {item.destinationUrl || item.adsManagerUrl ? (
                  <p className="flex min-w-0 flex-wrap gap-x-3 text-xs text-ink3 max-lg:text-sm">
                    {item.destinationUrl ? <a href={item.destinationUrl} {...out} title={item.destinationUrl} className="max-w-full truncate hover:text-ink max-lg:py-2">{truncateUrl(item.destinationUrl)}</a> : null}
                    {item.adsManagerUrl ? <a href={item.adsManagerUrl} {...out} className="flex items-center gap-1 hover:text-ink max-lg:py-2">Gerenciador de Anúncios<ExternalLink size={12} aria-hidden /></a> : null}
                  </p>
                ) : null}
              </div>
              {item.value ? <span className="v-num shrink-0 text-right text-ink2 max-sm:w-full max-sm:pl-[60px] max-sm:text-left">{item.value.replace(/\bleads?\b/g, (x) => (x === 'lead' ? 'contato' : 'contatos')).replace(' · ', ', ')}</span> : null}
            </li>
          )
        })}
      </ul>
      {previewItem ? <AdPreviewModal item={previewItem} onClose={() => setPreviewItem(null)} /> : null}
    </>
  )
}
