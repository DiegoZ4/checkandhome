// Planilla CSV de reservas (Reservas → Descargar CSV). Separada por ";" y con BOM para que
// Excel en español la abra con columnas y acentos correctos. Fechas dd/mm/aaaa y decimales
// con coma (sin separador de miles, para que Excel los tome como números).

import {
  DOC_TYPES,
  bookingTotals,
  importeModoText,
  currencyRateOf,
  getChannelName,
  getConditionName,
  getCurrencyName,
  statusLabel,
  receivedOf,
  type Reservation,
} from './reservations'
import { formatDay } from './rates'

/** Rango de fechas (YYYY-MM-DD, inclusivo; '' = sin límite). */
export interface DateRange {
  from: string
  to: string
}

export interface CsvFilters {
  checkIn: DateRange
  checkOut: DateRange
}

export const EMPTY_CSV_FILTERS: CsvFilters = { checkIn: { from: '', to: '' }, checkOut: { from: '', to: '' } }

const inRange = (date: string, r: DateRange) => (!r.from || date >= r.from) && (!r.to || date <= r.to)

/** Reservas cuyo check-in y check-out caen en los rangos elegidos. */
export function filterForCsv(rows: Reservation[], f: CsvFilters): Reservation[] {
  return rows.filter(r => inRange(r.checkInDate || '', f.checkIn) && inRange(r.checkOutDate || '', f.checkOut))
}

/** "desde" posterior a "hasta" en alguno de los rangos. */
export function csvFiltersError(f: CsvFilters): string {
  if (f.checkIn.from && f.checkIn.to && f.checkIn.from > f.checkIn.to) return 'En el check-in, «desde» es posterior a «hasta».'
  if (f.checkOut.from && f.checkOut.to && f.checkOut.from > f.checkOut.to) return 'En el check-out, «desde» es posterior a «hasta».'
  return ''
}

const num = (v: number | null | undefined) => (v == null || Number.isNaN(v) ? '' : String(Math.round(v * 100) / 100).replace('.', ','))
const yesNo = (v: boolean | undefined) => (v ? 'Sí' : 'No')
const docName = (id: string) => DOC_TYPES.find(d => d.id === id)?.name || id || ''
/** ISO con hora -> "dd/mm/aaaa hh:mm" (hora de Argentina). */
const dateTime = (iso: string | undefined) => {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString('es-AR', {
        timeZone: 'America/Argentina/Buenos_Aires',
        day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      }).replace(', ', ' ')
}
/** Teléfonos / documentos con 0 adelante o muy largos: como texto, para que Excel no les borre el 0. */
const asText = (v: string | undefined) => {
  const s = (v || '').trim()
  return /^\d+$/.test(s) && (s.startsWith('0') || s.length > 11) ? `="${s}"` : s
}
/** "2026-12-01T18:00" (hora local, sin zona) -> "01/12/2026 18:00" */
const localDateTime = (v: string | undefined) => (v ? `${formatDay(v.slice(0, 10))} ${v.slice(11, 16)}`.trim() : '')

const COLUMNS: [string, (r: Reservation, cocheraName: (id: string) => string) => string | number][] = [
  ['ID', r => r.id],
  ['Estado', r => statusLabel(r)],
  ['Vencimiento de la pendiente', r => (r.status !== 'PENDIENTE' ? '' : r.pendingNoExpiry ? 'Sin vencimiento' : localDateTime(r.pendingExpiresAt))],
  ['Propiedad', r => r.propertyName],
  ['Check-in', r => formatDay(r.checkInDate)],
  ['Check-out', r => formatDay(r.checkOutDate)],
  ['Noches', r => r.nights],
  ['Huéspedes', r => r.guests],
  ['Adultos', r => r.adults ?? ''],
  ['Menores', r => r.minors ?? ''],
  ['Nombre', r => r.firstName],
  ['Apellido', r => r.lastName],
  ['Teléfono', r => asText(r.phone)],
  ['Tipo de documento', r => docName(r.docType)],
  ['Documento', r => asText(r.dni)],
  ['Sin documento (excepción)', r => yesNo(r.dniException)],
  ['Archivo del documento', r => yesNo(r.hasAttachment)],
  ['Comprobante de pago', r => yesNo(r.hasPaymentProof)],
  ['Video', r => yesNo(r.hasVideo || !!r.videoUrl)],
  ['Canal', r => getChannelName(r.channel)],
  ['Condición', r => (r.condition ? getConditionName(r.condition) : '')],
  ['Cambio de Depto', r => (r.relocatedFrom ? `Viene de #${r.relocatedFrom}` : r.relocatedTo ? `Reubicada a #${r.relocatedTo}` : '')],
  ['Moneda', r => getCurrencyName(r.currency)],
  ['Cotización (ARS por USD)', r => num(currencyRateOf(r)?.rate ?? null)],
  ['Criterio de la cotización', r => currencyRateOf(r)?.basis || ''],
  ['Valor noches', r => num(r.valorNoches)],
  ['Mascotas', r => (r.mascotasEnabled ? r.mascotasQty : 0)],
  ['Valor mascotas', r => num(r.mascotasEnabled ? r.mascotasValue : 0)],
  ['Cochera', (r, cochera) => (r.cocheraEnabled ? cochera(r.cocheraId) || 'Sí' : 'No')],
  ['Valor cochera', r => num(r.cocheraEnabled ? r.cocheraValue : 0)],
  ['Limpieza', r => num(r.limpiezaValue ?? null)],
  ['Servicio check-in/out', r => num(r.servicioValue ?? null)],
  ['Cargos (limpieza y servicio)', r => num(r.cargos)],
  ['Modo del importe', r => importeModoText(r)],
  ['Importe ingresado (bruto)', r => num(r.importeTotal ?? null)],
  ['Total BRUTO (antes del descuento)', r => num(bookingTotals(r).bruto)],
  ['Descuento %', r => num(r.descuento || 0)],
  ['Descuento sobre noches', r => num(bookingTotals(r).descuento)],
  ['Total NETO (con descuento)', r => num(bookingTotals(r).neto)],
  ['Total a pagar', r => num(bookingTotals(r).pagar)],
  ['Seña %', r => (r.senaException ? '' : num(r.senaPct))],
  ['Valor de la seña', r => (r.senaException ? '' : num(r.senaValue))],
  ['Sin seña (excepción)', r => yesNo(r.senaException)],
  ['Seña recibida', r => num(receivedOf(r))],
  ['Restante', r => num(r.restante)],
  ['Garantía reembolsable', r => num(r.garantia ?? 0)],
  ['Tipo de cambio de la conversión (ARS por USD)', r => num(r.exchangeRate ?? null)],
  ['Criterio de la conversión', r => r.exchangeRateBasis || ''],
  ['Horario check-in registrado', r => r.checkInTime || ''],
  ['Horario check-out registrado', r => r.checkOutTime || ''],
  ['Observaciones', r => r.observaciones || ''],
  ['Creada', r => dateTime(r.createdAt)],
]

const cell = (v: string | number) => {
  const s = String(v ?? '').replace(/\r?\n/g, ' ')
  return /[";]/.test(s) || s !== s.trim() ? `"${s.replaceAll('"', '""')}"` : s
}

export function reservationsCsv(rows: Reservation[], cocheraName: (id: string) => string): string {
  const sorted = [...rows].sort((a, b) => (a.checkInDate || '').localeCompare(b.checkInDate || '') || a.id - b.id)
  const lines = [COLUMNS.map(([h]) => h), ...sorted.map(r => COLUMNS.map(([, get]) => get(r, cocheraName)))]
  return '﻿' + lines.map(l => l.map(cell).join(';')).join('\r\n')
}

/** Nombre del archivo según los filtros: Reservas_checkin_2026-12-15_a_2026-12-31.csv */
export function csvFileName(f: CsvFilters): string {
  const part = (label: string, r: DateRange) =>
    r.from || r.to ? `_${label}${r.from ? `_desde_${r.from}` : ''}${r.to ? `_hasta_${r.to}` : ''}` : ''
  return `Reservas${part('checkin', f.checkIn)}${part('checkout', f.checkOut)}.csv`
}

export function downloadCsv(csv: string, fileName: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}
