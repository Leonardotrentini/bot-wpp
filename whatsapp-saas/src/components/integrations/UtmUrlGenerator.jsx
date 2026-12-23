import { useMemo, useState } from 'react'
import { Button } from '../common/Button.jsx'
import { Input } from '../common/Input.jsx'
import { Step, CopyButton } from './ui.jsx'

const META_PRESET = {
  utm_source: 'meta',
  utm_medium: 'paid_social',
  utm_campaign: '{{campaign.name}}',
  utm_content: '{{ad.name}}',
  utm_term: '{{adset.name}}',
}
const FIELDS = [
  { key: 'utm_source', label: 'Origem', placeholder: 'meta' },
  { key: 'utm_medium', label: 'Tipo de anúncio', placeholder: 'paid_social' },
  { key: 'utm_campaign', label: 'Campanha', placeholder: '{{campaign.name}}' },
  { key: 'utm_term', label: 'Conjunto de anúncios', placeholder: '{{adset.name}}' },
  { key: 'utm_content', label: 'Anúncio', placeholder: '{{ad.name}}' },
]

function buildUtmUrl(baseUrl, params) {
  const raw = String(baseUrl || '').trim()
  if (!raw) return { url: '', error: '' }
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`)
    for (const [key, value] of Object.entries(params)) {
      const v = String(value || '').trim()
      if (v) url.searchParams.set(key, v)
    }
    return { url: url.toString(), error: '' }
  } catch {
    return { url: '', error: 'Confira o endereço. Exemplo: https://seusite.com.br/pagina' }
  }
}

export function UtmUrlGenerator() {
  const [base, setBase] = useState('')
  const [values, setValues] = useState(META_PRESET)
  const { url, error } = useMemo(() => buildUtmUrl(base, values), [base, values])
  const changed = FIELDS.some((f) => values[f.key] !== META_PRESET[f.key])

  return (
    <Step title="Link para o anúncio" hint={'Mostra de qual campanha veio cada contato. Cole o link pronto no campo "URL do site" do anúncio.'}>
      <Input label="Endereço da página" placeholder="https://seusite.com.br/promocao" value={base} onChange={(e) => setBase(e.target.value)} error={error} inputMode="url" autoComplete="off" />
      <div className="grid grid-cols-3 gap-4 max-lg:grid-cols-2 max-sm:grid-cols-1">
        {FIELDS.map((f) => (
          <Input key={f.key} label={f.label} placeholder={f.placeholder} value={values[f.key]} onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))} autoComplete="off" />
        ))}
      </div>
      <p className="text-sm text-ink2">O que está entre chaves duplas a Meta troca sozinha pelo nome certo.</p>
      {url ? <output className="block break-all rounded-lg border border-line bg-s1 px-3 py-2.5 text-sm">{url}</output> : null}
      <div className="flex flex-wrap gap-2">
        <CopyButton text={url} disabled={!url} done="Link copiado">Copiar link</CopyButton>
        {changed ? <Button variant="ghost" onClick={() => setValues(META_PRESET)}>Usar modelo da Meta</Button> : null}
      </div>
    </Step>
  )
}
