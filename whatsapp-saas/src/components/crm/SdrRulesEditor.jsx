// Editor das regras de passagem do SDR Vesto v2 (campo "regras.passagem").
import { previewSdrRule } from '../../services/api.js'
import { ChipsInput, Field, Grid, ListEditor, Switch, TextArea, TextInput } from './agentsV2/ui.jsx'
import { RuleActionFields, RuleConditionFields } from './RuleFields.jsx'

const slug = (s) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40)

const novaRegra = (items) => ({
  key: `regra_${items.length + 1}`,
  ativo: true,
  nome: '',
  descricao: '',
  palavras: [],
  naoDispara: [],
  condicao: { tipo: 'nenhuma', valores: [] },
  dados: [],
  substitui: [],
  acao: {
    tags: [],
    etapaNome: '',
    mensagem: '',
    parar: true,
    mensagemForaHorario: '',
    aviso: '',
    coletar: { ativo: false, chave: '', nome: '', opcoes: [], aviso: '', mensagemJaInformado: '' },
    lembretes: { ativo: false, minutos: [15, 60], inicio: 8, fim: 23 },
  },
})

export function SdrRulesEditor({ value, onChange, stages = [] }) {
  return (
    <ListEditor
      items={Array.isArray(value) ? value : []}
      onChange={onChange}
      collapsible
      max={15}
      addLabel="Regra"
      newItem={novaRegra}
      itemTitle={(r) => `${r.ativo === false ? '⏸ ' : ''}${r.nome || r.key}`}
      renderItem={(r, patch) => {
        const acao = r.acao || {}
        const setAcao = (p) => patch({ acao: { ...acao, ...p } })
        return (
          <>
            <Switch checked={r.ativo !== false} onChange={(v) => patch({ ativo: v })} label="Ligada" />
            <Field label="Nome">
              <TextInput value={r.nome} onChange={(v) => patch({ nome: v, ...(/^regra_\d+$/.test(r.key) || r.key === slug(r.nome) ? { key: slug(v) || r.key } : {}) })} placeholder="Aceitou comprar" />
            </Field>
            <Field label="O que dispara (descrição para o SDR)">
              <TextArea value={r.descricao} onChange={(v) => patch({ descricao: v })} rows={2} />
            </Field>
            <Field label="Frases de apoio">
              <ChipsInput value={r.palavras || []} onChange={(v) => patch({ palavras: v })} />
            </Field>
            <RuleConditionFields rule={r} patch={patch} />
            <Switch
              checked={(r.substitui || []).includes('interesse_consultoria')}
              onChange={(v) => patch({ substitui: v ? ['interesse_consultoria'] : [] })}
              label="Entra no lugar da passagem fixa da consultoria"
            />
            <Field label="Mensagem ao lead" hint="Vazio = o SDR não escreve nada ao acionar.">
              <TextArea value={acao.mensagem || ''} onChange={(v) => setAcao({ mensagem: v })} rows={2} />
            </Field>
            <Grid>
              <Field label="Aplicar tags" hint="Ao parar, ATENDIMENTO HUMANO entra sozinha.">
                <ChipsInput value={acao.tags || []} onChange={(v) => setAcao({ tags: v })} />
              </Field>
              <Field
                label="Mover para a etapa"
                hint="Nome igual ao do funil. Vazio = não muda."
                error={acao.etapaNome && stages.length && !stages.some((s) => s.toLowerCase() === acao.etapaNome.trim().toLowerCase()) ? 'Essa etapa não existe no funil: o lead não vai mudar de etapa.' : null}
              >
                <input
                  list="sdr-etapas"
                  value={acao.etapaNome || ''}
                  onChange={(e) => setAcao({ etapaNome: e.target.value })}
                  className="w-full rounded-xl border border-brand-700 bg-brand-900/60 px-3 py-2 text-sm text-stone-100 outline-none focus:border-accent-500/60"
                />
                <datalist id="sdr-etapas">
                  {stages.map((s) => (
                    <option key={s} value={s} />
                  ))}
                </datalist>
              </Field>
            </Grid>
            <RuleActionFields rule={r} patch={patch} onPreview={async (rule) => (await previewSdrRule(rule)).data} forHoras="Usa o horário dos lembretes abaixo." />
          </>
        )
      }}
    />
  )
}

/** Texto de leitura, para comparar versões. */
export function rulesAsText(rules) {
  return (Array.isArray(rules) ? rules : [])
    .map((r) => {
      const a = r.acao || {}
      const c = r.condicao || {}
      return [
        `■ ${r.nome || r.key}${r.ativo === false ? ' (desligada)' : ''}`,
        `dispara: ${r.descricao}`,
        r.palavras?.length && `frases: ${r.palavras.join(' · ')}`,
        r.naoDispara?.length && `não dispara: ${r.naoDispara.join(' · ')}`,
        c.tipo && c.tipo !== 'nenhuma' && `só depois de ${c.tipo === 'tag' ? 'ter a tag' : 'termos enviado'}: ${(c.valores || []).join(' ou ')}`,
        r.substitui?.length && 'entra no lugar da passagem fixa da consultoria',
        `mensagem ao lead: ${a.mensagem || '(nenhuma)'}`,
        a.mensagemForaHorario && `fora do horário: ${a.mensagemForaHorario}`,
        a.tags?.length && `tags: ${a.tags.join(', ')}`,
        a.etapaNome && `etapa: ${a.etapaNome}`,
        `depois: ${a.coletar?.ativo ? `para e espera "${a.coletar.nome || a.coletar.chave}" (${(a.coletar.opcoes || []).join(' / ') || 'qualquer resposta'})` : a.parar === false ? 'continua atendendo' : 'para'}`,
        a.coletar?.ativo && a.coletar.mensagemJaInformado && `mensagem se já disse: ${a.coletar.mensagemJaInformado}`,
        a.coletar?.ativo && a.coletar.aviso && `aviso do dado:\n${a.coletar.aviso}`,
        r.dados?.length && `dados: ${r.dados.map((d) => d.nome || d.chave).join(', ')}`,
        `lembretes: ${a.lembretes?.ativo ? `${(a.lembretes.minutos || []).join(' e ')} min` : 'não'} · horário ${a.lembretes?.inicio ?? 8}h às ${a.lembretes?.fim ?? 23}h`,
        a.aviso && `aviso ao responsável:\n${a.aviso}`,
      ]
        .filter(Boolean)
        .join('\n')
    })
    .join('\n\n')
}
