/** Mensagens salvas, sempre como { label, message }. Registros antigos guardam só o texto. */
export function savedMessageRows(meta) {
  const rows = (Array.isArray(meta?.lpMessages) ? meta.lpMessages : [])
    .map((m) => (typeof m === 'string' ? { label: '', message: m } : m))
    .filter((m) => m?.message)
  if (rows.length) return rows
  const legacy = String(meta?.lpWhatsappMsg || '').trim()
  return legacy ? [{ label: '', message: legacy }] : []
}
