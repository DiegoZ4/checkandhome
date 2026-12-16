// Disponibilidad y cotización de una estadía (Buscador de disponibilidad).
// Es el ÚNICO cálculo que usan las vistas Tarjetas, Calendario, Detalle y la cotización
// que se copia para el huésped: mismo departamento + fechas + condiciones = mismos importes.
//
// Reglas:
// - Noches: desde la de entrada hasta la anterior a la salida (10 al 15 de enero = 5 noches;
//   el 15 puede entrar otro huésped).
// - Estados que impiden reservar (ocupan la noche): reserva CONFIRMADA, reserva PENDIENTE DE DNI
//   (vigente) y bloqueo de la Oficina en el calendario (Cerrado / Cerrado 24hs: dueños,
//   arreglos, etc.). Si coinciden varios, gana el más fuerte: confirmada > pendiente de DNI >
//   bloqueo. Para ofrecer la estadía, todas las noches tienen que estar libres.
// - PENDIENTE DE SEÑA (o pendiente sin tipo, anteriores a ese dato): la noche sigue libre; se
//   permite reservar con advertencia. CANCELADA y pendientes vencidas no cuentan.
//   Misma regla en el formulario de reserva (findOverlaps) y en el servidor (checkAvailability).
// - Precios base en USD: la tarifa de cada noche es la cargada en el calendario, con los
//   planes de tarifa de esa noche aplicados (variación, fin de semana, descuentos por
//   duración y proximidad; ver ratePlans.ts).
// - Planes: mínimo de noches / según día de entrada. Si no se cumple, no se puede ofrecer.
// - Cargos por estadía (una sola vez): limpieza y servicio de check-in/out según las
//   categorías del departamento, y mascotas (precio por mascota × cantidad).
// - Promedio por noche = total de la estadía / noches (incluye los cargos prorrateados).
// - Cochera aparte: total de la estadía, cochera y total con cochera.
// - Depósito de garantía aparte (reembolsable): no suma a ningún total.
// - Pesos: equivalente con la cotización vigente del sistema (USD 1 = ARS rate).

import { addDays, dateKey, getEntry, getEntryStatus, type RatePlan, type RatesMap } from './rates'
import { daysUntil, minNightsIssue, minNightsRule, planNightPrice, plansOf } from './ratePlans'
import { isBlockingPending, isPendingExpired, type Reservation } from './reservations'
import type { Property } from './properties'
import type { ChargeCategory, PetCharge } from './chargeCategories'

export type Unit = 'USD' | 'ARS'

/** Datos del sistema que necesita el cálculo (se cargan una vez y se reusan en todas las vistas). */
export interface AvailabilityData {
  rates: RatesMap
  reservations: Reservation[]
  categories: ChargeCategory[]
  petCharge: PetCharge
  /** Planes de tarifa (los que se aplican a cada noche están en RateEntry.planIds). */
  plans?: RatePlan[]
  /** Cotización vigente: pesos por dólar. null si todavía no se pudo obtener. */
  usdArs: number | null
}

export interface StayRequest {
  checkIn: string // YYYY-MM-DD
  checkOut: string // YYYY-MM-DD
  adults?: number
  minors?: number
  pets?: number
  garage?: boolean
}

export type NightIssue = 'reservada' | 'pendiente_dni' | 'bloqueada'

export interface StayQuote {
  nights: string[] // fechas de cada noche
  nightCount: number

  // Disponibilidad
  available: boolean // todas las noches libres
  occupied: { date: string; reason: NightIssue }[]
  /** Lo único que impide la estadía es una reserva pendiente de DNI (se muestra «No disponible»). */
  onlyPendingDni: boolean
  pendingCount: number // reservas pendientes vigentes que se superponen (de seña, de DNI o sin tipo)
  /** Las mismas, por tipo: de seña, de DNI y sin tipo (pendientes anteriores a ese dato). */
  pendingByKind: Record<PendingKind, number>
  fitsGuests: boolean // adultos + menores <= capacidad
  acceptsPets: boolean // pide mascotas y el depto las acepta (o no pide)

  // Planes de tarifa
  minNights: number // mínimo que exigen los planes (0 = sin mínimo)
  meetsMinNights: boolean
  minNightsIssue: string // por qué no se cumple ('' si se cumple)
  planEffects: string[] // reglas de precio aplicadas (para mostrar en la cotización)

  // Precio (todo en USD)
  nightly: { date: string; price: number | null; basePrice: number | null }[]
  missingRates: string[] // noches sin tarifa en el calendario
  lodging: number
  cleaning: number
  service: number
  pets: number
  stayTotal: number // alojamiento + cargos de la estadía
  averagePerNight: number // stayTotal / noches
  garage: { requested: boolean; offered: boolean; amount: number; totalWithGarage: number }
  deposit: number // reembolsable, aparte
  /** Hay cargos en pesos y falta la cotización para pasarlos a USD. */
  needsRate: boolean

  /** Se puede ofrecer: noches libres, con tarifa, capacidad y mascotas OK. */
  bookable: boolean
}

const num = (v: unknown) => (typeof v === 'number' ? v : parseFloat(String(v ?? ''))) || 0
const round2 = (v: number) => Math.round(v * 100) / 100

/** Fechas de las noches de la estadía (entrada incluida, salida excluida). */
export function stayNights(checkIn: string, checkOut: string): string[] {
  if (!checkIn || !checkOut || checkIn >= checkOut) return []
  const [y, m, d] = checkIn.split('-').map(Number)
  const out: string[] = []
  for (let day = new Date(y, m - 1, d); dateKey(day) < checkOut && out.length < 366; day = addDays(day, 1)) {
    out.push(dateKey(day))
  }
  return out
}

const overlaps = (aIn: string, aOut: string, bIn: string, bOut: string) => aIn < bOut && bIn < aOut

/**
 * Pasa un importe a USD. ARS se divide por la cotización; si falta la cotización
 * devuelve null (el que llama marca la cotización como incompleta).
 */
export function toUsd(amount: number, currency: string | undefined, usdArs: number | null): number | null {
  if (!amount) return 0
  if (currency === 'ARS') return usdArs ? amount / usdArs : null
  return amount
}

export type NightState = 'libre' | NightIssue

export interface NightInfo {
  state: NightState
  price: number | null // tarifa del calendario (USD), null si no hay
  reservation?: Reservation // la confirmada o pendiente de DNI que ocupa la noche
}

/**
 * Estado de una noche de un departamento (la regla de toda la app): ocupada por una reserva
 * CONFIRMADA, ocupada por una PENDIENTE DE DNI, bloqueada por la oficina (Cerrado / Cerrado
 * 24hs) o libre, en ese orden de prioridad. Las pendientes de seña no ocupan. `blocking`
 * permite pasar ya filtradas las reservas que ocupan (blockingOf) cuando se consultan muchas noches.
 */
export function nightInfo(
  property: Pick<Property, 'id'>,
  date: string,
  data: Pick<AvailabilityData, 'rates' | 'reservations'>,
  blocking: Reservation[] = blockingOf(property, data.reservations),
): NightInfo {
  const entry = getEntry(data.rates, String(property.id), date)
  const price = entry && entry.price > 0 ? entry.price : null
  const here = blocking.filter(r => r.checkInDate <= date && date < r.checkOutDate)
  const confirmed = here.find(r => r.status === 'CONFIRMADA')
  if (confirmed) return { state: 'reservada', price, reservation: confirmed }
  if (here.length) return { state: 'pendiente_dni', price, reservation: here[0] }
  if (entry && getEntryStatus(entry) !== 'abierto') return { state: 'bloqueada', price }
  return { state: 'libre', price }
}

/**
 * ¿La reserva ocupa sus noches (impide otra reserva en esas fechas)? Confirmada, o pendiente de
 * DNI vigente. Pendiente de seña / sin tipo, vencidas y canceladas no ocupan.
 */
export function blocksNights(r: Pick<Reservation, 'status' | 'pendienteDe' | 'pendingExpiresAt' | 'pendingNoExpiry'>, now: Date = new Date()): boolean {
  return r.status === 'CONFIRMADA' || isBlockingPending(r, now)
}

/** Reservas de un departamento que ocupan noches (confirmadas y pendientes de DNI vigentes). */
export function blockingOf(property: Pick<Property, 'id'>, reservations: Reservation[]): Reservation[] {
  const pid = String(property.id)
  return reservations.filter(r => String(r.propertyId) === pid && blocksNights(r))
}

/**
 * Reservas pendientes vigentes (no vencidas) de un departamento, de cualquier tipo. Las de
 * DNI además ocupan noches (blockingOf); las de seña sólo se marcan y se avisan.
 */
export function pendingOf(property: Pick<Property, 'id'>, reservations: Reservation[]): Reservation[] {
  const pid = String(property.id)
  return reservations.filter(r => r.status === 'PENDIENTE' && !isPendingExpired(r) && String(r.propertyId) === pid)
}

/** Tipo de pendiente: de seña, de DNI o sin especificar (pendientes anteriores a ese dato). */
export type PendingKind = 'SENA' | 'DNI' | 'OTRA'
export const pendingKindOf = (r: Pick<Reservation, 'pendienteDe'>): PendingKind =>
  r.pendienteDe === 'DNI' ? 'DNI' : r.pendienteDe === 'SENA' ? 'SENA' : 'OTRA'

/**
 * Estado de la estadía consultada según las reservas pendientes en esas fechas (vista Tarjetas
 * y detalle): con una pendiente de DNI no se permite una nueva reserva (ocupa las noches); con
 * una de seña (o sin tipo) se permite, con aviso. Si hay de los dos tipos, gana DNI.
 */
export type PendingStatus = 'DNI' | 'SENA' | 'LIBRE'
export function pendingStatusOf(q: Pick<StayQuote, 'pendingByKind'>): PendingStatus {
  if (q.pendingByKind.DNI > 0) return 'DNI'
  return q.pendingByKind.SENA + q.pendingByKind.OTRA > 0 ? 'SENA' : 'LIBRE'
}

export function quoteStay(property: Property, req: StayRequest, data: AvailabilityData): StayQuote {
  const pid = String(property.id)
  const nights = stayNights(req.checkIn, req.checkOut)
  const nightCount = nights.length

  // ---- Disponibilidad por noche ----
  const occupied: StayQuote['occupied'] = []
  const blocking = blockingOf(property, data.reservations)
  const nightly: StayQuote['nightly'] = []
  const missingRates: string[] = []
  let lodging = 0
  // Planes de tarifa de cada noche: mínimo de noches y precio.
  const allPlans = data.plans || []
  const byNight = nights.map(date => ({ date, plans: plansOf(getEntry(data.rates, pid, date)?.planIds, allPlans) }))
  const rule = minNightsRule(byNight)
  const planCtx = { nightCount, daysUntilCheckIn: daysUntil(req.checkIn, dateKey(new Date())) }
  const effects = new Set<string>()
  nights.forEach((date, i) => {
    const { state, price: basePrice } = nightInfo(property, date, data, blocking)
    if (state !== 'libre') occupied.push({ date, reason: state })
    let price = basePrice
    if (basePrice !== null && byNight[i].plans.length) {
      const r = planNightPrice(basePrice, date, byNight[i].plans, planCtx)
      price = round2(r.price)
      r.effects.forEach(e => effects.add(e))
    }
    nightly.push({ date, price, basePrice })
    if (price === null) missingRates.push(date)
    else lodging += price
  })
  const minIssue = minNightsIssue(nightCount, rule)
  const pendingInStay = pendingOf(property, data.reservations)
    .filter(r => overlaps(req.checkIn, req.checkOut, r.checkInDate, r.checkOutDate))
  const pendingCount = pendingInStay.length
  const pendingByKind: Record<PendingKind, number> = { SENA: 0, DNI: 0, OTRA: 0 }
  pendingInStay.forEach(r => { pendingByKind[pendingKindOf(r)]++ })

  // ---- Capacidad ----
  const guests = (req.adults ?? 1) + (req.minors ?? 0)
  const maxGuests = parseInt(property.maxGuests || '') || 0
  const fitsGuests = !maxGuests || guests <= maxGuests
  const petsWanted = req.pets ?? 0
  const maxPets = property.amenities?.mascotas ? parseInt(property.mascotasCantidad || '') || 0 : 0
  const acceptsPets = petsWanted === 0 || (!!property.amenities?.mascotas && (!maxPets || petsWanted <= maxPets))

  // ---- Cargos por estadía (una sola vez), en USD ----
  let needsRate = false
  const usd = (amount: number, currency: string | undefined) => {
    const v = toUsd(amount, currency, data.usdArs)
    if (v === null) needsRate = true
    return v ?? 0
  }
  const cat = (id?: string) => (id ? data.categories.find(c => String(c.id) === id) : undefined)
  const cleaningCat = cat(property.charges?.limpiezaCategoryId)
  const serviceCat = cat(property.charges?.servicioCategoryId)
  const cleaning = cleaningCat
    ? usd(cleaningCat.amount, cleaningCat.currency)
    : usd(num(property.charges?.limpieza), property.charges?.limpiezaCurrency || property.chargesCurrency)
  const service = serviceCat
    ? usd(serviceCat.amount, serviceCat.currency)
    : usd(num(property.charges?.servicio), property.charges?.servicioCurrency || property.chargesCurrency)
  const petUnit = data.petCharge.amount
    ? usd(num(data.petCharge.amount), data.petCharge.currency)
    : usd(num(property.charges?.mascotas), property.chargesCurrency)
  const pets = petsWanted > 0 ? petUnit * petsWanted : 0

  const stayTotal = lodging + cleaning + service + pets
  const averagePerNight = nightCount ? stayTotal / nightCount : 0

  // ---- Cochera (aparte) y depósito (aparte, reembolsable) ----
  const garageOffered = !!property.amenities?.cochera && num(property.charges?.cochera) > 0
  // Cochera y depósito se cargan siempre en USD.
  const garageAmount = garageOffered ? num(property.charges?.cochera) : 0
  const garageRequested = !!req.garage && garageOffered
  const deposit = num(property.charges?.deposito)

  const available = nightCount > 0 && occupied.length === 0
  return {
    nights,
    nightCount,
    available,
    occupied,
    onlyPendingDni: occupied.length > 0 && occupied.every(o => o.reason === 'pendiente_dni'),
    pendingCount,
    pendingByKind,
    fitsGuests,
    acceptsPets,
    minNights: rule.minNights,
    meetsMinNights: !minIssue,
    minNightsIssue: minIssue,
    planEffects: [...effects],
    nightly,
    missingRates,
    lodging: round2(lodging),
    cleaning: round2(cleaning),
    service: round2(service),
    pets: round2(pets),
    stayTotal: round2(stayTotal),
    averagePerNight: round2(averagePerNight),
    garage: {
      requested: garageRequested,
      offered: garageOffered,
      amount: round2(garageAmount),
      totalWithGarage: round2(stayTotal + (garageRequested ? garageAmount : 0)),
    },
    deposit: round2(deposit),
    needsRate,
    bookable: available && missingRates.length === 0 && fitsGuests && acceptsPets && !needsRate && !minIssue,
  }
}

// ---------- Mostrar importes ----------

/** Importe base en USD mostrado en la unidad elegida: "USD 510" / "$ 535.500". */
export function formatUnit(amountUsd: number, unit: Unit, usdArs: number | null): string {
  if (unit === 'ARS') {
    if (!usdArs) return '$ —'
    return `$ ${Math.round(amountUsd * usdArs).toLocaleString('es-AR')}`
  }
  return `USD ${amountUsd.toLocaleString('es-AR', { maximumFractionDigits: 2 })}`
}
