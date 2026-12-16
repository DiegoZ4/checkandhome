// Paso de la cotización (Buscador de disponibilidad → Ver detalle → Reservar) al
// formulario de reserva. Se guarda en sessionStorage (no se sincroniza ni ocupa fechas):
// el formulario la lee al abrir /bookings/new?cotizacion=1.

import type { Unit } from './availability'
import type { UsdLines } from './reservations'
import type { SenaPct } from './quoteMessage'

const KEY = 'checkAndPointQuoteHandoff'

export interface QuoteHandoff {
  propertyId: string
  checkIn: string
  checkOut: string
  adults: number
  minors: number
  pets: number
  garage: boolean // el huésped pidió cochera y se sumó al total
  unit: Unit // moneda en que se mostró la cotización
  usdArs: number | null // cotización aplicada (congelada al abrir el detalle)
  rateBasis?: string | null // su criterio: "Dólar oficial · Promedio", "Valor manual"…
  quotedAt: string // ISO
  usd: UsdLines // importes cotizados, base USD
  senaPct: SenaPct
  senaAmount: number // seña informada al huésped, en la moneda de la cotización
  /** Pendientes de seña superpuestas que ya se aceptaron con «Reservar igualmente» (no se vuelve a preguntar). */
  pendingSenaAccepted?: number[]
}

export function saveQuoteHandoff(h: QuoteHandoff) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(h))
  } catch {
    // sin sessionStorage: el formulario abre vacío
  }
}

export function loadQuoteHandoff(): QuoteHandoff | null {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) || 'null')
  } catch {
    return null
  }
}

export function clearQuoteHandoff() {
  try {
    sessionStorage.removeItem(KEY)
  } catch {
    // ignore
  }
}

/** Moneda del formulario de reserva para la moneda de la cotización. */
export const bookingCurrencyFor = (h: Pick<QuoteHandoff, 'unit' | 'usdArs'>) =>
  h.unit === 'ARS' && h.usdArs ? 'PESOS' : 'USD_OFICIAL'
