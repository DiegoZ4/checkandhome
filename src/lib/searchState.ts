// Estado del Buscador de disponibilidad (/rates/search) guardado en sessionStorage (por
// pestaña, no se sincroniza). Al volver al buscador —con «Volver a Disponibilidad» desde el
// formulario de reserva, con el botón Atrás o desde el menú— se vuelve a la misma búsqueda,
// filtros, vista, período del calendario y, si estaba abierto, al mismo «Ver detalle».

import type { Unit } from './availability'
import type { ExtraFilters } from './availabilitySearch'
import type { SearchValues } from '@/components/availability/SearchBar'
import type { CalendarSpan } from '@/components/availability/AvailabilityCalendar'

const KEY = 'checkAndPointAvailabilitySearch'

export type SortKey = 'totalAsc' | 'totalDesc' | 'nightAsc'

export interface SearchPageState {
  bar: SearchValues
  applied: SearchValues | null
  filters: ExtraFilters
  sort: SortKey
  unit: Unit
  detailId: number | null
  view: 'cards' | 'calendar'
  span: CalendarSpan
  calStart: string | null
}

export function loadSearchState(): Partial<SearchPageState> {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) || 'null')
    return v && typeof v === 'object' ? v : {}
  } catch {
    return {}
  }
}

export function saveSearchState(s: SearchPageState) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(s))
  } catch {
    // sin sessionStorage: el buscador arranca vacío
  }
}
