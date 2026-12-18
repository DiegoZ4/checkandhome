'use client'

import { useEffect, useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import type { Property } from '@/lib/properties'
import { propertyShareText, publicPropertyPath } from '@/lib/publicProperty'
import { copyText } from '@/lib/reservationSummary'

/**
 * «Copiar información de la propiedad»: copia al portapapeles el mensaje para WhatsApp con el
 * enlace a la ficha pública de ESTA propiedad, en el dominio donde se usa el sistema. No envía
 * nada; confirma la copia en el mismo botón.
 */
export default function CopyPropertyInfoButton({ property, className = '' }: { property: Property; className?: string }) {
  const [state, setState] = useState<'idle' | 'ok' | 'error'>('idle')
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])

  const copy = async () => {
    const url = `${window.location.origin}${publicPropertyPath(property.id)}`
    const ok = await copyText(propertyShareText(property, url))
    setState(ok ? 'ok' : 'error')
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setState('idle'), 2500)
  }

  return (
    <>
      <button
        type="button"
        data-copy-property-info
        onClick={copy}
        title={property.enabled ? undefined : 'Deshabilitada: el enlace muestra «Esta ficha no está disponible»'}
        className={`inline-flex items-center justify-center gap-2 rounded-md border px-4 py-2 text-sm font-medium ${
          state === 'ok' ? 'border-green-600 bg-green-50 text-green-700'
            : state === 'error' ? 'border-red-600 text-red-700'
              : 'border-indigo-600 bg-white text-indigo-600 hover:bg-indigo-50'
        } ${className}`}
      >
        {state === 'ok' ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
        {state === 'ok' ? 'Información copiada' : state === 'error' ? 'No se pudo copiar' : 'Copiar información de la propiedad'}
      </button>
      <span role="status" aria-live="polite" className="sr-only">
        {state === 'ok' ? 'Información de la propiedad copiada al portapapeles' : state === 'error' ? 'No se pudo copiar' : ''}
      </span>
    </>
  )
}
