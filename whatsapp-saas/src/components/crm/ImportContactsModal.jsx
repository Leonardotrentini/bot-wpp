import { useMemo, useState } from 'react'
import * as XLSX from 'xlsx'
import { Upload, CheckCircle2, AlertTriangle, Download, Undo2 } from 'lucide-react'
import { Modal } from '../common/Modal.jsx'
import { Button } from '../common/Button.jsx'
import { Select } from '../common/Select.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import {
  previewCrmContactImport,
  confirmCrmContactImport,
  listCrmImportBatches,
  undoCrmImportBatch,
  downloadCrmImportBatchReport,
} from '../../services/api.js'

const FIELD_OPTIONS = [
  { value: '', label: '— ignorar —' },
  { value: 'telefone', label: 'Telefone (obrigatório)' },
  { value: 'nome', label: 'Nome' },
  { value: 'tags', label: 'Tags' },
  { value: 'etapa', label: 'Etapa' },
  { value: 'origem', label: 'Origem' },
  { value: 'observacao', label: 'Observação' },
  { value: 'extra', label: 'Campo extra' },
]

function guessMapping(header) {
  const h = String(header || '')
    .trim()
    .toLowerCase()
  if (/telefone|phone|celular|whatsapp|fone/.test(h)) return 'telefone'
  if (/^nome$|name|contato/.test(h)) return 'nome'
  if (/tag/.test(h)) return 'tags'
  if (/etapa|stage|funil|kanban/.test(h)) return 'etapa'
  if (/origem|origin|fonte|source/.test(h)) return 'origem'
  if (/observa|nota|notes|obs/.test(h)) return 'observacao'
  return 'extra'
}

function parseSpreadsheet(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Falha ao ler o arquivo.'))
    reader.onload = () => {
      try {
        const data = new Uint8Array(reader.result)
        const wb = XLSX.read(data, { type: 'array' })
        const sheet = wb.Sheets[wb.SheetNames[0]]
        const aoa = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' })
        if (!aoa.length) return reject(new Error('Planilha vazia.'))
        const headers = (aoa[0] || []).map((h, i) => String(h || `coluna_${i + 1}`).trim() || `coluna_${i + 1}`)
        const rows = aoa.slice(1).filter((r) => (r || []).some((c) => String(c || '').trim()))
        if (rows.length > 10000) return reject(new Error('Máximo de 10.000 linhas.'))
        resolve({ headers, rows, fileName: file.name })
      } catch (err) {
        reject(err)
      }
    }
    reader.readAsArrayBuffer(file)
  })
}

function buildMappedRows(headers, rows, mapping, extraKeys) {
  return rows.map((row) => {
    const out = { extras: {} }
    headers.forEach((header, idx) => {
      const map = mapping[header]
      const raw = row[idx]
      const val = raw == null ? '' : String(raw).trim()
      if (!map || map === '') return
      if (map === 'extra') {
        const key = extraKeys[header] || header
        if (val) out.extras[key] = val
        return
      }
      out[map] = val
    })
    if (!Object.keys(out.extras).length) delete out.extras
    return out
  })
}

function SampleTable({ title, rows, empty }) {
  if (!rows?.length) {
    return (
      <div className="rounded-lg border border-brand-800 bg-brand-950/40 p-3 text-xs text-stone-500">
        {title}: {empty || 'nenhum'}
      </div>
    )
  }
  return (
    <div className="rounded-lg border border-brand-800 bg-brand-950/40 p-3">
      <p className="mb-2 text-xs font-medium text-stone-300">{title}</p>
      <div className="max-h-40 overflow-auto text-[11px] text-stone-400">
        {rows.map((r) => (
          <div key={`${r.lineNumber}-${r.telefone}`} className="border-b border-brand-800/60 py-1">
            L{r.lineNumber} · {r.telefone || '—'} · {r.nome || r.contactName || r.erro || '—'}
          </div>
        ))}
      </div>
    </div>
  )
}

export function ImportContactsModal({ isOpen, onClose, stages = [], onDone }) {
  const toast = useToast()
  const [step, setStep] = useState(1)
  const [fileName, setFileName] = useState('')
  const [headers, setHeaders] = useState([])
  const [rawRows, setRawRows] = useState([])
  const [mapping, setMapping] = useState({})
  const [extraKeys, setExtraKeys] = useState({})
  const [tagLote, setTagLote] = useState('')
  const [etapaPadrao, setEtapaPadrao] = useState('')
  const [preview, setPreview] = useState(null)
  const [result, setResult] = useState(null)
  const [batches, setBatches] = useState([])
  const [busy, setBusy] = useState(false)

  const mappedRows = useMemo(
    () => buildMappedRows(headers, rawRows, mapping, extraKeys),
    [headers, rawRows, mapping, extraKeys],
  )

  const hasPhone = Object.values(mapping).includes('telefone')

  async function loadBatches() {
    try {
      const { data } = await listCrmImportBatches({ limit: 20 })
      setBatches(data?.importacoes || [])
    } catch {
      setBatches([])
    }
  }

  async function onPickFile(e) {
    const file = e.target.files?.[0]
    if (!file) return
    setBusy(true)
    try {
      const parsed = await parseSpreadsheet(file)
      const map = {}
      const extras = {}
      parsed.headers.forEach((h) => {
        const g = guessMapping(h)
        map[h] = g
        if (g === 'extra') extras[h] = h
      })
      setFileName(parsed.fileName)
      setHeaders(parsed.headers)
      setRawRows(parsed.rows)
      setMapping(map)
      setExtraKeys(extras)
      setPreview(null)
      setResult(null)
      setStep(2)
      toast.success(`${parsed.rows.length} linha(s) lidas.`)
    } catch (err) {
      toast.error(err?.message || 'Falha ao ler planilha.')
    } finally {
      setBusy(false)
      e.target.value = ''
    }
  }

  async function runPreview() {
    if (!hasPhone) return toast.error('Mapeie a coluna de telefone.')
    setBusy(true)
    try {
      const { data } = await previewCrmContactImport({
        rows: mappedRows,
        tagLote: tagLote || undefined,
        etapaPadrao: etapaPadrao || undefined,
        fileName,
      })
      setPreview(data)
      setStep(3)
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Falha na prévia.')
    } finally {
      setBusy(false)
    }
  }

  async function runConfirm() {
    setBusy(true)
    try {
      const { data } = await confirmCrmContactImport({
        rows: mappedRows,
        tagLote: tagLote || undefined,
        etapaPadrao: etapaPadrao || undefined,
        fileName,
      })
      setResult(data)
      setStep(4)
      await loadBatches()
      toast.success('Importação concluída.')
      onDone?.()
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Falha ao confirmar.')
    } finally {
      setBusy(false)
    }
  }

  async function onDownloadReport(batchId) {
    try {
      const { data } = await downloadCrmImportBatchReport(batchId)
      const blob = data instanceof Blob ? data : new Blob([data], { type: 'text/csv;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `import-${batchId}.csv`
      a.click()
      URL.revokeObjectURL(url)
    } catch {
      toast.error('Falha ao baixar relatório.')
    }
  }

  async function onUndo(batchId) {
    setBusy(true)
    try {
      const { data } = await undoCrmImportBatch(batchId)
      toast.success(
        `Importação desfeita. Contatos apagados: ${data.contactsDeleted || 0}. Tags removidas: ${data.tagsRemoved || 0}.`,
      )
      await loadBatches()
      onDone?.()
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Falha ao desfazer.')
    } finally {
      setBusy(false)
    }
  }

  function reset() {
    setStep(1)
    setFileName('')
    setHeaders([])
    setRawRows([])
    setMapping({})
    setExtraKeys({})
    setTagLote('')
    setEtapaPadrao('')
    setPreview(null)
    setResult(null)
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => {
        reset()
        onClose?.()
      }}
      title="Importar lista"
      size="xl"
    >
      <div className="space-y-4 text-sm text-stone-300">
        <p className="text-xs text-stone-500">
          CSV ou XLSX até 10 mil linhas. Casa por telefone (com/sem 55 e 9º dígito). Não envia mensagem e não dispara
          fluxos.
        </p>

        <div className="flex flex-wrap gap-2 text-[11px] text-stone-500">
          <span className={step >= 1 ? 'text-accent-300' : ''}>1. Arquivo</span>
          <span>→</span>
          <span className={step >= 2 ? 'text-accent-300' : ''}>2. Mapeamento</span>
          <span>→</span>
          <span className={step >= 3 ? 'text-accent-300' : ''}>3. Prévia</span>
          <span>→</span>
          <span className={step >= 4 ? 'text-accent-300' : ''}>4. Resultado</span>
        </div>

        {step === 1 && (
          <div className="space-y-3">
            <label className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border border-dashed border-brand-700 bg-brand-950/50 px-4 py-10 text-center hover:border-accent-500/40">
              <Upload className="h-8 w-8 text-stone-500" />
              <span className="text-stone-200">Escolher CSV ou XLSX</span>
              <input type="file" accept=".csv,.xlsx,.xls" className="hidden" onChange={onPickFile} disabled={busy} />
            </label>
            <Button size="sm" variant="ghost" onClick={loadBatches}>
              Ver importações recentes
            </Button>
            {batches.length > 0 && (
              <div className="max-h-48 space-y-2 overflow-auto">
                {batches.map((b) => (
                  <div
                    key={b.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-brand-800 px-3 py-2 text-xs"
                  >
                    <div>
                      <p className="text-stone-200">
                        {b.fileName || b.id.slice(0, 8)} · {b.status}
                      </p>
                      <p className="text-stone-500">
                        {b.matchedCount} casados · {b.createdCount} novos · {new Date(b.createdAt).toLocaleString('pt-BR')}
                      </p>
                    </div>
                    <div className="flex gap-1">
                      <Button size="sm" variant="ghost" onClick={() => onDownloadReport(b.id)}>
                        <Download className="h-3.5 w-3.5" />
                      </Button>
                      {b.status === 'committed' && (
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => onUndo(b.id)}>
                          <Undo2 className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {step === 2 && (
          <div className="space-y-3">
            <p className="text-xs text-stone-400">
              Arquivo: <span className="text-stone-200">{fileName}</span> · {rawRows.length} linhas
            </p>
            <div className="max-h-56 space-y-2 overflow-auto">
              {headers.map((h) => (
                <div key={h} className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <div className="truncate text-xs text-stone-400" title={h}>
                    {h}
                  </div>
                  <Select
                    value={mapping[h] || ''}
                    onChange={(e) =>
                      setMapping((prev) => ({
                        ...prev,
                        [h]: typeof e === 'string' ? e : e?.target?.value,
                      }))
                    }
                  >
                    {FIELD_OPTIONS.map((o) => (
                      <option key={o.value || 'ignore'} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </Select>
                  {mapping[h] === 'extra' ? (
                    <input
                      className="rounded-lg border border-brand-700 bg-brand-950 px-2 py-1.5 text-xs"
                      value={extraKeys[h] || h}
                      onChange={(e) => setExtraKeys((prev) => ({ ...prev, [h]: e.target.value }))}
                      placeholder="Nome do campo extra"
                    />
                  ) : (
                    <span />
                  )}
                </div>
              ))}
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="space-y-1 text-xs">
                <span className="text-stone-500">Tag para todos (opcional)</span>
                <input
                  className="w-full rounded-lg border border-brand-700 bg-brand-950 px-3 py-2 text-sm"
                  value={tagLote}
                  onChange={(e) => setTagLote(e.target.value)}
                  placeholder='Ex.: LISTA EVENTO DEZ'
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-stone-500">Etapa padrão (opcional)</span>
                <Select
                  value={etapaPadrao}
                  onChange={(e) => setEtapaPadrao(typeof e === 'string' ? e : e?.target?.value || '')}
                >
                  <option value="">— nenhuma —</option>
                  {stages.map((s) => (
                    <option key={s.id} value={s.name}>
                      {s.name}
                    </option>
                  ))}
                </Select>
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={reset}>
                Voltar
              </Button>
              <Button onClick={runPreview} disabled={busy || !hasPhone}>
                Gerar prévia
              </Button>
            </div>
          </div>
        )}

        {step === 3 && preview && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-center">
                <p className="text-lg font-semibold text-emerald-300">{preview.matchedCount}</p>
                <p className="text-[11px] text-stone-400">Casaram</p>
              </div>
              <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 p-3 text-center">
                <p className="text-lg font-semibold text-sky-300">{preview.createdCount}</p>
                <p className="text-[11px] text-stone-400">Novos</p>
              </div>
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-center">
                <p className="text-lg font-semibold text-amber-300">{preview.invalidCount}</p>
                <p className="text-[11px] text-stone-400">Inválidos</p>
              </div>
              <div className="rounded-lg border border-stone-500/30 bg-stone-500/10 p-3 text-center">
                <p className="text-lg font-semibold text-stone-200">{preview.duplicateCount}</p>
                <p className="text-[11px] text-stone-400">Duplicados</p>
              </div>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <SampleTable title="Amostra casados" rows={preview.amostras?.matched} />
              <SampleTable title="Amostra novos" rows={preview.amostras?.created} />
              <SampleTable title="Amostra inválidos" rows={preview.amostras?.invalid} />
              <SampleTable title="Amostra duplicados" rows={preview.amostras?.duplicates} />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setStep(2)}>
                Ajustar
              </Button>
              <Button onClick={runConfirm} disabled={busy}>
                <CheckCircle2 className="h-4 w-4" /> Confirmar importação
              </Button>
            </div>
          </div>
        )}

        {step === 4 && result && (
          <div className="space-y-3">
            <div className="flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-200">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                Importação gravada. Lote <code className="text-xs">{result.batchId}</code>
                <p className="mt-1 text-xs text-emerald-200/80">
                  {result.matchedCount} casados · {result.createdCount} novos · {result.invalidCount} inválidos ·{' '}
                  {result.duplicateCount} duplicados
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => onDownloadReport(result.batchId)}>
                <Download className="h-4 w-4" /> Baixar relatório CSV
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => onUndo(result.batchId)}>
                <Undo2 className="h-4 w-4" /> Desfazer importação
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  reset()
                  onClose?.()
                }}
              >
                Fechar
              </Button>
            </div>
            <p className="flex items-center gap-1 text-[11px] text-stone-500">
              <AlertTriangle className="h-3 w-3" />
              Contatos novos ficam sem conversa; fluxos não disparam pela importação.
            </p>
          </div>
        )}
      </div>
    </Modal>
  )
}
