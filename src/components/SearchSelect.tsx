'use client'

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, Search } from 'lucide-react'

export interface SearchSelectGroup {
  label: string
  options: { value: string; label: string }[]
}

/** Texto comparable: sin acentos ni mayúsculas. */
const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

/**
 * Desplegable con buscador: al abrirlo se escribe para filtrar (sin importar acentos ni
 * mayúsculas; varias palabras en cualquier orden), con flechas + Enter o con el mouse.
 * La lista se dibuja con posición fija para que no la recorte una ventana con scroll.
 */
export default function SearchSelect({
  value,
  onChange,
  groups,
  emptyLabel,
  searchPlaceholder = 'Buscar…',
  className = '',
  buttonProps,
}: {
  value: string
  onChange: (value: string) => void
  groups: SearchSelectGroup[]
  /** Opción con valor '' (p. ej. «No importar»); siempre primera. */
  emptyLabel: string
  searchPlaceholder?: string
  className?: string
  buttonProps?: Record<string, string>
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [pos, setPos] = useState<{ left: number; top: number; width: number; up: boolean } | null>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLUListElement>(null)

  const selectedLabel = value
    ? groups.flatMap(g => g.options).find(o => o.value === value)?.label ?? emptyLabel
    : emptyLabel

  // Opciones visibles (en orden), con el título de su grupo.
  const items = useMemo(() => {
    const terms = fold(query).split(/\s+/).filter(Boolean)
    const matches = (label: string) => terms.every(t => fold(label).includes(t))
    const list: { value: string; label: string; group: string | null }[] = []
    if (!terms.length) list.push({ value: '', label: emptyLabel, group: null })
    for (const g of groups) {
      for (const o of g.options) if (matches(o.label)) list.push({ ...o, group: g.label })
    }
    return list
  }, [groups, query, emptyLabel])

  const place = () => {
    const r = buttonRef.current?.getBoundingClientRect()
    if (!r) return
    const below = window.innerHeight - r.bottom
    const up = below < 300 && r.top > below
    setPos({ left: r.left, top: up ? r.top - 4 : r.bottom + 4, width: Math.max(r.width, 260), up })
  }

  const openList = () => {
    place()
    setQuery('')
    const i = items.findIndex(it => it.value === value)
    setActive(i >= 0 ? i : 0)
    setOpen(true)
  }
  const close = () => {
    setOpen(false)
    buttonRef.current?.focus()
  }
  const choose = (v: string) => {
    onChange(v)
    close()
  }

  // Cerrar al tocar afuera; reubicar si se hace scroll o cambia el tamaño.
  useEffect(() => {
    if (!open) return
    const outside = (e: MouseEvent) => {
      const t = e.target as Node
      if (!panelRef.current?.contains(t) && !buttonRef.current?.contains(t)) setOpen(false)
    }
    window.addEventListener('mousedown', outside)
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('mousedown', outside)
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [open])

  // La opción marcada con el teclado queda a la vista.
  useLayoutEffect(() => {
    if (open) listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active, open])

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(a => Math.min(a + 1, items.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(a => Math.max(a - 1, 0)) }
    else if (e.key === 'Enter') { e.preventDefault(); if (items[active]) choose(items[active].value) }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close() }
    else if (e.key === 'Tab') setOpen(false)
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => (open ? setOpen(false) : openList())}
        onKeyDown={e => {
          if (!open && (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openList() }
        }}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={selectedLabel}
        className={`flex items-center justify-between gap-1 text-left ${className}`}
        {...buttonProps}
      >
        <span className="truncate">{selectedLabel}</span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-gray-500" />
      </button>
      {open && pos && (
        <div
          ref={panelRef}
          className="fixed z-[60] flex max-h-72 flex-col rounded-md border border-gray-200 bg-white text-xs shadow-lg"
          style={{ left: pos.left, width: pos.width, ...(pos.up ? { bottom: window.innerHeight - pos.top } : { top: pos.top }) }}
        >
          <div className="flex items-center gap-1.5 border-b border-gray-100 px-2 py-1.5">
            <Search className="h-3.5 w-3.5 shrink-0 text-gray-400" />
            <input
              autoFocus
              value={query}
              onChange={e => { setQuery(e.target.value); setActive(0) }}
              onKeyDown={onKeyDown}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
              className="w-full border-0 p-0 text-xs text-black focus:outline-none focus:ring-0"
            />
          </div>
          <ul ref={listRef} role="listbox" className="overflow-y-auto py-1">
            {items.length === 0 && <li className="px-3 py-2 text-gray-500">Sin resultados</li>}
            {items.map((it, i) => (
              <li key={`${it.group}-${it.value}`}>
                {it.group && it.group !== items[i - 1]?.group && (
                  <div className="px-3 pb-0.5 pt-1.5 text-[10px] font-semibold uppercase tracking-wide text-gray-400">{it.group}</div>
                )}
                <button
                  type="button"
                  role="option"
                  aria-selected={it.value === value}
                  data-index={i}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => choose(it.value)}
                  className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left ${i === active ? 'bg-indigo-50 text-indigo-900' : 'text-gray-800'}`}
                >
                  <span className={it.value ? '' : 'italic text-gray-500'}>{it.label}</span>
                  {it.value === value && <Check className="h-3.5 w-3.5 shrink-0 text-indigo-600" />}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  )
}
