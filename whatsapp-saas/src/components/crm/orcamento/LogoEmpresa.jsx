import { useState } from 'react'
import { ImagePlus } from 'lucide-react'
import { Spinner } from '../../common/Spinner.jsx'
import { useToast } from '../../../contexts/ToastContext.jsx'
import { saveOrcamentoConfig } from '../../../services/api.js'
import { imagemParaDataUrl } from '../../../lib/orcamento.js'

/** Logo da empresa no topo do orçamento. Salva na hora e vale para todos os orçamentos. */
export function LogoEmpresa({ config, podeEditar, onConfig }) {
  const toast = useToast()
  const [salvando, setSalvando] = useState(false)

  const escolher = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setSalvando(true)
    try {
      const logo = await imagemParaDataUrl(file, { max: 700, formato: 'png' })
      const { data } = await saveOrcamentoConfig({ ...config, logo })
      onConfig(data.config)
      toast.success('Logo salva. Ela sai em todos os orçamentos.')
    } catch (err) {
      toast.error(err?.response?.data?.message || err.message || 'Não deu para salvar a logo.')
    } finally {
      setSalvando(false)
    }
  }

  const quadro = 'grid h-20 w-40 shrink-0 place-items-center overflow-hidden rounded-lg border'
  const marca = salvando ? (
    <Spinner />
  ) : config.logo ? (
    <img src={config.logo} alt="Logo da empresa" className="max-h-16 max-w-36 object-contain" />
  ) : (
    <ImagePlus size={22} strokeWidth={1.6} aria-hidden />
  )
  const fundo = config.logo ? 'border-line bg-[#fff]' : 'border-dashed border-field text-ink3'

  if (!podeEditar) {
    return config.logo ? (
      <div className={`${quadro} ${fundo}`}>{marca}</div>
    ) : (
      <p className="text-sm text-ink2">Sem logo. Só o dono da empresa pode adicionar.</p>
    )
  }
  return (
    <label className={`flex items-center gap-4 ${salvando ? 'pointer-events-none' : 'cursor-pointer'}`}>
      <input type="file" accept="image/*" className="peer sr-only" onChange={escolher} disabled={salvando} />
      <span className={`${quadro} ${fundo} peer-focus-visible:border-go`}>{marca}</span>
      <span className="min-w-0 text-sm">
        <span className="block font-semibold text-go">{config.logo ? 'Trocar logo' : 'Adicionar logo'}</span>
        <span className="block text-ink2">
          {config.logo ? 'Sai no topo de todos os orçamentos.' : 'Sai no topo do PDF. O papel é branco: prefira a versão escura.'}
        </span>
      </span>
    </label>
  )
}
