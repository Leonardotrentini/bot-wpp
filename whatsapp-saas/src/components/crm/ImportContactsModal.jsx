import { useMemo, useState } from 'react'
import * as XLSX from 'xlsx'
import { Download, Undo2, Upload } from 'lucide-react'
import { ConfirmModal, Modal } from '../common/Modal.jsx'
import { Button, IconButton } from '../common/Button.jsx'
import { Input } from '../common/Input.jsx'
import { FieldLabel } from '../common/Field.jsx'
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
  { value: '', label: 'Não importar' },
  { value: 'telefone', label: 'Telefone (obrigatório)' },
  { value: 'nome', label: 'Nome' },
  { value: 'tags', label: 'Tags' },
  { value: 'etapa', label: 'Etapa' },
  { value: 'origem', label: 'Origem' },
  { value: 'observacao', label: 'Observação' },
  { value: 'extra', label: 'Outro dado' },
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
    reader.onerror = () => reject(new Error('Não deu para ler o arquivo.'))
    reader.onload = () => {
      try {
        const data = new Uint8Array(reader.result)
        const wb = XLSX.read(data, { type: 'array' })
        const sheet = wb.Sheets[wb.SheetNames[0]]
        const aoa = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' })
        if (!aoa.length) return reject(new Error('A planilha está vazia.'))
        const headers = (aoa[0] || []).map((h, i) => String(h || `coluna_${i + 1}`).trim() || `coluna_${i + 1}`)
        const rows = aoa.slice(1).filter((r) => (r || []).some((c) => String(c || '').trim()))
        if (rows.length > 10000) return reject(new Error('A planilha pode ter até 10 mil linhas.'))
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

const plural = (n, one, many) => `${Number(n || 0).toLocaleString('pt-BR')} ${n === 1 ? one : many}`
const STEPS = ['Arquivo', 'Colunas', 'Conferir', 'Pronto']
const STATUS = { committed: 'Concluída', undone: 'Desfeita', pending: 'Em andamento', failed: 'Não terminou' }

function Sample({ title, rows }) {
  if (!rows?.length) return null
  return (
    <div>
      <p className="mb-1 text-sm font-semibold text-ink">{title}</p>
      <ul className="vg-scrollbar max-h-40 overflow-auto text-sm text-ink2">
        {rows.map((r) => (
          <li key={`${r.lineNumber}-${r.telefone}`} className="flex gap-2 border-b border-line py-1.5 last:border-0">
            <span className="v-num shrink-0 text-ink3">Linha {r.lineNumber}</span>
            <span className="min-w-0 truncate">{[r.nome || r.contactName || r.erro, r.telefone].filter(Boolean).join(', ') || 'Sem dados'}</span>
          </li>
        ))}
      </ul>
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
  const [undoId, setUndoId] = useState(null)
  const [batchesState, setBatchesState] = useState('idle')

  const mappedRows = useMemo(
    () => buildMappedRows(headers, rawRows, mapping, extraKeys),
    [headers, rawRows, mapping, extraKeys],
  )

  const hasPhone = Object.values(mapping).includes('telefone')

  async function loadBatches() {
    try {
      const { data } = await listCrmImportBatches({ limit: 20 })
      setBatches(data?.importacoes || [])
      setBatchesState('ready')
    } catch {
      setBatchesState('error')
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
    } catch (err) {
      toast.error(err?.message || 'Não deu para ler a planilha.')
    } finally {
      setBusy(false)
      e.target.value = ''
    }
  }

  async function runPreview() {
    if (!hasPhone) return toast.error('Diga qual coluna é o telefone.')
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
      toast.error(err?.response?.data?.message || 'Não deu para conferir a lista.')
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
      toast.success('Lista importada.')
      onDone?.()
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Não deu para importar.')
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
      a.download = `importacao-${batchId}.csv`
      a.click()
      URL.revokeObjectURL(url)
    } catch {
      toast.error('Não deu para baixar o relatório.')
    }
  }

  async function onUndo(batchId) {
    setBusy(true)
    try {
      const { data } = await undoCrmImportBatch(batchId)
      toast.success(
        `Importação desfeita: ${plural(data.contactsDeleted || 0, 'contato apagado', 'contatos apagados')} e ${plural(data.tagsRemoved || 0, 'tag tirada', 'tags tiradas')}.`,
      )
      setUndoId(null)
      if (step === 4) reset()
      await loadBatches()
      onDone?.()
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Não deu para desfazer.')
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

  const close = () => {
    reset()
    onClose?.()
  }
  const footer =
    step === 2 ? (
      <>
        <Button variant="ghost" onClick={reset}>
          Voltar
        </Button>
        <Button onClick={runPreview} disabled={!hasPhone} loading={busy}>
          {busy ? 'Conferindo' : 'Conferir lista'}
        </Button>
      </>
    ) : step === 3 ? (
      <>
        <Button variant="ghost" onClick={() => setStep(2)} disabled={busy}>
          Voltar
        </Button>
        <Button onClick={runConfirm} loading={busy}>
          {busy ? 'Importando' : `Importar ${plural((preview?.matchedCount || 0) + (preview?.createdCount || 0), 'contato', 'contatos')}`}
        </Button>
      </>
    ) : step === 4 ? (
      <Button onClick={close}>Fechar</Button>
    ) : null

  return (
    <>
      <Modal isOpen={isOpen} onClose={close} title="Importar lista" size="lg" footer={footer} dismissible={!busy}>
        <ol className="mb-5 flex gap-1.5" aria-label="Passos">
          {STEPS.map((name, i) => (
            <li key={name} className="flex-1" aria-current={step === i + 1 ? 'step' : undefined}>
              <i className={`block h-[3px] ${step >= i + 1 ? 'bg-go' : 'bg-track'}`} style={{ transform: 'skewX(-35deg)' }} />
              <span className={`mt-1.5 block text-xs ${step === i + 1 ? 'font-semibold text-ink' : 'text-ink3'}`}>{name}</span>
            </li>
          ))}
        </ol>

        {step === 1 ? (
          <div className="space-y-4">
            <label className="flex min-h-36 cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-field px-4 text-center transition-colors focus-within:border-go hover:border-go">
              <Upload size={24} strokeWidth={1.6} className="text-ink2" aria-hidden />
              <span className="text-sm font-semibold text-ink">{busy ? 'Lendo a planilha' : 'Escolher planilha'}</span>
              <span className="text-xs text-ink3">Excel ou CSV, até 10 mil linhas</span>
              <input type="file" accept=".csv,.xlsx,.xls" className="sr-only" onChange={onPickFile} disabled={busy} />
            </label>
            <p className="text-sm text-ink2">Quem já está nos contatos é achado pelo telefone e não se repete. Importar não manda mensagem para ninguém.</p>
            {batchesState === 'idle' ? (
              <Button size="sm" variant="ghost" onClick={loadBatches} className="-ml-3">
                Ver importações recentes
              </Button>
            ) : batchesState === 'error' ? (
              <p className="text-sm text-ink2">
                Não deu para carregar as importações.{' '}
                <button type="button" onClick={loadBatches} className="min-h-9 font-semibold text-go underline underline-offset-2">
                  Tentar de novo
                </button>
              </p>
            ) : (
              <div>
                <p className="text-sm font-semibold text-ink">Importações recentes</p>
                {batches.length ? null : <p className="mt-1 text-sm text-ink2">Nenhuma ainda.</p>}
                <ul>
                  {batches.map((b) => (
                    <li key={b.id} className="flex items-center gap-2 border-b border-line py-2.5 last:border-0">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-ink">{b.fileName || 'Lista sem nome'}</p>
                        <p className="text-xs text-ink3">
                          {STATUS[b.status] || 'Concluída'}, {plural(b.createdCount, 'novo', 'novos')}, {plural(b.matchedCount, 'já existia', 'já existiam')}, {new Date(b.createdAt).toLocaleDateString('pt-BR')}
                        </p>
                      </div>
                      <IconButton icon={Download} label="Baixar relatório" onClick={() => onDownloadReport(b.id)} />
                      {b.status === 'committed' ? <IconButton icon={Undo2} label="Desfazer importação" disabled={busy} onClick={() => setUndoId(b.id)} /> : null}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        ) : null}

        {step === 2 ? (
          <div className="space-y-5">
            <p className="text-sm text-ink2">
              <span className="font-medium text-ink">{fileName}</span>, {plural(rawRows.length, 'linha', 'linhas')}. Diga o que é cada coluna.
            </p>
            <ul className="space-y-3">
              {headers.map((h) => (
                <li key={h} className="grid items-center gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
                  <span className="truncate text-sm font-medium text-ink" title={h}>
                    {h}
                  </span>
                  <div className="space-y-2">
                    <Select aria-label={`O que é a coluna ${h}`} value={mapping[h] || ''} onChange={(e) => setMapping((prev) => ({ ...prev, [h]: typeof e === 'string' ? e : e?.target?.value }))}>
                      {FIELD_OPTIONS.map((o) => (
                        <option key={o.value || 'ignore'} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </Select>
                    {mapping[h] === 'extra' ? <Input aria-label={`Nome do dado da coluna ${h}`} value={extraKeys[h] ?? h} onChange={(e) => setExtraKeys((prev) => ({ ...prev, [h]: e.target.value }))} placeholder="Nome deste dado" /> : null}
                  </div>
                </li>
              ))}
            </ul>
            {hasPhone ? null : <p className="text-sm text-err">Escolha qual coluna é o telefone para continuar.</p>}
            <div className="grid gap-4 border-t border-line pt-4 sm:grid-cols-2">
              <Input label="Tag para todos (opcional)" value={tagLote} onChange={(e) => setTagLote(e.target.value)} placeholder="Feira de dezembro" />
              <div>
                <FieldLabel hint="opcional">Etapa</FieldLabel>
                <Select aria-label="Etapa para quem não tem" value={etapaPadrao} onChange={(e) => setEtapaPadrao(typeof e === 'string' ? e : e?.target?.value || '')}>
                  <option value="">Nenhuma</option>
                  {stages.map((s) => (
                    <option key={s.id} value={s.name}>
                      {s.name}
                    </option>
                  ))}
                </Select>
              </div>
            </div>
          </div>
        ) : null}

        {step === 3 && preview ? (
          <div className="space-y-5">
            <dl className="grid grid-cols-2 gap-y-4 sm:grid-cols-4">
              {[
                ['Novos', preview.createdCount],
                ['Já existem', preview.matchedCount],
                ['Repetidos', preview.duplicateCount],
                ['Com erro', preview.invalidCount],
              ].map(([k, v]) => (
                <div key={k}>
                  <dt className="text-sm text-ink2">{k}</dt>
                  <dd className="v-title v-num text-2xl leading-8">{Number(v || 0).toLocaleString('pt-BR')}</dd>
                </div>
              ))}
            </dl>
            <Sample title="Com erro, não entram" rows={preview.amostras?.invalid} />
            <Sample title="Novos" rows={preview.amostras?.created} />
            <Sample title="Já existem" rows={preview.amostras?.matched} />
            <Sample title="Repetidos na planilha" rows={preview.amostras?.duplicates} />
          </div>
        ) : null}

        {step === 4 && result ? (
          <div className="space-y-4">
            <p className="text-base font-semibold text-ink">Lista importada.</p>
            <p className="text-sm text-ink2">
              {plural(result.createdCount, 'contato novo', 'contatos novos')}, {plural(result.matchedCount, 'já existia', 'já existiam')}, {plural(result.duplicateCount, 'repetido', 'repetidos')} e {plural(result.invalidCount, 'com erro', 'com erro')}. Quem é novo aparece em Conversas depois da primeira mensagem.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" onClick={() => onDownloadReport(result.batchId)}>
                <Download size={18} strokeWidth={1.6} aria-hidden /> Baixar relatório
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setUndoId(result.batchId)}>
                <Undo2 size={18} strokeWidth={1.6} aria-hidden /> Desfazer importação
              </Button>
            </div>
          </div>
        ) : null}
      </Modal>
      <ConfirmModal
        isOpen={Boolean(undoId)}
        onClose={() => setUndoId(null)}
        onConfirm={() => onUndo(undoId)}
        loading={busy}
        loadingLabel="Desfazendo"
        title="Desfazer importação"
        message="Os contatos criados por esta lista são apagados, e as tags que ela colocou saem. Isso não tem volta."
        confirmLabel="Desfazer importação"
      />
    </>
  )
}
