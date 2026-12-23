import { useToast } from '../../contexts/ToastContext.jsx'

export const nota = (n) => Number(n).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })

export function useCopy() {
  const toast = useToast()
  return async (text, done, missing) => {
    try {
      await navigator.clipboard.writeText(text)
      toast.success(missing ? 'Copiado. Ainda há espaços entre colchetes para preencher.' : done)
    } catch {
      toast.error('O navegador não deixou copiar. Selecione o texto e copie.')
    }
  }
}
