'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'

/**
 * Galería de la ficha pública: las fotos cargadas en la propiedad, en su orden (la primera es
 * la portada). Celular: portada + 2 fotos; computadora: portada + 4. Si hay más, la última foto
 * visible lleva el contador «+N» encima (sin botón aparte): N = total − visibles en esa pantalla.
 * Tocar la foto con «+N» abre el visor en la primera foto adicional; cualquier otra, en esa foto.
 * Sin descripciones visibles; la cuadrícula se adapta a la cantidad real (sin casilleros vacíos).
 */
export default function PhotoGallery({ photos, name }: { photos: string[]; name: string }) {
  const [open, setOpen] = useState<number | null>(null)
  const n = photos.length
  if (n === 0) return null

  const MOBILE = 3
  const DESKTOP = 5
  // ¿Celular o computadora? (el mismo corte md: que usa la cuadrícula).
  const isDesktop = () => window.matchMedia('(min-width: 768px)').matches
  /** Foto con la que abre el visor: la tocada, o la primera adicional si es la del «+N». */
  const openAt = (i: number) => {
    const visible = isDesktop() ? DESKTOP : MOBILE
    setOpen(i === visible - 1 && n > visible ? visible : i)
  }
  // Cuadrícula de computadora según la cantidad de fotos.
  const desktopGrid = n >= 4 ? 'md:grid-cols-4 md:grid-rows-2' : n === 3 ? 'md:grid-cols-3 md:grid-rows-2' : n === 2 ? 'md:grid-cols-2' : 'md:grid-cols-1'

  const tileClass = (i: number) => {
    const c: string[] = ['relative overflow-hidden bg-gray-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600']
    if (i === 0) {
      c.push('col-span-2 aspect-[4/3] md:aspect-auto')
      c.push(n >= 3 ? 'md:col-span-2 md:row-span-2' : 'md:col-span-1')
    } else {
      c.push('aspect-[4/3] md:aspect-auto md:col-span-1')
      if (n === 2) c.push('col-span-2 md:col-span-1')
      if (n === 4 && i === 3) c.push('md:col-span-2')
      if (i >= MOBILE) c.push('hidden md:block')
    }
    return c.join(' ')
  }

  return (
    <>
      <div className={`grid grid-cols-2 gap-2 overflow-hidden rounded-2xl md:h-[min(62vh,480px)] ${desktopGrid}`}>
        {photos.slice(0, DESKTOP).map((src, i) => {
          const restMobile = i === MOBILE - 1 && n > MOBILE ? n - MOBILE : 0
          const restDesktop = i === DESKTOP - 1 && n > DESKTOP ? n - DESKTOP : 0
          return (
            <button key={`${src}-${i}`} type="button" className={tileClass(i)} onClick={() => openAt(i)}
              data-index={i}
              aria-label={restMobile > 0 || restDesktop > 0 ? `Ver foto ${i + 1} de ${n} (hay más fotos)` : `Ver foto ${i + 1} de ${n}`}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={src} alt={i === 0 ? `${name} — portada` : `${name} — foto ${i + 1}`}
                loading={i === 0 ? 'eager' : 'lazy'} fetchPriority={i === 0 ? 'high' : 'auto'}
                className="h-full w-full object-cover transition duration-300 hover:scale-[1.02]" />
              {restMobile > 0 && (
                <span data-more="mobile" className="absolute inset-0 flex items-center justify-center bg-black/60 text-4xl font-bold text-white drop-shadow-lg md:hidden">
                  +{restMobile}
                </span>
              )}
              {restDesktop > 0 && (
                <span data-more="desktop" className="absolute inset-0 hidden items-center justify-center bg-black/60 text-5xl font-bold text-white drop-shadow-lg md:flex">
                  +{restDesktop}
                </span>
              )}
            </button>
          )
        })}
      </div>
      {open !== null && <Lightbox photos={photos} name={name} start={open} onClose={() => setOpen(null)} />}
    </>
  )
}

function Lightbox({ photos, name, start, onClose }: { photos: string[]; name: string; start: number; onClose: () => void }) {
  const [i, setI] = useState(start)
  const n = photos.length
  const touchX = useRef<number | null>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const go = useCallback((d: number) => setI(v => (v + d + n) % n), [n])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      else if (e.key === 'ArrowRight') go(1)
      else if (e.key === 'ArrowLeft') go(-1)
    }
    window.addEventListener('keydown', onKey)
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeRef.current?.focus()
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = overflow
    }
  }, [go, onClose])

  return (
    <div role="dialog" aria-modal="true" aria-label={`Fotos de ${name}`}
      className="fixed inset-0 z-50 flex flex-col bg-neutral-950 text-white"
      onTouchStart={e => { touchX.current = e.touches[0].clientX }}
      onTouchEnd={e => {
        if (touchX.current === null) return
        const dx = e.changedTouches[0].clientX - touchX.current
        if (Math.abs(dx) > 40) go(dx < 0 ? 1 : -1)
        touchX.current = null
      }}>
      <div className="flex items-center justify-between px-4 py-3 text-sm">
        <span id="lightboxCounter">{i + 1} / {n}</span>
        <button ref={closeRef} type="button" onClick={onClose} aria-label="Cerrar"
          className="rounded-full p-2 hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-white">
          <X className="h-6 w-6" />
        </button>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center px-2 pb-3 sm:px-16"
        onClick={e => { if (e.target === e.currentTarget) onClose() }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={photos[i]} alt={`${name} — foto ${i + 1} de ${n}`} className="max-h-full max-w-full object-contain" />
        {n > 1 && (
          <>
            <button type="button" onClick={() => go(-1)} aria-label="Foto anterior"
              className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-white/15 p-2 hover:bg-white/30 sm:left-4">
              <ChevronLeft className="h-7 w-7" />
            </button>
            <button type="button" onClick={() => go(1)} aria-label="Foto siguiente"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-white/15 p-2 hover:bg-white/30 sm:right-4">
              <ChevronRight className="h-7 w-7" />
            </button>
          </>
        )}
      </div>
      {/* Puntos indicadores: uno por foto (también las que no se ven en la cuadrícula). */}
      {n > 1 && (
        <div id="lightboxDots" className="flex flex-wrap items-center justify-center gap-1.5 px-4 pb-5">
          {photos.map((_, k) => (
            <button key={k} type="button" onClick={() => setI(k)} aria-label={`Ir a la foto ${k + 1}`}
              aria-current={k === i ? 'true' : undefined}
              className={`h-2 rounded-full transition-all ${k === i ? 'w-5 bg-white' : 'w-2 bg-white/40 hover:bg-white/70'}`} />
          ))}
        </div>
      )}
    </div>
  )
}
