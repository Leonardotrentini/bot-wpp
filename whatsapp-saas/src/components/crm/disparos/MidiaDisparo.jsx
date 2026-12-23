import { useEffect, useRef, useState } from 'react'
import { ImagePlus, Loader2, Trash2 } from 'lucide-react'
import { Button } from '../../common/Button.jsx'
import { getDisparoMidia } from '../../../services/api.js'
import { arquivoParaMidia } from '../../../lib/disparo.js'

/** URL temporária da foto ou do vídeo de um disparo já criado. */
export function useMidiaDoDisparo(id) {
  const [url, setUrl] = useState(null)
  useEffect(() => {
    if (!id) return undefined
    let fora = false
    let atual = null
    getDisparoMidia(id)
      .then(({ data }) => {
        if (fora) return
        atual = URL.createObjectURL(data)
        setUrl(atual)
      })
      .catch(() => {})
    return () => {
      fora = true
      if (atual) URL.revokeObjectURL(atual)
      setUrl(null)
    }
  }, [id])
  return url
}

export function VerMidia({ tipo, url, className = '' }) {
  if (!url) return <div className={`animate-pulse rounded-lg bg-brand-800 ${className || 'h-40 w-40'}`} />
  return tipo === 'video' ? (
    <video src={url} controls className={`rounded-lg bg-black ${className}`} />
  ) : (
    <img src={url} alt="Foto do disparo" className={`rounded-lg object-contain ${className}`} />
  )
}

export function MidiaDisparo({ midia, url, onMudar, limites, toast }) {
  const campo = useRef(null)
  const [lendo, setLendo] = useState(false)
  const escolher = async (file) => {
    if (!file) return
    setLendo(true)
    try {
      onMudar(await arquivoParaMidia(file, limites))
    } catch (err) {
      toast.error(err.message)
    } finally {
      setLendo(false)
      if (campo.current) campo.current.value = ''
    }
  }
  return (
    <div>
      <input ref={campo} type="file" accept="image/*,video/mp4,video/quicktime" className="hidden" aria-label="Escolher foto ou vídeo" onChange={(e) => escolher(e.target.files?.[0])} />
      {midia ? (
        <div className="flex flex-wrap items-end gap-3">
          <VerMidia tipo={midia.tipo} url={url} className="max-h-44 max-w-full" />
          <div className="flex gap-2">
            <Button size="sm" variant="outline" disabled={lendo} onClick={() => campo.current?.click()}>
              Trocar
            </Button>
            <Button size="sm" variant="ghost" onClick={() => onMudar(null)}>
              <Trash2 className="h-4 w-4" /> Remover
            </Button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          disabled={lendo}
          onClick={() => campo.current?.click()}
          className="flex w-full items-center gap-3 rounded-xl border border-dashed border-brand-600 px-4 py-4 text-left text-sm text-stone-300 hover:border-accent-500/60"
        >
          {lendo ? <Loader2 className="h-5 w-5 animate-spin text-accent-400" /> : <ImagePlus className="h-5 w-5 text-accent-400" />}
          <span>
            Adicionar foto ou vídeo (opcional)
            <span className="block text-xs text-stone-500">JPG, PNG ou vídeo MP4 de até {Math.round(limites.video / 1048576)} MB. O texto vai como legenda.</span>
          </span>
        </button>
      )}
    </div>
  )
}
