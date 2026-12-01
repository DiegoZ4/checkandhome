// Mensaje de cotización para copiar y mandar por WhatsApp (Ver detalle → Copiar cotización).
// Usa la cotización de quoteStay (availability.ts): los mismos importes que la pantalla.

import { CITY, type Property } from './properties'
import { roundUp, senaRoundingBase } from './reservations'
import type { StayQuote, StayRequest } from './availability'

export type SenaPct = 10 | 20

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
/** "2027-01-10" -> "10/01/27" */
const shortDate = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(2, 4)}`

/**
 * Seña que debería hacer el huésped: porcentaje del total cotizado (con la cochera si la
 * pidió), redondeada hacia arriba igual que en el formulario de reserva ($1.000 en pesos,
 * US$10 en dólares). `usdArs` null = en dólares.
 */
export function senaAmount(totalUsd: number, pct: SenaPct, usdArs: number | null): number {
  if (usdArs) return roundUp(Math.round(totalUsd * usdArs) * pct / 100, senaRoundingBase('PESOS'))
  return roundUp(totalUsd * pct / 100, senaRoundingBase('USD'))
}

/** Total cotizado: el de la estadía, o con cochera si el huésped la pidió. */
export const quotedTotal = (q: StayQuote) => (q.garage.requested ? q.garage.totalWithGarage : q.stayTotal)

/**
 * Texto de la propuesta. Importes en pesos al cambio del día (si no hay cotización,
 * en dólares). No lleva datos del titular: alcanza con los de la consulta.
 */
export function buildQuoteMessage(p: Property, q: StayQuote, req: StayRequest, senaPct: SenaPct, usdArs: number | null): string {
  const ars = !!usdArs
  const money = (usd: number) => (ars ? `$${Math.round(usd * usdArs!).toLocaleString('es-AR')}` : `USD ${usd.toLocaleString('es-AR', { maximumFractionDigits: 2 })}`)
  const pets = req.pets ?? 0
  const people = (req.adults ?? 1) + (req.minors ?? 0)
  const sena = senaAmount(quotedTotal(q), senaPct, usdArs)
  const senaText = ars ? `$${sena.toLocaleString('es-AR')}` : `USD ${sena.toLocaleString('es-AR')}`

  const lines: string[] = [
    p.name,
    [p.zona, CITY].filter(Boolean).join(' · '),
    '',
    `Del ${shortDate(req.checkIn)} al ${shortDate(req.checkOut)}`,
    [plural(q.nightCount, 'noche', 'noches'), plural(people, 'persona', 'personas'), pets > 0 ? plural(pets, 'mascota', 'mascotas') : '']
      .filter(Boolean).join(' · '),
    '',
    `Total de la estadía: ${money(q.stayTotal)}`,
    `Promedio por noche: ${money(q.averagePerNight)}`,
    `Incluye alojamiento, limpieza, servicio de check-in/check-out${pets > 0 && q.pets > 0 ? ` y ${pets === 1 ? 'mascota' : 'mascotas'}` : ''}.`,
  ]

  if (q.garage.requested) {
    lines.push('', `Cochera: ${money(q.garage.amount)}.`, `Total con cochera: ${money(q.garage.totalWithGarage)}`)
  }
  lines.push('', `Seña para reservar (${senaPct}%): ${senaText}`)

  const apart: string[] = []
  if (q.garage.offered && !q.garage.requested) apart.push(`Cochera opcional: ${money(q.garage.amount)}.`)
  if (q.deposit > 0) apart.push(`Depósito de garantía reembolsable: ${money(q.deposit)}.`)
  if (apart.length) lines.push('', ...apart)

  lines.push(
    '',
    ars ? 'Importes en pesos al día de hoy, sujetos a la cotización del dólar oficial.' : 'Importes en dólares estadounidenses.',
    'Disponibilidad sujeta a confirmación al reservar.',
  )
  return lines.join('\n')
}
