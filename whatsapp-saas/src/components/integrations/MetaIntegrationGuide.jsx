import { Modal } from '../common/Modal.jsx'
import { Fold } from './ui.jsx'

const B = ({ children }) => <b className="font-semibold text-ink">{children}</b>
const Code = ({ children }) => <code className="break-all rounded bg-s2 px-1 py-0.5 text-[13px] text-ink">{children}</code>
const Steps = ({ children }) => <ol className="list-decimal space-y-2 pl-5 marker:font-semibold marker:text-go">{children}</ol>

const EVENTS = [
  { quando: 'Contato novo', detalhe: 'Na primeira mensagem, uma vez por contato', site: 'ConversationStarted', whats: 'LeadSubmitted', regra: 'conversation_started', tipo: 'Contato' },
  { quando: 'Contato qualificado', detalhe: 'Ao pôr a tag QUALIFICADO, uma vez por contato', site: 'LeadQualified', whats: 'QualifiedLead', regra: 'qualified_lead', tipo: 'Lead' },
  { quando: 'Orçamento', detalhe: 'Ao salvar o primeiro orçamento, com o valor', site: 'Quote', whats: 'InitiateCheckout', regra: 'quote', tipo: 'Lead' },
  { quando: 'Venda', detalhe: 'Ao registrar a venda, com o valor', site: 'Purchase', whats: 'Purchase', regra: 'purchase', tipo: 'Compra' },
]
const CHECKLIST = [
  'O Pixel do site é o mesmo que está aqui.',
  'O site avisa a visita (PageView) e o clique no WhatsApp (Contact). Nunca Lead no botão.',
  'O Vesto está ligado e com a chave salva.',
  'O teste do passo 3 passou.',
  'As conversões personalizadas foram criadas na conta do WhatsApp ou no Pixel, conforme o anúncio.',
  'O Gerenciador de Eventos mostra avisos chegando pela API de Conversões.',
  'As colunas do funil estão no Gerenciador de Anúncios.',
]

/** "Como configurar": do anúncio até a venda aparecer no Gerenciador. */
export function MetaIntegrationGuide({ isOpen, onClose, pixelId, wabaId, wabaDatasetId, wabaDatasetError }) {
  const pixel = pixelId?.trim() || 'o seu Pixel'
  const waba = wabaId?.trim() || 'a sua conta'
  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Como configurar" size="lg">
      <div className="text-sm leading-[21px] text-ink2 max-lg:text-[15px]">
        <Fold title="Como funciona" defaultOpen>
          <Steps>
            <li>A pessoa vê o anúncio. Ele leva ao seu site ou direto ao WhatsApp.</li>
            <li>No site, o Pixel avisa a visita e o clique no botão do WhatsApp.</li>
            <li>Quando ela manda a primeira mensagem, o Vesto avisa a Meta que há um contato novo.</li>
            <li>Tag QUALIFICADO, orçamento e venda também são avisados.</li>
          </Steps>
        </Fold>
        <Fold title="O que o Vesto avisa sozinho" hint="Nomes que você vai ver na Meta">
          <div className="divide-y divide-line border-y border-line">
            {EVENTS.map((e) => (
              <div key={e.quando} className="py-3">
                <p><B>{e.quando}</B>. {e.detalhe}.</p>
                <p className="mt-1">No Pixel: <Code>{e.site}</Code> · Na conta do WhatsApp: <Code>{e.whats}</Code></p>
                <p className="mt-1">Categoria: <Code>{e.regra}</Code></p>
              </div>
            ))}
          </div>
          <p className="mt-3">Vai junto: telefone embaralhado, um código do contato e, quando o contato veio de anúncio, o código do clique. Todo aviso leva <Code>lead_event_source</Code> igual a Vesto.</p>
        </Fold>
        <Fold title="Anúncio que leva ao site">
          <Steps>
            <li>Em Página de vendas, escolha se o botão abre a conversa com um vendedor ou um grupo.</li>
            <li>Salve os endereços do site e os vendedores, ou o convite do grupo.</li>
            <li>Em Avançado, copie o prompt e cole na ferramenta que monta o site.</li>
            <li>No site, os botões usam <Code>data-vesto-whatsapp</Code> (vendedor) ou <Code>data-vesto-group</Code> (grupo).</li>
            <li>Use o Pixel <Code>{pixel}</Code> para visita e clique. Se preferir marcar o clique à mão: <Code>{"fbq('track', 'Contact');"}</Code></li>
          </Steps>
        </Fold>
        <Fold title="Anúncio que abre o WhatsApp">
          <p>Esses avisos vão para a <B>conta do WhatsApp</B>, não para o Pixel. Se Venda aparece no Gerenciador e Qualificado e Orçamento não, a conversão foi criada no lugar errado.</p>
          <div className="mt-3">
            <Steps>
              <li>No Gerenciador de Eventos, abra <B>Fontes de dados</B>.</li>
              <li>Escolha a conta do WhatsApp (<Code>{waba}</Code>), não o Pixel (<Code>{pixel}</Code>).</li>
              <li>Em <B>Conversões personalizadas</B>, crie Qualificado e Orçamento.</li>
              <li>No Gerenciador de Anúncios, em <B>Personalizar colunas</B>, procure pelo nome que você deu.</li>
            </Steps>
          </div>
          <p className="mt-3">
            {wabaDatasetId ? <>Conjunto de dados desta conta: <Code>{wabaDatasetId}</Code></> : wabaId?.trim() ? wabaDatasetError || 'Salve a chave e a conta do WhatsApp para o Vesto achar o conjunto de dados.' : 'Preencha a conta do WhatsApp no passo 2. Sem ela, os avisos desses anúncios não chegam certos.'}
          </p>
        </Fold>
        <Fold title="Criar cada conversão personalizada">
          <p>No Gerenciador de Eventos, em Conversões personalizadas, clique em Criar. Na regra, use <B>Parâmetro do evento</B>, <Code>content_category</Code>, contém, e o valor abaixo. Não filtre pelo nome do evento: ele muda entre o site e o WhatsApp.</p>
          <ul className="mt-3 divide-y divide-line border-y border-line">
            {EVENTS.map((e) => <li key={e.quando} className="py-2.5"><B>{e.quando}</B>: contém <Code>{e.regra}</Code>, categoria {e.tipo}.</li>)}
            <li className="py-2.5"><B>Clique no WhatsApp do site</B>: evento Entrar em contato (Contact), endereço contém o seu site, categoria Contato. Quem avisa é o site, não o Vesto.</li>
          </ul>
          <p className="mt-3">Total zero logo depois do teste é normal: aviso de teste não conta nas campanhas.</p>
        </Fold>
        <Fold title="Testar">
          <Steps>
            <li>No Gerenciador de Eventos, abra <B>Testar eventos</B>, canal <B>Offline</B>, e copie o código (TEST…).</li>
            <li>Cole em Configurar, Avançado, Código de teste, e salve.</li>
            <li>No passo 3, clique em Enviar teste.</li>
            <li>Confira em <B>Visão geral</B> se os avisos chegaram pela API de Conversões.</li>
            <li>Para o site, use o canal <B>Site</B>, abra a página e clique no botão do WhatsApp.</li>
          </Steps>
        </Fold>
        <Fold title="Colunas no Gerenciador de Anúncios">
          <ul className="list-disc space-y-2 pl-5">
            <li>Site: visita, clique, contato novo, qualificado, orçamento e venda.</li>
            <li>WhatsApp direto: Conversas por mensagem iniciadas e os avisos do Vesto.</li>
            <li>Não use a coluna Leads para medir orçamento.</li>
          </ul>
        </Fold>
        <Fold title="Antes de pôr a campanha no ar">
          <ul className="list-disc space-y-2 pl-5">{CHECKLIST.map((c) => <li key={c}>{c}</li>)}</ul>
        </Fold>
      </div>
    </Modal>
  )
}
