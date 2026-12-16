'use client'

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, Search } from 'lucide-react'

export interface SearchSelectGroup {
  label: string
  /** keywords: texto que también se busca pero no se muestra (p. ej. el DNI). */
  options: { value: string; label: string; keywords?: string }[]
}

/** Texto comparable: sin acentos ni mayúsculas. */
const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
/** Sin puntos, guiones, barras ni espacios: «30.111.222» encuentra «30111222» y al revés. */
const compact = (s: string) => s.replace(/[.\-/\s]/g, '')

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
  emptySelectable = true,
  disabled = false,
  textClass = 'text-xs',
}: {
  value: string
  onChange: (value: string) => void
  groups: SearchSelectGroup[]
  /** Opción con valor '' (p. ej. «No importar»); siempre primera. */
  emptyLabel: string
  searchPlaceholder?: string
  className?: string
  buttonProps?: Record<string, string>
  /** false: emptyLabel es sólo el texto de «nada elegido» y no aparece en la lista. */
  emptySelectable?: boolean
  disabled?: boolean
  /** Tamaño de letra de la lista (text-xs por defecto; text-sm en formularios). */
  textClass?: string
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
    const matches = (text: string) => {
      const t0 = fold(text)
      return terms.every(t => t0.includes(t) || (compact(t) !== '' && compact(t0).includes(compact(t))))
    }
    const list: { value: string; label: string; group: string | null }[] = []
    if (!terms.length && emptySelectable) list.push({ value: '', label: emptyLabel, group: null })
    for (const g of groups) {
      for (const o of g.options) if (matches(`${o.label} ${o.keywords ?? ''}`)) list.push({ value: o.value, label: o.label, group: g.label })
    }
    return list
  }, [groups, query, emptyLabel, emptySelectable])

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
        disabled={disabled}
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
        <span className={`truncate ${value || emptySelectable ? '' : 'text-gray-500'}`}>{selectedLabel}</span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-gray-500" />
      </button>
      {open && pos && (
        <div
          ref={panelRef}
          className={`fixed z-[60] flex max-h-72 flex-col rounded-md border border-gray-200 bg-white shadow-lg ${textClass}`}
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
              className={`w-full border-0 p-0 text-black focus:outline-none focus:ring-0 ${textClass}`}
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
