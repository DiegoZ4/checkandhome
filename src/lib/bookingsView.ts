// Listado de Reservas: filtro rápido por estado y orden por columna (sin dependencias del navegador).

import { bookingUsd, type Reservation } from './reservations'

/** Filtro rápido por estado. «Pendientes» = de seña, de DNI y las viejas sin tipo. */
export type StatusFilter = 'TODAS' | 'PENDIENTES' | 'PENDIENTE_SENA' | 'PENDIENTE_DNI' | 'PENDIENTE_SIN_TIPO' | 'CONFIRMADA' | 'CANCELADA'

export const STATUS_FILTERS: { id: StatusFilter; name: string }[] = [
  { id: 'TODAS', name: 'Todas' },
  { id: 'PENDIENTES', name: 'Pendientes' },
  { id: 'PENDIENTE_SENA', name: 'Pendiente de seña' },
  { id: 'PENDIENTE_DNI', name: 'Pendiente de DNI' },
  { id: 'PENDIENTE_SIN_TIPO', name: 'Pendiente (sin tipo)' }, // sólo se muestra si hay alguna
  { id: 'CONFIRMADA', name: 'Confirmadas' },
  { id: 'CANCELADA', name: 'Canceladas' },
]

type StatusOf = Pick<Reservation, 'status' | 'pendienteDe'>

export function matchesStatus(r: StatusOf, f: StatusFilter): boolean {
  switch (f) {
    case 'TODAS': return true
    case 'PENDIENTES': return r.status === 'PENDIENTE'
    case 'PENDIENTE_SENA': return r.status === 'PENDIENTE' && r.pendienteDe === 'SENA'
    case 'PENDIENTE_DNI': return r.status === 'PENDIENTE' && r.pendienteDe === 'DNI'
    case 'PENDIENTE_SIN_TIPO': return r.status === 'PENDIENTE' && r.pendienteDe !== 'SENA' && r.pendienteDe !== 'DNI'
    default: return r.status === f
  }
}

export function statusCounts(list: StatusOf[]): Record<StatusFilter, number> {
  const out = Object.fromEntries(STATUS_FILTERS.map(f => [f.id, 0])) as Record<StatusFilter, number>
  for (const r of list) for (const f of STATUS_FILTERS) if (matchesStatus(r, f.id)) out[f.id]++
  return out
}

/** Columnas por las que se puede ordenar (clic en el encabezado). */
export type SortKey = 'id' | 'status' | 'property' | 'checkIn' | 'checkOut' | 'guests' | 'firstName' | 'lastName' | 'nights' | 'total'
export interface SortState { key: SortKey; dir: 'asc' | 'desc' }

/** Encabezado de la tabla → columna de orden. */
export const SORTABLE_HEADERS: Record<string, SortKey> = {
  ID: 'id', Estado: 'status', Propiedad: 'property', 'Check-in': 'checkIn', 'Check-out': 'checkOut',
  Pax: 'guests', Nombre: 'firstName', Apellido: 'lastName', Noches: 'nights', Total: 'total',
}

// Orden de los estados: primero lo que requiere atención.
const STATUS_RANK = (r: StatusOf) =>
  r.status === 'PENDIENTE' ? (r.pendienteDe === 'DNI' ? 0 : r.pendienteDe === 'SENA' ? 1 : 2)
    : r.status === 'CONFIRMADA' ? 3 : r.status === 'CANCELADA' ? 4 : 5

const text = (v: unknown) => String(v ?? '').trim()

/**
 * Lista ordenada (copia). Los vacíos van siempre al final; a igual valor, por check-in y número
 * de reserva. Total = total a pagar en USD (base de todas las reservas).
 */
export function sortReservations(list: Reservation[], sort: SortState | null, liveRate?: number | null): Reservation[] {
  if (!sort) return list
  const value = (r: Reservation): string | number | null => {
    switch (sort.key) {
      case 'id': return Number(r.id)
      case 'status': return STATUS_RANK(r)
      case 'property': return text(r.propertyName) || null
      case 'checkIn': return r.checkInDate || null
      case 'checkOut': return r.checkOutDate || null
      case 'guests': return Number.isFinite(Number(r.guests)) ? Number(r.guests) : null
      case 'firstName': return text(r.firstName) || null
      case 'lastName': return text(r.lastName) || null
      case 'nights': return Number.isFinite(Number(r.nights)) ? Number(r.nights) : null
      case 'total': return bookingUsd(r, liveRate)?.pagar ?? null
    }
  }
  const cmp = (a: string | number, b: string | number) =>
    typeof a === 'number' && typeof b === 'number' ? a - b
      : String(a).localeCompare(String(b), 'es', { sensitivity: 'base', numeric: true })
  const sign = sort.dir === 'asc' ? 1 : -1
  return list
    .map(r => ({ r, v: value(r) }))
    .sort((x, y) => {
      if (x.v === null || y.v === null) {
        if (x.v === null && y.v !== null) return 1
        if (y.v === null && x.v !== null) return -1
      } else {
        const c = cmp(x.v, y.v)
        if (c) return c * sign
      }
      return (x.r.checkInDate || '').localeCompare(y.r.checkInDate || '') || Number(x.r.id) - Number(y.r.id)
    })
    .map(x => x.r)
}

/** Siguiente orden al tocar un encabezado: ascendente → descendente → sin orden. */
export function nextSort(current: SortState | null, key: SortKey): SortState | null {
  if (!current || current.key !== key) return { key, dir: 'asc' }
  return current.dir === 'asc' ? { key, dir: 'desc' } : null
}
