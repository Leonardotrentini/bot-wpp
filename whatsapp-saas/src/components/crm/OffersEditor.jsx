// Editor das ofertas com roteiro (Fase 4), usado pelo construtor de agentes e pelo SDR Vesto v2.
import { Callout, Field, Grid, ListEditor, NumberInput, SelectInput, Switch, TextArea, TextInput } from './agentsV2/ui.jsx'

const ESTADOS = { desligada: 'Desligada', teste: 'Só testes', ligada: 'Ligada' }
const VARS_HINT = 'Use {{preco}} e {{parcelas}} para o valor sair sempre igual ao dos campos acima.'

const slug = (s) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40)

const lines = (v) => (Array.isArray(v) ? v : []).join('\n')
const fromLines = (s) => (s === '' ? [] : s.split('\n'))

/** Chave que ainda não existe na lista. */
function chaveLivre(items, base) {
  const usadas = new Set(items.map((o) => o.key))
  let k = base
  for (let n = 2; usadas.has(k); n += 1) k = `${base}_${n}`
  return k
}

const novaOferta = (items) => ({
  key: chaveLivre(items, 'oferta_1'),
  nome: '',
  estado: 'desligada',
  paraQuem: '',
  preco: null,
  parcelas: 1,
  inclui: [],
  etapas: [{ nome: '', objetivo: '', texto: '', pergunta: '', avancar: '' }],
  precoAntes: '',
  faq: [],
  objecoes: [],
  nuncaPrometer: [],
  regra: '',
  substitui: [],
})

/**
 * rules = regras de passagem [{ key, nome, ativo }]. error(path) com path "0.preco".
 * modelo = oferta pronta para "criar a partir da consultoria atual" (só no SDR, junto com a troca do texto fixo).
 */
export function OffersEditor({ value, onChange, rules = [], error = () => null, modelo = null }) {
  const items = Array.isArray(value) ? value : []
  const temModelo = modelo && items.some((o) => (o.substitui || []).includes('downsell'))
  return (
    <div className="space-y-3">
      {modelo && !temModelo && (
        <button
          type="button"
          onClick={() => onChange([...items, { ...modelo, key: chaveLivre(items, modelo.key) }])}
          className="rounded-lg border border-accent-500/40 px-3 py-1.5 text-xs text-accent-300 hover:bg-accent-500/10"
        >
          Criar a partir da consultoria atual
        </button>
      )}
      <ListEditor
        items={items}
        onChange={onChange}
        collapsible
        max={10}
        addLabel="Oferta"
        newItem={novaOferta}
        itemTitle={(o) => `${o.estado === 'ligada' ? '' : '⏸ '}${o.nome || o.key} · ${ESTADOS[o.estado] || o.estado}`}
        renderItem={(o, patch, i) => {
          const err = (p) => error(`${i}.${p}`)
          const regra = rules.find((r) => r.key === o.regra)
          const noAr = o.estado !== 'desligada'
          return (
            <>
              <Grid>
                <Field label="Nome da oferta" error={err('nome') || err('key')}>
                  <TextInput
                    value={o.nome}
                    onChange={(v) => patch({ nome: v, ...(/^oferta_\d+(_\d+)?$/.test(o.key) || o.key === slug(o.nome) ? { key: chaveLivre(items.filter((_, j) => j !== i), slug(v) || 'oferta_1') } : {}) })}
                    placeholder="Consultoria"
                  />
                </Field>
                <Field label="Estado" hint="Só testes: aparece no Testar, nunca para um lead." error={err('estado')}>
                  <SelectInput value={o.estado} onChange={(v) => patch({ estado: v || 'desligada' })} options={Object.entries(ESTADOS).map(([k, label]) => ({ value: k, label }))} />
                </Field>
              </Grid>
              <Field label="Para quem é" error={err('paraQuem')}>
                <TextArea value={o.paraQuem} onChange={(v) => patch({ paraQuem: v })} rows={2} placeholder="Ex.: fatura menos de R$15 mil por mês ou achou o plano caro" />
              </Field>
              <Grid>
                <Field label="Preço (R$)" hint="Vazio = o agente não diz valor." error={err('preco')}>
                  <NumberInput value={o.preco} onChange={(v) => patch({ preco: v })} min={0} step={0.01} />
                </Field>
                <Field label="Parcelas (até)" hint="1 = só à vista." error={err('parcelas')}>
                  <NumberInput value={o.parcelas} onChange={(v) => patch({ parcelas: v })} min={1} max={36} suffix="x" />
                </Field>
              </Grid>
              <Field label="O que inclui (um por linha)" error={err('inclui')}>
                <TextArea value={lines(o.inclui)} onChange={(v) => patch({ inclui: fromLines(v) })} rows={3} />
              </Field>

              <Field label="Roteiro" hint={`O agente segue a ordem, uma etapa por resposta. ${VARS_HINT}`} error={err('etapas')}>
                <ListEditor
                  items={o.etapas || []}
                  onChange={(v) => patch({ etapas: v })}
                  sortable
                  max={8}
                  addLabel="Etapa"
                  newItem={{ nome: '', objetivo: '', texto: '', pergunta: '', avancar: '' }}
                  itemTitle={(e, j) => `${j + 1}. ${e.nome || 'Etapa'}`}
                  renderItem={(e, patchE, j) => {
                    const errE = (p) => err(`etapas.${j}.${p}`)
                    return (
                      <>
                        <Grid>
                          <Field label="Nome" error={errE('nome')}>
                            <TextInput value={e.nome} onChange={(v) => patchE({ nome: v })} placeholder="Porquê" />
                          </Field>
                          <Field label="Objetivo" error={errE('objetivo')}>
                            <TextInput value={e.objetivo} onChange={(v) => patchE({ objetivo: v })} placeholder="O que esta etapa precisa conseguir" />
                          </Field>
                        </Grid>
                        <Field label="Texto-base" error={errE('texto')}>
                          <TextArea value={e.texto} onChange={(v) => patchE({ texto: v })} rows={3} />
                        </Field>
                        <Grid>
                          <Field label="Pergunta final" error={errE('pergunta')}>
                            <TextInput value={e.pergunta} onChange={(v) => patchE({ pergunta: v })} placeholder="Faz sentido pra você?" />
                          </Field>
                          <Field label="Quando avançar" error={errE('avancar')}>
                            <TextInput value={e.avancar} onChange={(v) => patchE({ avancar: v })} placeholder="O lead disser que quer saber mais" />
                          </Field>
                        </Grid>
                      </>
                    )
                  }}
                />
              </Field>
              <Field label="Se o lead perguntar o preço antes" error={err('precoAntes')}>
                <TextArea value={o.precoAntes} onChange={(v) => patch({ precoAntes: v })} rows={2} placeholder="Explique como funciona em poucas linhas e já diga o preço na mesma resposta." />
              </Field>

              <Field label="Perguntas frequentes">
                <ListEditor
                  items={o.faq || []}
                  onChange={(v) => patch({ faq: v })}
                  max={30}
                  addLabel="Pergunta"
                  newItem={{ pergunta: '', resposta: '' }}
                  itemTitle={(f) => f.pergunta || 'Pergunta'}
                  renderItem={(f, patchF, j) => (
                    <Grid>
                      <Field label="Pergunta" error={err(`faq.${j}.pergunta`)}>
                        <TextInput value={f.pergunta} onChange={(v) => patchF({ pergunta: v })} />
                      </Field>
                      <Field label="Resposta" error={err(`faq.${j}.resposta`)}>
                        <TextArea value={f.resposta} onChange={(v) => patchF({ resposta: v })} rows={2} />
                      </Field>
                    </Grid>
                  )}
                />
              </Field>
              <Field label="Objeções">
                <ListEditor
                  items={o.objecoes || []}
                  onChange={(v) => patch({ objecoes: v })}
                  max={30}
                  addLabel="Objeção"
                  newItem={{ objecao: '', resposta: '' }}
                  itemTitle={(x) => x.objecao || 'Objeção'}
                  renderItem={(x, patchX, j) => (
                    <Grid>
                      <Field label="O lead diz" error={err(`objecoes.${j}.objecao`)}>
                        <TextInput value={x.objecao} onChange={(v) => patchX({ objecao: v })} />
                      </Field>
                      <Field label="Como responder" error={err(`objecoes.${j}.resposta`)}>
                        <TextArea value={x.resposta} onChange={(v) => patchX({ resposta: v })} rows={2} />
                      </Field>
                    </Grid>
                  )}
                />
              </Field>
              <Field label="O que nunca prometer (um por linha)" error={err('nuncaPrometer')}>
                <TextArea value={lines(o.nuncaPrometer)} onChange={(v) => patch({ nuncaPrometer: fromLines(v) })} rows={2} />
              </Field>

              <Field
                label="Quando o lead aceitar, acionar a regra"
                hint="As regras ficam em “Quando chamar uma pessoa”. Com preço definido, a regra só vale depois que ele foi enviado ao lead."
                error={err('regra') || (noAr && !o.regra ? 'Escolha a regra: sem ela, ninguém é avisado quando o lead comprar.' : null)}
              >
                <SelectInput
                  value={o.regra}
                  onChange={(v) => patch({ regra: v || '' })}
                  placeholder="Nenhuma"
                  options={[
                    ...rules.map((r) => ({ value: r.key, label: `${r.nome || r.key}${r.ativo === false ? ' (desligada)' : ''}` })),
                    ...(o.regra && !regra ? [{ value: o.regra, label: `${o.regra} (não existe)` }] : []),
                  ]}
                />
              </Field>
              {modelo && (
                <Switch
                  checked={(o.substitui || []).includes('downsell')}
                  onChange={(v) => patch({ substitui: v ? ['downsell'] : [] })}
                  label="Entra no lugar do texto fixo da consultoria"
                />
              )}
              {o.estado !== 'ligada' && o.regra && (
                <Callout>Enquanto esta oferta não estiver ligada, a regra “{regra?.nome || o.regra}” também não vale para os leads.</Callout>
              )}
            </>
          )
        }}
      />
    </div>
  )
}

/** Texto de leitura, para comparar versões. */
export function offersAsText(offers) {
  return (Array.isArray(offers) ? offers : [])
    .map((o) =>
      [
        `■ ${o.nome || o.key} (${(ESTADOS[o.estado] || o.estado || '').toLowerCase()})`,
        `para quem: ${o.paraQuem || '—'}`,
        `preço: ${o.preco ? `R$ ${Number(o.preco).toLocaleString('pt-BR')}${o.parcelas > 1 ? ` em até ${o.parcelas}x` : ' à vista'}` : 'não definido'}`,
        o.inclui?.length && `inclui: ${o.inclui.join(' · ')}`,
        ...(o.etapas || []).flatMap((e, i) => [
          `etapa ${i + 1}: ${e.nome || '—'}${e.objetivo ? ` · objetivo: ${e.objetivo}` : ''}`,
          e.texto && `  texto: ${e.texto}`,
          e.pergunta && `  pergunta: ${e.pergunta}`,
          e.avancar && `  avança quando: ${e.avancar}`,
        ]),
        o.precoAntes && `preço antes da hora: ${o.precoAntes}`,
        ...(o.faq || []).map((f) => `pergunta: ${f.pergunta} → ${f.resposta || '(sem resposta)'}`),
        ...(o.objecoes || []).map((x) => `objeção: ${x.objecao} → ${x.resposta || '(sem resposta)'}`),
        o.nuncaPrometer?.length && `nunca prometer: ${o.nuncaPrometer.join(' · ')}`,
        `regra do aceite: ${o.regra || '(nenhuma)'}`,
        o.substitui?.includes('downsell') && 'entra no lugar do texto fixo da consultoria',
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n\n')
}
