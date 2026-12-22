// Planilla CSV de reservas (Reservas → Descargar CSV). Separada por ";" y con BOM para que
// Excel en español la abra con columnas y acentos correctos. Fechas dd/mm/aaaa y decimales
// con coma (sin separador de miles, para que Excel los tome como números).

import {
  DOC_TYPES,
  importeModoText,
  currencyRateOf,
  getChannelName,
  getConditionName,
  getCurrencyName,
  statusLabel,
  senaReceivedAsEntered,
  bookingDisplay,
  bookingUsd,
  type DisplayAmounts,
  type UsdBooking,
  type Reservation,
  senaWaivedOf,
  paymentProofRequired,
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

/** Datos de cada fila: importes en la moneda de la reserva (pesos con la cotización de hoy) y en USD. */
interface RowCtx {
  cochera: (id: string) => string
  d: DisplayAmounts
  usd: UsdBooking | null
}

const COLUMNS: [string, (r: Reservation, c: RowCtx) => string | number][] = [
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
  ['Comprobante de pago', r => (r.hasPaymentProof || paymentProofRequired(r.channel) ? yesNo(r.hasPaymentProof) : 'No se pide (Airbnb)')],
  ['Video', r => yesNo(r.hasVideo || !!r.videoUrl)],
  ['Canal', r => getChannelName(r.channel)],
  ['Condición', r => (r.condition ? getConditionName(r.condition) : '')],
  ['Cambio de Depto', r => (r.relocatedFrom ? `Viene de #${r.relocatedFrom}` : r.relocatedTo ? `Reubicada a #${r.relocatedTo}`
    : r.channel === 'CAMBIO_DEPTO' ? 'Sin reserva anterior' : '')],
  ['Moneda', r => getCurrencyName(r.currency)],
  ['Cotización (ARS por USD)', r => num(currencyRateOf(r)?.rate ?? null)],
  ['Criterio de la cotización', r => currencyRateOf(r)?.basis || ''],
  // Importes en la moneda de la reserva. En pesos: base en dólares × cotización de hoy.
  ['Cotización usada para los pesos (hoy)', (_r, c) => num(c.d.rate)],
  ['Valor noches', (_r, c) => num(c.d.valorNoches)],
  ['Mascotas', r => (r.mascotasEnabled ? r.mascotasQty : 0)],
  ['Valor mascotas', (r, c) => num(r.mascotasEnabled ? c.d.mascotasValue : 0)],
  ['Cochera', (r, c) => (r.cocheraEnabled ? c.cochera(r.cocheraId) || 'Sí' : 'No')],
  ['Valor cochera', (r, c) => num(r.cocheraEnabled ? c.d.cocheraValue : 0)],
  ['Limpieza', (_r, c) => num(c.d.limpiezaValue)],
  ['Servicio check-in/out', (_r, c) => num(c.d.servicioValue)],
  ['Cargos (limpieza y servicio)', (_r, c) => num(c.d.cargos)],
  ['Extras', (_r, c) => num(c.d.extras)],
  ['Descripción del extra', r => ((r.extrasValue ?? 0) > 0 ? r.extrasDescripcion || '' : '')],
  ['Extras: moneda en que se cargó', r => ((r.extrasValue ?? 0) > 0 ? (r.extrasMoneda === 'ARS' ? 'Pesos' : 'Dólares') : '')],
  ['Extras: importe en esa moneda', r => ((r.extrasValue ?? 0) > 0 ? num(r.extrasMonto ?? r.extrasValue ?? null) : '')],
  ['Extras: cotización aplicada (ARS por USD)', r => ((r.extrasValue ?? 0) > 0 ? num(r.extrasCotizacion ?? null) : '')],
  ['Extras: tipo de cambio aplicado', r => ((r.extrasValue ?? 0) > 0 ? r.extrasCotizacionBasis || '' : '')],
  ['Extras: equivalente al guardar (moneda de la reserva)', r => ((r.extrasValue ?? 0) > 0 ? num(r.extrasEquivalente ?? null) : '')],
  ['Extras (USD, base)', (r, c) => ((r.extrasValue ?? 0) > 0 ? num(c.usd?.extras ?? null) : '')],
  ['Modo del importe', r => importeModoText(r)],
  ['Importe ingresado (bruto)', (_r, c) => num(c.d.importeTotal)],
  ['Total BRUTO (antes del descuento)', (_r, c) => num(c.d.bruto)],
  ['Descuento %', r => num(r.descuento || 0)],
  ['Descuento sobre noches', (_r, c) => num(c.d.descuento)],
  ['Total NETO (con descuento)', (_r, c) => num(c.d.neto)],
  ['Total a pagar', (_r, c) => num(c.d.pagar)],
  ['Total a pagar (USD, base)', (_r, c) => num(c.usd?.pagar ?? null)],
  ['Seña %', r => (senaWaivedOf(r) ? '' : num(r.senaPct))],
  ['Valor de la seña', (r, c) => (senaWaivedOf(r) ? '' : num(c.d.senaValue))],
  ['Sin seña (excepción)', r => yesNo(senaWaivedOf(r))],
  ['Seña recibida', (_r, c) => num(c.d.recibida)],
  ['Seña recibida (USD, base)', (_r, c) => num(c.usd?.recibida ?? null)],
  ['Seña recibida: moneda en que se recibió', r => (senaReceivedAsEntered(r).moneda === 'ARS' ? 'Pesos' : 'Dólares')],
  ['Seña recibida: importe en esa moneda', r => num(senaReceivedAsEntered(r).amount)],
  ['Seña recibida: cotización con que se pasó a USD', r => num(r.senaRecibidaCotizacion ?? null)],
  ['Restante', (_r, c) => num(c.d.restante)],
  ['Garantía reembolsable', (_r, c) => num(c.d.garantia)],
  ['Tipo de cambio de la conversión (ARS por USD)', r => num(r.exchangeRate ?? null)],
  ['Criterio de la conversión', r => r.exchangeRateBasis || ''],
  ['Horario check-in registrado', r => r.checkInTime || ''],
  ['Horario check-out registrado', r => r.checkOutTime || ''],
  ['Observaciones', r => r.observaciones || ''],
  ['Creada', r => dateTime(r.createdAt)],
  ['Última modificación', r => dateTime(r.modificadoAt)],
  ['Usuario de la última modificación', r => r.modificadoPor || ''],
  ['Pasó a Pendiente de DNI', r => dateTime(r.pendienteDniAt)],
  ['Pasó a Confirmada', r => dateTime(r.confirmadaAt)],
]

const cell = (v: string | number) => {
  const s = String(v ?? '').replace(/\r?\n/g, ' ')
  return /[";]/.test(s) || s !== s.trim() ? `"${s.replaceAll('"', '""')}"` : s
}

/** liveRate: cotización de hoy (las reservas en pesos se pasan a pesos con ella). */
export function reservationsCsv(rows: Reservation[], cocheraName: (id: string) => string, liveRate: number | null = null): string {
  const sorted = [...rows].sort((a, b) => (a.checkInDate || '').localeCompare(b.checkInDate || '') || a.id - b.id)
  const lines = [COLUMNS.map(([h]) => h), ...sorted.map(r => {
    const ctx: RowCtx = { cochera: cocheraName, d: bookingDisplay(r, liveRate), usd: bookingUsd(r, liveRate) }
    return COLUMNS.map(([, get]) => get(r, ctx))
  })]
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
