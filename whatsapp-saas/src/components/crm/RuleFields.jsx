// Campos novos das regras de passagem (Fase 3), usados pelo construtor de agentes e pelo SDR Vesto v2.
import { useState } from 'react'
import { Eye } from 'lucide-react'
import { Button } from '../common/Button.jsx'
import { Callout, ChipsInput, Field, Grid, ListEditor, NumberInput, SelectInput, Switch, TextArea, TextInput } from './agentsV2/ui.jsx'

const VARS = ['nome', 'telefone', 'loja', 'regra', 'motivo', 'resumo', 'etapa', 'frase_lead', 'link', 'quando']

const COLETAR = { ativo: false, chave: '', nome: '', opcoes: [], aviso: '', mensagemJaInformado: '' }
const LEMBRETES = { ativo: false, minutos: [15, 60], inicio: 8, fim: 23 }

/** Chave de dado: só letras minúsculas e _ (vira variável do aviso). */
const dataKey = (s) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 31)

const lines = (v) => (v || []).join('\n')
const fromLines = (s) => (s === '' ? [] : s.split('\n'))

/** naoDispara + condição prévia + dados. */
export function RuleConditionFields({ rule, patch, error = () => null }) {
  const cond = { tipo: 'nenhuma', valores: [], ...(rule.condicao || {}) }
  return (
    <>
      <Field label="O que NÃO dispara (um exemplo por linha)" hint="Ex.: quanto custa? · vou pensar · me explica melhor" error={error('naoDispara')}>
        <TextArea value={lines(rule.naoDispara)} onChange={(v) => patch({ naoDispara: fromLines(v) })} rows={3} />
      </Field>
      <Grid>
        <Field label="Só vale depois de" error={error('condicao.tipo')}>
          <SelectInput
            value={cond.tipo}
            onChange={(v) => patch({ condicao: { ...cond, tipo: v || 'nenhuma' } })}
            options={[
              { value: 'nenhuma', label: 'Sem condição' },
              { value: 'texto_enviado', label: 'Já termos enviado um texto (ex.: o preço)' },
              { value: 'tag', label: 'O contato ter uma tag' },
            ]}
          />
        </Field>
        {cond.tipo !== 'nenhuma' && (
          <Field
            label={cond.tipo === 'tag' ? 'Tags (uma por linha, basta uma)' : 'Textos (um por linha, basta um)'}
            hint={cond.tipo === 'tag' ? null : 'Ex.: 497. Acha "R$ 497", mas não "1.497". Conferido pelo sistema, não pela IA.'}
            error={error('condicao.valores')}
          >
            <TextArea value={lines(cond.valores)} onChange={(v) => patch({ condicao: { ...cond, valores: fromLines(v) } })} rows={2} />
          </Field>
        )}
      </Grid>
    </>
  )
}

/** Mensagem fora do horário, depois da passagem, dados, aviso próprio e lembretes. onPreview devolve a prévia. */
export function RuleActionFields({ rule, patch, error = () => null, onPreview, forHoras }) {
  const acao = rule.acao || {}
  const col = { ...COLETAR, ...(acao.coletar || {}) }
  const lem = { ...LEMBRETES, ...(acao.lembretes || {}) }
  const setAcao = (p) => patch({ acao: { ...acao, ...p } })
  const setCol = (p) => setAcao({ coletar: { ...col, ...p } })
  const setLem = (p) => setAcao({ lembretes: { ...lem, ...p } })
  const depois = col.ativo ? 'coletar' : acao.parar === false ? 'continuar' : 'parar'
  const vars = [...VARS, ...(rule.dados || []).map((d) => d.chave), ...(col.ativo ? [col.chave] : [])].filter(Boolean)
  const [preview, setPreview] = useState(null)
  const [busy, setBusy] = useState(false)
  const [previewError, setPreviewError] = useState('')

  const run = async () => {
    setBusy(true)
    setPreviewError('')
    try {
      setPreview(await onPreview(rule))
    } catch (err) {
      setPreview(null)
      setPreviewError(err?.response?.data?.message || 'Não foi possível gerar a prévia.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Field label="Mensagem ao lead fora do horário" hint={`Vazio = a mesma mensagem. ${forHoras} Pode usar {{quando}}.`} error={error('acao.mensagemForaHorario')}>
        <TextArea value={acao.mensagemForaHorario || ''} onChange={(v) => setAcao({ mensagemForaHorario: v })} rows={2} />
      </Field>

      <Field label="Depois de avisar, o agente" error={error('acao.coletar.ativo')}>
        <SelectInput
          value={depois}
          onChange={(v) => setAcao({ parar: v !== 'continuar', coletar: { ...col, ativo: v === 'coletar' } })}
          options={[
            { value: 'parar', label: 'Para de responder (uma pessoa assume)' },
            { value: 'continuar', label: 'Continua atendendo' },
            { value: 'coletar', label: 'Para, e só espera um dado do lead para repassar' },
          ]}
        />
      </Field>
      {depois === 'coletar' && (
        <div className="space-y-2 rounded-xl border border-brand-700 p-3">
          <p className="text-[11px] text-stone-500">A pergunta vai na mensagem ao lead (ex.: &quot;Fica melhor Pix ou cartão?&quot;). A resposta é repassada uma vez e o lead não recebe mais nada automático. Só texto: áudio não é lido aqui.</p>
          <Grid>
            <Field label="Dado que falta" error={error('acao.coletar.chave')} hint={col.chave ? `Variável: {{${col.chave}}}` : null}>
              <TextInput value={col.nome} onChange={(v) => setCol({ nome: v, chave: dataKey(v) })} placeholder="Pagamento" />
            </Field>
            <Field label="Respostas aceitas (uma por linha)" hint="Sinônimos com | : Cartão|crédito|débito. Vazio = aceita a próxima mensagem." error={error('acao.coletar.opcoes')}>
              <TextArea value={lines(col.opcoes)} onChange={(v) => setCol({ opcoes: fromLines(v) })} rows={2} />
            </Field>
          </Grid>
          <Field
            label="Mensagem se o lead já disse esse dado"
            hint={`Sai no lugar da pergunta, em qualquer horário. Vazio = a mesma mensagem, e a pergunta se repete.${col.chave ? ` Pode usar {{${col.chave}}}.` : ''}`}
            error={error('acao.coletar.mensagemJaInformado')}
          >
            <TextArea value={col.mensagemJaInformado || ''} onChange={(v) => setCol({ mensagemJaInformado: v })} rows={2} />
          </Field>
          <Field label="Aviso com o dado" hint="Vazio = texto padrão. Variáveis a mais: {{dado}} e {{valor}}." error={error('acao.coletar.aviso')}>
            <TextArea value={col.aviso} onChange={(v) => setCol({ aviso: v })} rows={2} mono />
          </Field>
        </div>
      )}

      <Field label="Outros dados para levar no aviso" hint="O agente preenche só se o lead disse. Ex.: Quando quer começar." error={error('dados')}>
        <ListEditor
          items={rule.dados || []}
          onChange={(v) => patch({ dados: v })}
          max={10}
          itemTitle={(d) => (d.chave ? `{{${d.chave}}}` : 'Novo dado')}
          newItem={{ chave: '', nome: '' }}
          addLabel="Dado"
          renderItem={(d, set, i) => (
            <Grid>
              <Field label="Nome">
                <TextInput value={d.nome} onChange={(v) => set({ nome: v, ...(!d.chave || d.chave === dataKey(d.nome) ? { chave: dataKey(v) } : {}) })} />
              </Field>
              <Field label="Variável" error={error(`dados.${i}.chave`)}>
                <TextInput value={d.chave} onChange={(v) => set({ chave: v })} />
              </Field>
            </Grid>
          )}
        />
      </Field>

      <Field label="Aviso ao responsável (próprio desta regra)" hint="Vazio = o modelo de sempre. Linha com todas as variáveis vazias não aparece." error={error('acao.aviso')}>
        <TextArea value={acao.aviso || ''} onChange={(v) => setAcao({ aviso: v })} rows={6} mono />
        <p className="mt-1 text-[11px] text-stone-500">Variáveis: {[...new Set(vars)].map((v) => `{{${v}}}`).join(' ')}</p>
      </Field>

      <Switch checked={lem.ativo} onChange={(v) => setLem({ ativo: v })} label="Lembrar o responsável até uma pessoa responder o lead" />
      {lem.ativo && (
        <Field label="Minutos depois do aviso" hint="Até 5. Ex.: 15 e 60." error={error('acao.lembretes.minutos')}>
          <ChipsInput
            value={(lem.minutos || []).map(String)}
            onChange={(v) => setLem({ minutos: v.map(Number).filter((n) => Number.isFinite(n) && n > 0) })}
            placeholder="minutos e Enter"
          />
        </Field>
      )}
      <Grid>
        <Field label="Lembretes a partir das" error={error('acao.lembretes.inicio')}>
          <NumberInput value={lem.inicio} onChange={(v) => setLem({ inicio: v })} min={0} max={24} suffix="h" />
        </Field>
        <Field label="Até as" hint="Fora disso o aviso sai na hora e os lembretes esperam abrir." error={error('acao.lembretes.fim')}>
          <NumberInput value={lem.fim} onChange={(v) => setLem({ fim: v })} min={0} max={24} suffix="h" />
        </Field>
      </Grid>

      <Button type="button" size="sm" variant="outline" onClick={run} disabled={busy}>
        <Eye className="h-4 w-4" /> {busy ? 'Gerando…' : 'Ver prévia'}
      </Button>
      {previewError && <Callout tone="error">{previewError}</Callout>}
      {preview && (
        <div className="space-y-2 rounded-xl border border-brand-700 bg-brand-950/60 p-3 text-xs text-stone-200">
          <PreviewBlock title="Ao lead (agora)" text={preview.mensagem || '(nada)'} />
          {preview.mensagemJaInformado && <PreviewBlock title="Ao lead, se ele já disse o dado" text={preview.mensagemJaInformado} />}
          <PreviewBlock title="Ao responsável" text={preview.aviso} />
          {preview.avisoColeta && <PreviewBlock title="Quando o dado chegar" text={preview.avisoColeta} />}
          {preview.lembretes?.length > 0 && <PreviewBlock title="Lembretes, se disparasse agora" text={preview.lembretes.join(' · ')} />}
          <p className="text-[11px] text-stone-500">Dados de exemplo. Nada é enviado.</p>
        </div>
      )}
    </>
  )
}

function PreviewBlock({ title, text }) {
  return (
    <div>
      <p className="text-[11px] font-medium text-stone-400">{title}</p>
      <pre className="whitespace-pre-wrap break-words font-sans">{text}</pre>
    </div>
  )
}
