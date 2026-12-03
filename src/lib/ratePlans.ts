// Reglas de los planes de tarifa aplicados en el calendario (Tarifas y Disponibilidad →
// Calendario: cada noche puede tener uno o más planes, `RateEntry.planIds`).
// Sin dependencias del navegador: lo usan el buscador / cotización / formulario de reserva
// (quoteStay en availability.ts) y el servidor al guardar una reserva (repositories.ts).
//
// Reglas (cada una aplica a las noches que tienen el plan):
// - Mínimo de noches: si alguna noche de la estadía tiene el plan, la estadía tiene que
//   tener al menos esa cantidad de noches.
// - Según día: mínimo de noches según el día de la semana en que se ENTRA (la noche del
//   check-in tiene que tener el plan). Vacío o 0 = sin mínimo ese día.
// - Precios, sobre la tarifa de la noche en el calendario (se multiplican en este orden):
//   1. Variación del precio: + aumento / − reducción.
//   2. Aumento por fin de semana: noches de viernes y sábado.
//   3. Descuento por duración: la estadía tiene esa cantidad de noches o más (se toma la
//      duración más larga que se cumple).
//   4. Descuento por proximidad: faltan esa cantidad de días o menos para el check-in (se
//      toma la fila con menos días que se cumple).
//   Los cargos (limpieza, servicio, mascotas, cochera) no cambian.
// Si una noche tiene varios planes se aplican todos, y el mínimo es el mayor.

import type { RatePlan } from './rates'

// Claves de perDayNights, por getDay() (0 = domingo).
const DAY_KEYS = ['DOMINGO', 'LUNES', 'MARTES', 'MIERCOLES', 'JUEVES', 'VIERNES', 'SABADO']
const DAY_NAMES = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']

const pct = (v: unknown) => Math.max(0, parseFloat(String(v ?? '')) || 0)
const intOf = (v: unknown) => Math.max(0, parseInt(String(v ?? ''), 10) || 0)
const fmtPct = (v: number) => `${v.toLocaleString('es-AR', { maximumFractionDigits: 2 })}%`
const plural = (n: number) => `${n} noche${n === 1 ? '' : 's'}`

/** "2026-12-18" -> día de la semana (0 = domingo), en hora local. */
export function weekdayOf(date: string): number {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(y, m - 1, d).getDay()
}

/** Noches de una opción de "Descuento según la duración": "5 noches" = 5, "1 semana" = 7, "10 días" = 10. */
export function durationNights(duration: string): number {
  const n = intOf(duration)
  return /semana/i.test(duration) ? n * 7 : n
}

/** Días que faltan desde `today` (YYYY-MM-DD) hasta el check-in (0 = hoy). */
export function daysUntil(checkIn: string, today: string): number {
  const toUtc = (s: string) => {
    const [y, m, d] = s.split('-').map(Number)
    return Date.UTC(y, m - 1, d)
  }
  return Math.round((toUtc(checkIn) - toUtc(today)) / 86_400_000)
}

/** Noches de la estadía (check-in incluido, check-out excluido), como stayNights() del cliente. */
export function nightsBetween(checkIn: string, checkOut: string): string[] {
  if (!checkIn || !checkOut || checkIn >= checkOut) return []
  const [y, m, d] = checkIn.split('-').map(Number)
  const out: string[] = []
  for (let t = Date.UTC(y, m - 1, d); out.length < 366; t += 86_400_000) {
    const key = new Date(t).toISOString().slice(0, 10)
    if (key >= checkOut) break
    out.push(key)
  }
  return out
}

/** Planes de cada noche (en el orden de las noches). */
export type PlansByNight = { date: string; plans: RatePlan[] }[]

export function plansOf(planIds: string[] | undefined, plans: RatePlan[]): RatePlan[] {
  if (!planIds?.length) return []
  return planIds.map(id => plans.find(p => String(p.id) === String(id))).filter((p): p is RatePlan => !!p)
}

export interface MinNightsRule {
  minNights: number // 0 = sin mínimo
  reason: string // ej. "Plan Verano: mínimo 3 noches"
}

/** Mínimo de noches que exigen los planes de la estadía (el mayor). */
export function minNightsRule(nights: PlansByNight): MinNightsRule {
  let best: MinNightsRule = { minNights: 0, reason: '' }
  const consider = (n: number, reason: string) => {
    if (n > best.minNights) best = { minNights: n, reason }
  }
  nights.forEach(({ date, plans }, i) => {
    for (const p of plans) {
      if (p.hasMinNights) consider(intOf(p.minNights), `Plan ${p.name}: mínimo ${plural(intOf(p.minNights))}`)
      if (i === 0 && p.hasPerDayNights) {
        const wd = weekdayOf(date)
        const n = intOf(p.perDayNights?.[DAY_KEYS[wd]])
        consider(n, `Plan ${p.name}: entrando un ${DAY_NAMES[wd]}, mínimo ${plural(n)}`)
      }
    }
  })
  return best
}

/** Mensaje cuando la estadía no cumple el mínimo ('' si lo cumple). */
export function minNightsIssue(nightCount: number, rule: MinNightsRule): string {
  return rule.minNights > nightCount
    ? `${rule.reason} (la estadía tiene ${plural(nightCount)}).`
    : ''
}

export interface PlanPriceContext {
  nightCount: number
  daysUntilCheckIn: number
}

/**
 * Precio de una noche con los planes aplicados (USD). `effects` describe lo que se aplicó,
 * para mostrarlo en la cotización.
 */
export function planNightPrice(
  base: number,
  date: string,
  plans: RatePlan[],
  ctx: PlanPriceContext,
): { price: number; effects: string[] } {
  let factor = 1
  const effects: string[] = []
  const weekend = [5, 6].includes(weekdayOf(date)) // noches de viernes y sábado
  for (const p of plans) {
    const variation = pct(p.priceVariation)
    if (variation) {
      const down = p.priceVariationType === 'reduccion'
      factor *= down ? 1 - variation / 100 : 1 + variation / 100
      effects.push(`${p.name}: ${down ? '−' : '+'}${fmtPct(variation)} variación del precio`)
    }
    const surcharge = pct(p.weekendSurcharge)
    if (surcharge && weekend) {
      factor *= 1 + surcharge / 100
      effects.push(`${p.name}: +${fmtPct(surcharge)} fin de semana`)
    }
    if (p.hasStayDiscount) {
      const row = (p.stayDiscounts || [])
        .filter(r => durationNights(r.duration) > 0 && pct(r.percent) > 0 && ctx.nightCount >= durationNights(r.duration))
        .sort((a, b) => durationNights(b.duration) - durationNights(a.duration))[0]
      if (row) {
        factor *= 1 - Math.min(100, pct(row.percent)) / 100
        effects.push(`${p.name}: −${fmtPct(pct(row.percent))} por estadía de ${row.duration} o más`)
      }
    }
    const prox = (p.proximityDiscounts || [])
      .filter(r => String(r.days ?? '').trim() !== '' && pct(r.percent) > 0 && ctx.daysUntilCheckIn >= 0 && ctx.daysUntilCheckIn <= intOf(r.days))
      .sort((a, b) => intOf(a.days) - intOf(b.days))[0]
    if (prox) {
      factor *= 1 - Math.min(100, pct(prox.percent)) / 100
      effects.push(`${p.name}: −${fmtPct(pct(prox.percent))} por reservar con ${intOf(prox.days)} día${intOf(prox.days) === 1 ? '' : 's'} o menos de anticipación`)
    }
  }
  return { price: Math.max(0, base * factor), effects }
}
