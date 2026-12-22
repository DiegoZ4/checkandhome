'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Building2, ChevronDown, Search, X } from 'lucide-react'
import type { Property } from '@/lib/properties'
import { byName } from '@/lib/availabilitySearch'

/** Texto comparable: sin acentos ni mayúsculas. */
const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

/**
 * Buscador de propiedades del Buscador de disponibilidad: se eligen una o varias (ninguna =
 * todas) y Tarjetas y Calendario muestran sólo esas. Lista en orden alfabético; se busca
 * por nombre, dirección o zona (sin acentos ni mayúsculas, palabras en cualquier orden).
 */
export default function PropertyMultiSelect({ properties, value, onChange }: {
  properties: Property[]
  value: string[]
  onChange: (ids: string[]) => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const boxRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const sorted = useMemo(() => [...properties].sort(byName), [properties])
  const selected = useMemo(() => new Set(value), [value])
  const visible = useMemo(() => {
    const words = fold(query).split(/\s+/).filter(Boolean)
    if (!words.length) return sorted
    return sorted.filter(p => {
      const text = fold([p.name, p.address, p.number, p.zona].join(' '))
      return words.every(w => text.includes(w))
    })
  }, [sorted, query])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => { if (!boxRef.current?.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    inputRef.current?.focus()
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const toggle = (id: string) =>
    onChange(selected.has(id) ? value.filter(v => v !== id) : [...value, id])
  // Agrega las visibles (las de la búsqueda) a lo ya elegido.
  const selectVisible = () => onChange([...new Set([...value, ...visible.map(p => String(p.id))])])

  const chosen = sorted.filter(p => selected.has(String(p.id)))
  const summary = chosen.length === 0 ? 'Todas'
    : chosen.length === 1 ? chosen[0].name
    : `${chosen.length} seleccionadas`

  return (
    <div ref={boxRef} className="relative w-full sm:w-80">
      <button type="button" id="propertyFilterButton"
        onClick={() => { if (!open) setQuery(''); setOpen(!open) }} // cada vez que se abre, búsqueda vacía
        aria-haspopup="dialog" aria-expanded={open}
        className={`flex w-full items-center gap-3 rounded-lg border bg-white px-3 py-2 text-left shadow-sm hover:border-gray-400 ${
          chosen.length ? 'border-indigo-400 ring-1 ring-indigo-200' : 'border-gray-300'}`}>
        <Building2 className="h-5 w-5 shrink-0 text-gray-500" />
        <span className="min-w-0 flex-1">
          <span className="block text-xs text-gray-500">Propiedades</span>
          <span id="propertyFilterSummary" className="block truncate text-sm font-semibold text-gray-900">{summary}</span>
        </span>
        {chosen.length > 0 && (
          <span role="button" tabIndex={0} aria-label="Quitar selección de propiedades" title="Ver todas"
            onClick={e => { e.stopPropagation(); onChange([]) }}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onChange([]) } }}
            className="rounded p-0.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700">
            <X className="h-4 w-4" />
          </span>
        )}
        <ChevronDown className="h-4 w-4 shrink-0 text-gray-500" />
      </button>

      {open && (
        <div role="dialog" aria-label="Elegir propiedades"
          className="absolute left-0 z-30 mt-2 w-full min-w-[18rem] rounded-lg border border-gray-200 bg-white shadow-lg">
          <div className="border-b border-gray-100 p-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
              <input ref={inputRef} id="propertyFilterSearch" type="search" value={query} onChange={e => setQuery(e.target.value)}
                placeholder="Buscar por nombre, dirección o zona…"
                className="block w-full rounded-md border border-gray-300 py-1.5 pl-8 pr-2 text-sm text-gray-900 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500" />
            </div>
            <div className="mt-2 flex items-center justify-between text-xs">
              <button type="button" id="propertyFilterSelectVisible" onClick={selectVisible} disabled={!visible.length}
                className="font-medium text-indigo-600 hover:text-indigo-800 disabled:text-gray-300">
                {query.trim() ? `Seleccionar las ${visible.length} encontradas` : 'Seleccionar todas'}
              </button>
              <button type="button" id="propertyFilterClear" onClick={() => onChange([])} disabled={!value.length}
                className="font-medium text-gray-600 hover:text-gray-900 disabled:text-gray-300">
                Quitar selección
              </button>
            </div>
          </div>
          <ul id="propertyFilterList" className="max-h-72 overflow-y-auto py-1">
            {visible.length === 0 && <li className="px-3 py-2 text-sm text-gray-500">No hay propiedades con ese nombre.</li>}
            {visible.map(p => {
              const id = String(p.id)
              return (
                <li key={id}>
                  <label data-property-option={p.name} className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm hover:bg-gray-50">
                    <input type="checkbox" checked={selected.has(id)} onChange={() => toggle(id)}
                      className="h-4 w-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500" />
                    <span className="min-w-0 flex-1 truncate text-gray-900">{p.name}</span>
                    {p.zona && <span className="shrink-0 text-xs text-gray-400">{p.zona}</span>}
                  </label>
                </li>
              )
            })}
          </ul>
          <div className="flex items-center justify-between border-t border-gray-100 px-3 py-2 text-xs text-gray-500">
            <span>{value.length ? `${value.length} de ${sorted.length} seleccionadas` : `Se muestran las ${sorted.length}`}</span>
            <button type="button" onClick={() => setOpen(false)}
              className="rounded-md bg-indigo-600 px-3 py-1 text-xs font-medium text-white hover:bg-indigo-700">Listo</button>
          </div>
        </div>
      )}
    </div>
  )
}
