import crypto from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { BadItemError, FieldSpec, ForbiddenItemError, fromRow, Item, toBigId, toRow } from './mapping'
import { Prisma } from '@/generated/prisma'
import { deletePhotosOf, linkPhotos, normalizePhotoList } from './photos'
import { deleteVideosOf, linkVideo } from './videos'
import { minNightsIssue, minNightsRule, nightsBetween, plansOf } from '@/lib/ratePlans'
import type { RatePlan } from '@/lib/rates'
import { canEnterManualAmount, canWaiveSena, isAdminType } from '@/lib/permissions'
import { isSinSenaChannel, missingDocuments, missingDocumentsText, PENDING_DNI_BLOCKED } from '@/lib/reservations'

/**
 * Repositorios por entidad. Todos exponen la misma interfaz:
 *  - list():   todos los registros, con la forma que usa la UI
 *  - apply():  upsert de algunos registros + borrado por id, en una transacción
 */
/** Quién guarda (para las reglas que dependen del tipo de usuario). */
export interface ApplyContext {
  userType: string | null
  /** Usuario que guarda (queda registrado en la reserva como «modificada por»). */
  userEmail?: string | null
}

export interface Collection {
  list(): Promise<Item[]>
  apply(ops: { upsert?: Item[]; delete?: string[] }, ctx?: ApplyContext): Promise<void>
}

// Delegados de Prisma tratados de forma genérica (cada repositorio define sus campos).
/* eslint-disable @typescript-eslint/no-explicit-any */
type Delegate = {
  findMany(args?: any): Promise<any[]>
  upsert(args: any): any
  deleteMany(args: any): any
}
/* eslint-enable @typescript-eslint/no-explicit-any */

function numericIdCollection(model: Delegate, spec: FieldSpec): Collection {
  return {
    async list() {
      const rows = await model.findMany({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
      return rows.map((r) => ({ id: Number(r.id), ...fromRow(r, spec) }))
    },
    async apply({ upsert = [], delete: del = [] }) {
      const writes = upsert.map((item) => {
        const id = toBigId(item.id)
        const data = toRow(item, spec, ['id'])
        return model.upsert({ where: { id }, create: { id, ...data }, update: data })
      })
      const ids = del.map(toBigId)
      if (ids.length) writes.push(model.deleteMany({ where: { id: { in: ids } } }))
      await prisma.$transaction(writes)
    },
  }
}

// ---------- Propiedades ----------

const propertyRows = numericIdCollection(prisma.property as unknown as Delegate, {
  str: [
    'category', 'name', 'zona', 'address', 'number', 'floor', 'apartment', 'description',
    'bedrooms', 'bathrooms', 'maxGuests', 'propertyType', 'ambientes',
    'checkInFrom', 'checkInTo', 'checkOutFrom', 'checkOutTo',
    'mtsDelMar', 'mascotasCantidad', 'chargesCurrency',
    'wifiNetwork', 'wifiPassword', 'keysCount', 'keyCode', 'bookingId', 'airbnbId',
  ],
  json: { beds: {}, amenities: {}, charges: {}, bank: {}, photos: [] },
  bool: { electronicKey: false, enabled: true, eliminado: false },
  date: ['createdAt'],
  ndate: ['deletedAt'],
})

// Las fotos en base64 se pasan a la tabla `photos` (la propiedad guarda sólo URLs),
// se asocian a la propiedad y se borran las que ya no usa. Al borrar una propiedad
// definitivamente se borran sus fotos.
export const properties: Collection = {
  list: () => propertyRows.list(),
  async apply({ upsert = [], delete: del = [] }) {
    const normalized: Item[] = []
    for (const item of upsert) {
      toBigId(item.id) // valida antes de guardar fotos
      normalized.push({ ...item, photos: await normalizePhotoList(item.photos, String(item.id)) })
    }
    await propertyRows.apply({ upsert: normalized, delete: del })
    for (const item of normalized) await linkPhotos(String(item.id), item.photos as string[])
    await deletePhotosOf(del)
  },
}

// ---------- Reservas ----------

const reservationSpec: FieldSpec = {
  str: [
    'status', 'propertyId', 'propertyName', 'checkInDate', 'checkOutDate', 'checkInTime', 'checkOutTime',
    'firstName', 'lastName', 'phone', 'docType', 'dni', 'attachmentName', 'paymentProofName', 'videoName',
    'videoUrl', 'observaciones', 'currency', 'channel', 'condition', 'cocheraId',
  ],
  int: ['guests', 'nights', 'mascotasQty'],
  float: [
    'valorNoches', 'mascotasValue', 'cocheraValue', 'descuento', 'totalNeto', 'cargos', 'totalBruto',
    'senaPct', 'senaValue', 'restante',
  ],
  bool: {
    hasAttachment: false, dniException: false, senaException: false, hasPaymentProof: false,
    hasVideo: false, mascotasEnabled: false, cocheraEnabled: false,
  },
  date: ['createdAt'],
}
const reservationRows = numericIdCollection(prisma.reservation as unknown as Delegate, reservationSpec)

/**
 * Auditoría de la reserva (columna `extra`), la pone SIEMPRE el servidor (lo que mande el
 * navegador se descarta): última modificación y su usuario, y el momento en que pasó a
 * Pendiente de DNI y a Confirmada (la última vez que entró a ese estado). Sólo cuenta como
 * modificación un guardado que cambia algo de la reserva.
 */
const AUDIT_KEYS = ['modificadoAt', 'modificadoPor', 'pendienteDniAt', 'confirmadaAt'] as const

/** JSON con las claves ordenadas (para comparar sin depender del orden). */
const stable = (v: unknown): string => JSON.stringify(v, (_k, x) =>
  x && typeof x === 'object' && !Array.isArray(x) && !(x instanceof Date)
    ? Object.fromEntries(Object.entries(x as Item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    : x)

const withoutAudit = (extra: unknown): Item => {
  const e: Item = { ...((extra && typeof extra === 'object' ? extra : {}) as Item) }
  for (const k of AUDIT_KEYS) delete e[k]
  return e
}

/** ¿La reserva que llega cambia algo respecto de la guardada? (sin contar la auditoría) */
function reservationChanged(prev: Item, item: Item): boolean {
  const data = toRow(item, reservationSpec, ['id']) as Item
  for (const [k, v] of Object.entries(data)) {
    if (k === 'extra') continue
    const a = prev[k] instanceof Date ? (prev[k] as Date).toISOString() : prev[k]
    const b = v instanceof Date ? v.toISOString() : v
    if (stable(a ?? null) !== stable(b ?? null)) return true
  }
  const extra = data.extra && data.extra !== Prisma.DbNull ? data.extra : {}
  return stable(withoutAudit(prev.extra)) !== stable(withoutAudit(extra))
}

/**
 * Agrega la auditoría a las reservas que se guardan y descarta las que llegan sin cambios
 * (reenvíos de la sincronización): ésas no se reescriben ni cuentan como modificación.
 */
async function stampAudit(items: Item[], ctx?: ApplyContext): Promise<Item[]> {
  if (!items.length) return items
  const prevRows = await prisma.reservation.findMany({ where: { id: { in: items.map((i) => toBigId(i.id)) } } })
  const prevById = new Map(prevRows.map((r) => [String(r.id), r as unknown as Item]))
  const now = new Date().toISOString()
  const out: Item[] = []
  for (const item of items) {
    const prev = prevById.get(String(toBigId(item.id)))
    if (prev && !reservationChanged(prev, item)) continue
    const prevExtra = (prev?.extra || {}) as Item
    const isDni = item.status === 'PENDIENTE' && item.pendienteDe === 'DNI'
    const wasDni = prev?.status === 'PENDIENTE' && prevExtra.pendienteDe === 'DNI'
    out.push({
      ...item,
      modificadoAt: now,
      modificadoPor: ctx?.userEmail || undefined,
      pendienteDniAt: isDni && !wasDni ? now : (prevExtra.pendienteDniAt as string | undefined) ?? undefined,
      confirmadaAt: item.status === 'CONFIRMADA' && prev?.status !== 'CONFIRMADA'
        ? now : (prevExtra.confirmadaAt as string | undefined) ?? undefined,
    })
  }
  return out
}

// El video subido (tabla `videos` + archivo) se asocia a la reserva al guardarla; si la
// reserva cambia de video o se borra, el anterior se elimina.
const shortDate = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`

/**
 * Pendiente vencida (mismo criterio que isPendingExpired en reservations.ts). El vencimiento se
 * guarda como fecha y hora local de Argentina sin zona ("2026-12-01T18:00"): se lee en UTC−3
 * para no depender de la zona horaria del servidor.
 */
function pendingExpired(extra: Item, now = Date.now()): boolean {
  if (extra.pendingNoExpiry || !extra.pendingExpiresAt) return false
  const v = String(extra.pendingExpiresAt)
  const withZone = /([zZ]|[+-]\d\d:?\d\d)$/.test(v) ? v : `${v.length === 16 ? `${v}:00` : v}-03:00`
  const t = Date.parse(withZone)
  return Number.isFinite(t) && t <= now
}

/** Pendiente de DNI vigente: ocupa sus noches igual que una confirmada. */
const isBlockingPendingRow = (r: { status: string; extra: unknown }) => {
  const extra = (r.extra || {}) as Item
  return r.status === 'PENDIENTE' && extra.pendienteDe === 'DNI' && !pendingExpired(extra)
}

/**
 * Verifica la disponibilidad antes de guardar (misma regla que el buscador y el formulario):
 * la propiedad (y la cochera, si se pidió) no puede tener otra reserva CONFIRMADA ni otra
 * PENDIENTE DE DNI vigente que se cruce con las fechas. Las pendientes de seña (o sin tipo),
 * las vencidas y las canceladas no ocupan. El día de check-out queda libre. Si la reserva ya
 * existía y no cambió estado / tipo de pendiente / propiedad / cochera / fechas, no se vuelve
 * a verificar (para poder editar otros datos de reservas viejas).
 * ignoreIds: reservas que se cancelan o se borran en el mismo guardado (pendientes
 * superpuestas al confirmar, o la original de un Cambio de Depto): no cuentan como ocupadas.
 */
async function checkAvailability(item: Item, ignoreIds: bigint[] = [], opts: { minNights?: boolean } = {}) {
  if (item.status === 'CANCELADA') return
  const id = toBigId(item.id)
  const propertyId = String(item.propertyId ?? '')
  const checkIn = String(item.checkInDate ?? '')
  const checkOut = String(item.checkOutDate ?? '')
  if (!propertyId || !checkIn || !checkOut) return
  if (checkIn >= checkOut) throw new BadItemError('El check-out debe ser posterior al check-in.')

  const prev = await prisma.reservation.findUnique({ where: { id } })
  // Al confirmar una pendiente (o pasarla de seña a DNI) se vuelve a verificar: otra pudo
  // ocupar esas noches mientras tanto.
  const kindOf = (status: unknown, pendienteDe: unknown) => (status === 'PENDIENTE' ? pendienteDe ?? null : null)
  const sameDates = !!prev && prev.status === item.status &&
    kindOf(prev.status, ((prev.extra || {}) as Item).pendienteDe) === kindOf(item.status, item.pendienteDe) &&
    prev.checkInDate === checkIn && prev.checkOutDate === checkOut
  const range = { id: { notIn: [id, ...ignoreIds] }, checkInDate: { lt: checkOut }, checkOutDate: { gt: checkIn } }
  const who = (r: { firstName: string; lastName: string; checkInDate: string; checkOutDate: string }) =>
    `del ${shortDate(r.checkInDate)} al ${shortDate(r.checkOutDate)} (${`${r.firstName} ${r.lastName}`.trim() || 'sin nombre'})`
  // Primero la confirmada (prioridad en el mensaje), después la pendiente de DNI.
  const clashIn = async (where: Record<string, unknown>) => {
    const confirmed = await prisma.reservation.findFirst({ where: { ...range, ...where, status: 'CONFIRMADA' } })
    if (confirmed) return { r: confirmed, dni: false }
    const pending = await prisma.reservation.findMany({ where: { ...range, ...where, status: 'PENDIENTE' } })
    const dni = pending.find(isBlockingPendingRow)
    return dni ? { r: dni, dni: true } : null
  }

  if (!(sameDates && prev!.propertyId === propertyId)) {
    const clash = await clashIn({ propertyId })
    if (clash?.dni) {
      throw new BadItemError(`${PENDING_DNI_BLOCKED} ${clash.r.propertyName || 'La propiedad'}: reserva ${who(clash.r)}. No se guardaron los cambios.`)
    }
    if (clash) {
      throw new BadItemError(
        `${clash.r.propertyName || 'La propiedad'} ya está reservada ${who(clash.r)}. No se guardaron los cambios.`,
      )
    }
  }

  const cocheraId = item.cocheraEnabled ? String(item.cocheraId ?? '') : ''
  if (cocheraId && !(sameDates && prev!.cocheraEnabled && prev!.cocheraId === cocheraId)) {
    const clash = await clashIn({ cocheraEnabled: true, cocheraId })
    if (clash?.dni) {
      throw new BadItemError(`La cochera tiene una reserva pendiente de DNI ${who(clash.r)}: no es posible realizar una nueva reserva. No se guardaron los cambios.`)
    }
    if (clash) throw new BadItemError(`La cochera ya está reservada ${who(clash.r)}. No se guardaron los cambios.`)
  }

  // Planes de tarifa del calendario: mínimo de noches (general y según el día de entrada).
  // Sólo para estadías nuevas o con otra propiedad / fechas: una reserva ya guardada no se
  // bloquea por un plan que se aplicó después.
  const sameStay = !!prev && prev.propertyId === propertyId && prev.checkInDate === checkIn && prev.checkOutDate === checkOut
  // Cambio de Depto: la reubicación no se bloquea por el mínimo de noches.
  if (opts.minNights !== false && !sameStay && item.channel !== 'CAMBIO_DEPTO') {
    const nights = nightsBetween(checkIn, checkOut)
    const entries = await prisma.rateEntry.findMany({ where: { propertyId, date: { gte: checkIn, lt: checkOut } } })
    const idsOf = (v: unknown) => (Array.isArray(v) ? v.map(String) : [])
    const planIds = new Set(entries.flatMap((e) => idsOf(e.planIds)))
    if (planIds.size) {
      const plans = (await ratePlans.list()).filter((p) => planIds.has(String(p.id))) as unknown as RatePlan[]
      const byNight = nights.map((date) => ({
        date,
        plans: plansOf(idsOf(entries.find((e) => e.date === date)?.planIds), plans),
      }))
      const issue = minNightsIssue(nights.length, minNightsRule(byNight))
      if (issue) throw new BadItemError(`${issue} No se guardaron los cambios.`)
    }
  }
}

const r2 = (v: number) => Math.round(v * 100) / 100

/**
 * Importe manual (Valor Reserva): sólo un Admin puede ingresarlo, cambiarlo o quitarlo, aunque
 * se arme la solicitud a mano. Reservas puede editar otros datos de una reserva con importe
 * manual mientras lo deje igual. El Total BRUTO tiene que ser el importe ingresado (+ los extras).
 */
async function checkManualAmount(item: Item, ctx?: ApplyContext) {
  const manual = item.importeModo === 'MANUAL'
  if (manual) {
    if (item.channel !== 'DIRECTA' && item.channel !== 'CAMBIO_DEPTO') {
      throw new BadItemError('El importe manual sólo se usa en Directa y Cambio de Depto. No se guardaron los cambios.')
    }
    const total = Number(item.importeTotal)
    if (!(total > 0)) throw new BadItemError('Falta el importe bruto total manual. No se guardaron los cambios.')
    // Los extras manuales se suman encima del importe.
    const extras = Number(item.extrasValue ?? 0) || 0
    if (Math.abs(r2(Number(item.totalBruto)) - r2(total + extras)) > 0.005) {
      throw new BadItemError('El Total BRUTO no coincide con el importe manual. No se guardaron los cambios.')
    }
  }
  if (canEnterManualAmount(ctx?.userType)) return
  const prev = await prisma.reservation.findUnique({ where: { id: toBigId(item.id) }, select: { extra: true, currency: true } })
  const prevExtra = (prev?.extra || {}) as Item
  const prevManual = prevExtra.importeModo === 'MANUAL'
  if (!manual && !prevManual) return
  // Una reserva vieja en pesos pasa a la base en dólares al editarla: su importe en USD es el de
  // pesos ÷ la cotización con que se convirtió (la registrada, o la que manda el formulario).
  const toUsd = prev?.currency === 'PESOS' && !prevExtra.montosEnUsd && !!item.montosEnUsd
  const rate = Number(prevExtra.exchangeRate) || Number(item.exchangeRate)
  const prevTotal = toUsd ? (rate > 0 ? Number(prevExtra.importeTotal) / rate : NaN) : Number(prevExtra.importeTotal)
  if (!manual || !prevManual || !(Math.abs(Number(item.importeTotal) - prevTotal) < 0.01)) {
    throw new ForbiddenItemError('Sólo un Admin puede ingresar o cambiar el importe manual de una reserva. No se guardaron los cambios.')
  }
}

/**
 * Importes de la reserva: ninguno negativo (valor noches incluido), descuento entre 0 y 100 % y
 * extras válidos (con importe, la descripción es obligatoria).
 */
function checkAmounts(item: Item) {
  const fields: [string, string][] = [
    ['valorNoches', 'El valor noches'], ['importeTotal', 'El importe'], ['mascotasValue', 'El valor de mascotas'],
    ['totalBruto', 'El Total BRUTO'], ['totalNeto', 'El Total NETO'], ['totalPagar', 'El total a pagar'],
    ['senaValue', 'La seña'], ['senaRecibida', 'La seña recibida'], ['senaRecibidaMonto', 'La seña recibida'],
    ['garantia', 'La garantía'], ['extrasValue', 'El importe del extra'], ['extrasMonto', 'El importe del extra'],
  ]
  for (const [key, label] of fields) {
    const v = item[key]
    if (v != null && v !== '' && Number(v) < 0) throw new BadItemError(`${label} no puede ser negativo. No se guardaron los cambios.`)
  }
  // Lo recibido no puede superar el total a pagar (reservas con totales V11).
  if (item.totalPagar != null && item.totalPagar !== '' && Number(item.senaRecibida ?? 0) > Number(item.totalPagar) + 0.005) {
    throw new BadItemError('La seña recibida supera el total a pagar. No se guardaron los cambios.')
  }
  // Moneda en que se recibió la seña: pesos o dólares (las reservas viejas no la tienen).
  if (item.senaRecibidaMoneda != null && item.senaRecibidaMoneda !== 'ARS' && item.senaRecibidaMoneda !== 'USD') {
    throw new BadItemError('La moneda de la seña recibida tiene que ser pesos o dólares. No se guardaron los cambios.')
  }
  // Extras manuales: importe numérico, moneda ARS / USD y descripción si el importe es mayor a cero.
  for (const key of ['extrasValue', 'extrasMonto']) {
    const v = item[key]
    if (v != null && v !== '' && !Number.isFinite(Number(v))) {
      throw new BadItemError('El importe del extra no es válido. No se guardaron los cambios.')
    }
  }
  if (item.extrasMoneda != null && item.extrasMoneda !== 'ARS' && item.extrasMoneda !== 'USD') {
    throw new BadItemError('La moneda del extra tiene que ser ARS o USD. No se guardaron los cambios.')
  }
  // El valor en USD tiene que salir del importe cargado: en dólares, el mismo; en pesos, ÷ la
  // cotización aplicada (que tiene que estar registrada).
  const extrasUsd = Number(item.extrasValue ?? 0)
  if (extrasUsd > 0 && item.extrasMonto != null && item.extrasMonto !== '') {
    const monto = Number(item.extrasMonto)
    if (item.extrasMoneda === 'ARS') {
      const rate = Number(item.extrasCotizacion)
      if (!(rate > 0)) throw new BadItemError('Falta la cotización aplicada al extra en pesos. No se guardaron los cambios.')
      if (Math.abs(monto / rate - extrasUsd) > 0.01) {
        throw new BadItemError('El extra no coincide con su importe y la cotización aplicada. No se guardaron los cambios.')
      }
    } else if (Math.abs(monto - extrasUsd) > 0.01) {
      throw new BadItemError('El extra no coincide con su importe en dólares. No se guardaron los cambios.')
    }
  }
  const extrasDescripcion = typeof item.extrasDescripcion === 'string' ? item.extrasDescripcion.trim() : ''
  if ((Number(item.extrasValue ?? 0) > 0 || Number(item.extrasMonto ?? 0) > 0) && !extrasDescripcion) {
    throw new BadItemError('Falta la descripción del extra (es obligatoria cuando tiene importe). No se guardaron los cambios.')
  }
  const descuento = Number(item.descuento ?? 0)
  if (descuento < 0 || descuento > 100) throw new BadItemError('El descuento tiene que estar entre 0 y 100%. No se guardaron los cambios.')
}

/**
 * Sin seña: Airbnb lo permite sin autorización; en los demás canales sólo un Admin puede
 * marcarlo. Reservas puede editar otros datos de una reserva ya autorizada (mismo canal).
 */
async function checkSenaException(item: Item, ctx?: ApplyContext) {
  if (!item.senaException || canWaiveSena(ctx?.userType, String(item.channel ?? ''))) return
  const prev = await prisma.reservation.findUnique({ where: { id: toBigId(item.id) }, select: { senaException: true, channel: true } })
  if (prev?.senaException && prev.channel === item.channel) return
  throw new ForbiddenItemError('Sólo un Admin puede autorizar una reserva sin seña (en Airbnb no hace falta). No se guardaron los cambios.')
}

/**
 * Documentación: CONFIRMADA sólo con el DNI del titular (o «No pedir DNI» autorizado por un
 * Admin) y el comprobante de pago. Las reservas que ya estaban confirmadas siguen editándose
 * mientras no se les quite un archivo que tenían.
 */
async function checkDocuments(item: Item, ctx?: ApplyContext) {
  const prev = await prisma.reservation.findUnique({
    where: { id: toBigId(item.id) },
    select: { status: true, hasAttachment: true, hasPaymentProof: true, dniException: true, channel: true },
  })
  if (item.dniException && !prev?.dniException && !isAdminType(ctx?.userType)) {
    throw new ForbiddenItemError('Sólo un Admin puede autorizar una reserva sin DNI. No se guardaron los cambios.')
  }
  if (item.status !== 'CONFIRMADA') return
  const missing = missingDocuments(item)
  if (!missing.length) return
  if (prev?.status === 'CONFIRMADA') {
    const before = missingDocuments(prev)
    if (missing.every((d) => before.includes(d))) return
  }
  throw new BadItemError(`No se puede confirmar la reserva: falta ${missingDocumentsText(missing)}. No se guardaron los cambios.`)
}

/**
 * Importación de reservas desde la planilla (Reservas → Importar, sólo Admin). Son reservas ya
 * tomadas antes de usar el sistema: figuran con el estado de la planilla aunque no tengan el DNI
 * ni el comprobante cargados, y no se les aplica el mínimo de noches de los planes. Sí se
 * controla que sean nuevas y que las confirmadas no se superpongan con las guardadas ni entre
 * ellas. Todo o nada (una transacción).
 */
/** Bloqueo del calendario de la importación: cierra las noches [checkIn, checkOut). */
export interface ImportBlockInput {
  propertyId: string
  checkIn: string
  checkOut: string
}

const nameKey = (v: unknown) => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
  .replace(/[^A-Z0-9]+/g, ' ').trim()

function nightsOf(checkIn: string, checkOut: string): string[] {
  const out: string[] = []
  const day = new Date(`${checkIn}T00:00:00Z`)
  for (let key = checkIn; key < checkOut && out.length <= 400; ) {
    out.push(key)
    day.setUTCDate(day.getUTCDate() + 1)
    key = day.toISOString().slice(0, 10)
  }
  return out
}

/**
 * Importación de la planilla de reservas (sólo Admin, todo o nada en las validaciones):
 * - cocheras: cocheras nuevas (sólo nombre) que usan las reservas de la importación;
 * - items: reservas nuevas;
 * - blocks: noches que se cierran en el calendario (filas sin huésped: dueños, arreglos…);
 *   una noche ya cargada conserva su precio y sus planes, una nueva queda sin precio.
 */
export async function importReservations(items: Item[], ctx: ApplyContext,
  extra: { cocheras?: Item[]; blocks?: ImportBlockInput[] } = {}) {
  if (!isAdminType(ctx.userType)) throw new ForbiddenItemError('Sólo un Admin puede importar reservas.')
  const cocheras = extra.cocheras ?? []
  const blocks = extra.blocks ?? []
  if (!items.length && !blocks.length) throw new BadItemError('No hay reservas ni bloqueos para importar.')
  const ids = items.map((i) => toBigId(i.id))
  if (new Set(ids.map(String)).size !== ids.length) throw new BadItemError('Hay reservas repetidas en la importación.')
  const taken = ids.length ? await prisma.reservation.count({ where: { id: { in: ids } } }) : 0
  if (taken) throw new BadItemError('Algunas reservas de la importación ya existen. Volvé a abrir el archivo.')

  // Cocheras nuevas: sólo cocheras, con nombre, ids nuevos y sin repetir el nombre de una guardada.
  const activeProps = await prisma.property.findMany({ where: { eliminado: false }, select: { id: true, name: true } })
  const activeNames = new Set(activeProps.map((p) => nameKey(p.name)))
  const cocheraIds = cocheras.map((c) => toBigId(c.id))
  if (cocheraIds.length && await prisma.property.count({ where: { id: { in: cocheraIds } } })) {
    throw new BadItemError('Alguna cochera nueva de la importación ya existe. Volvé a abrir el archivo.')
  }
  for (const c of cocheras) {
    if (c.category !== 'cochera' || !nameKey(c.name)) throw new BadItemError('Cochera nueva inválida.')
    if (activeNames.has(nameKey(c.name))) throw new BadItemError(`Ya existe una propiedad «${c.name}»: vinculala en lugar de crearla.`)
    activeNames.add(nameKey(c.name))
  }

  // Bloqueos: propiedad guardada y fechas válidas.
  const propIds = new Set(activeProps.map((p) => String(p.id)))
  const nights = new Map<string, { propertyId: string; date: string }>()
  for (const b of blocks) {
    const propertyId = String(b?.propertyId ?? '')
    const checkIn = String(b?.checkIn ?? ''), checkOut = String(b?.checkOut ?? '')
    if (!propIds.has(propertyId)) throw new BadItemError('Un bloqueo de la importación es de una propiedad que no existe.')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(checkIn) || !/^\d{4}-\d{2}-\d{2}$/.test(checkOut) || checkOut <= checkIn) {
      throw new BadItemError('Un bloqueo de la importación tiene fechas inválidas.')
    }
    const list = nightsOf(checkIn, checkOut)
    if (list.length > 400) throw new BadItemError('Un bloqueo de la importación es de más de 400 noches.')
    for (const date of list) nights.set(`${propertyId}|${date}`, { propertyId, date })
  }

  for (const item of items) {
    // Airbnb va sin seña (regla del cliente); en los demás canales la importación no autoriza excepciones.
    if (item.dniException || (item.senaException && !isSinSenaChannel(item.channel))) {
      throw new BadItemError('La importación no autoriza excepciones de DNI ni de seña.')
    }
    checkAmounts(item)
    await checkManualAmount(item, ctx)
    await checkAvailability(item, [], { minNights: false })
  }
  // Confirmadas de la misma importación que se superponen (el check-out queda libre).
  const confirmed = items.filter((i) => i.status === 'CONFIRMADA')
  for (const [n, a] of confirmed.entries()) {
    const b = confirmed.slice(n + 1).find((x) => String(x.propertyId) === String(a.propertyId) &&
      String(x.checkInDate) < String(a.checkOutDate) && String(x.checkOutDate) > String(a.checkInDate))
    if (b) {
      throw new BadItemError(`${a.propertyName || 'Una propiedad'}: dos reservas de la importación se superponen ` +
        `(${shortDate(String(a.checkInDate))}–${shortDate(String(a.checkOutDate))} y ${shortDate(String(b.checkInDate))}–${shortDate(String(b.checkOutDate))}).`)
    }
  }
  const withCochera = confirmed.filter((i) => i.cocheraEnabled && i.cocheraId)
  for (const [n, a] of withCochera.entries()) {
    const b = withCochera.slice(n + 1).find((x) => String(x.cocheraId) === String(a.cocheraId) &&
      String(x.checkInDate) < String(a.checkOutDate) && String(x.checkOutDate) > String(a.checkInDate))
    if (b) throw new BadItemError('Dos reservas de la importación usan la misma cochera en fechas que se superponen.')
  }

  if (cocheras.length) await properties.apply({ upsert: cocheras.map((c) => ({ ...c, photos: [], eliminado: false })) })
  if (items.length) await reservationRows.apply({ upsert: await stampAudit(items, ctx) })
  if (nights.size) {
    await prisma.$transaction([...nights.values()].map(({ propertyId, date }) => prisma.rateEntry.upsert({
      where: { propertyId_date: { propertyId, date } },
      create: { propertyId, date, price: 0, available: false, status: 'cerrado', closedUntil: null, planIds: [], extra: {} },
      update: { available: false, status: 'cerrado', closedUntil: null },
    })))
  }
}

export const reservations: Collection = {
  // Última modificación: la registrada; las reservas de antes de la auditoría usan la fecha en
  // que se escribió la fila por última vez (updatedAt). Usuario y cambios de estado: sin dato.
  async list() {
    const rows = await prisma.reservation.findMany({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
    return rows.map((r) => {
      const item: Item = { id: Number(r.id), ...fromRow(r as unknown as Item, reservationSpec) }
      if (!item.modificadoAt) item.modificadoAt = r.updatedAt.toISOString()
      return item
    })
  },
  async apply({ upsert = [], delete: del = [] }, ctx) {
    for (const item of upsert) {
      checkAmounts(item)
      await checkManualAmount(item, ctx)
      await checkSenaException(item, ctx)
      await checkDocuments(item, ctx)
    }
    const freed = [...upsert.filter((i) => i.status === 'CANCELADA').map((i) => toBigId(i.id)), ...del.map(toBigId)]
    for (const item of upsert) await checkAvailability(item, freed)
    await reservationRows.apply({ upsert: await stampAudit(upsert, ctx), delete: del })
    for (const item of upsert) await linkVideo(String(item.id), item.videoUrl)
    await deleteVideosOf(del)
  },
}

// ---------- Gastos ----------

export const expenses = numericIdCollection(prisma.expense as unknown as Delegate, {
  str: ['description', 'date', 'category', 'unit'],
  nstr: ['receipt'],
  float: ['amount'],
  date: ['createdAt'],
})

// ---------- Inventario ----------

export const inventory = numericIdCollection(prisma.inventoryItem as unknown as Delegate, {
  str: ['name', 'category', 'unit', 'location'],
  nstr: ['supplier', 'lastRestocked'],
  float: ['currentStock', 'minStock', 'maxStock', 'cost'],
  date: ['createdAt'],
})

// ---------- Categorías de cargos (Limpieza / Servicio) ----------

export const chargeCategories = numericIdCollection(prisma.chargeCategory as unknown as Delegate, {
  str: ['type', 'name', 'zona', 'description', 'currency'],
  float: ['amount'],
  date: ['createdAt'],
})

// ---------- Planes de tarifa ----------

const ratePlanSpec: FieldSpec = {
  str: ['name', 'description', 'priceVariation', 'priceVariationType', 'weekendSurcharge'],
  nstr: ['color'],
  int: ['minNights'],
  bool: { hasMinNights: false, hasPerDayNights: false, hasStayDiscount: false },
  json: { perDayNights: {}, stayDiscounts: [], proximityDiscounts: [] },
  date: ['createdAt'],
}

export const ratePlans: Collection = {
  async list() {
    const rows = await prisma.ratePlan.findMany({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
    return rows.map((r) => ({ id: r.id, ...fromRow(r as unknown as Item, ratePlanSpec) }))
  },
  async apply({ upsert = [], delete: del = [] }) {
    const writes = upsert.map((item) => {
      const id = String(item.id ?? '')
      if (!id) throw new BadItemError('Plan sin id')
      const data = toRow(item, ratePlanSpec, ['id']) as Parameters<typeof prisma.ratePlan.create>[0]['data']
      return prisma.ratePlan.upsert({ where: { id }, create: { ...data, id }, update: data })
    })
    await prisma.$transaction([...writes, prisma.ratePlan.deleteMany({ where: { id: { in: del } } })])
  },
}

// ---------- Calendario de tarifas ----------
// Cada ítem es { propertyId, date, price, available, status?, closedUntil?, planIds }.
// Su id en el protocolo es "propertyId|date".

const rateSpec: FieldSpec = {
  float: ['price'],
  bool: { available: true },
  nstr: ['status', 'closedUntil'],
  json: { planIds: [] },
}

function splitRateId(id: string) {
  const i = id.lastIndexOf('|')
  if (i <= 0) throw new BadItemError(`ID de tarifa inválido: ${id}`)
  return { propertyId: id.slice(0, i), date: id.slice(i + 1) }
}

/** Precio de una noche de la planilla de precios. */
export interface RateImportInput {
  propertyId: string
  date: string
  price: number
}

/**
 * Importación de precios del calendario (permiso rates.edit; la ruta lo controla). Valida todo
 * antes de guardar y guarda en una sola transacción. Sólo cambia el precio: la disponibilidad y
 * los planes de cada noche se conservan; una noche nueva queda abierta y sin planes.
 */
export async function importRates(input: RateImportInput[]) {
  if (!input.length) throw new BadItemError('No hay precios para importar.')
  if (input.length > 100000) throw new BadItemError('Demasiados precios en una importación (máximo 100.000).')
  const props = await prisma.property.findMany({ where: { eliminado: false }, select: { id: true, category: true } })
  const alojamientos = new Set(props.filter((p) => (p.category || 'alojamiento') === 'alojamiento').map((p) => String(p.id)))
  const items = new Map<string, RateImportInput>()
  for (const it of input) {
    const propertyId = String(it?.propertyId ?? '')
    const date = String(it?.date ?? '')
    const price = Number(it?.price)
    if (!alojamientos.has(propertyId)) throw new BadItemError('Un precio de la importación es de un alojamiento que no existe.')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new BadItemError(`Fecha inválida en la importación: ${date}`)
    if (!Number.isFinite(price) || price <= 0 || price > 1_000_000) throw new BadItemError(`Precio inválido en la importación: ${it?.price}`)
    items.set(`${propertyId}|${date}`, { propertyId, date, price: Math.round(price * 100) / 100 })
  }
  // Noches que ya existen: sólo se actualiza el precio; las demás se crean juntas (mucho más
  // rápido que una consulta por noche en un año entero de todos los alojamientos).
  const propertyIds = [...new Set([...items.values()].map((i) => i.propertyId))]
  const existing = new Set((await prisma.rateEntry.findMany({
    where: { propertyId: { in: propertyIds } }, select: { propertyId: true, date: true },
  })).map((e) => `${e.propertyId}|${e.date}`))
  const toCreate = [...items.entries()].filter(([k]) => !existing.has(k)).map(([, i]) => i)
  const toUpdate = [...items.entries()].filter(([k]) => existing.has(k)).map(([, i]) => i)
  await prisma.$transaction([
    ...(toCreate.length ? [prisma.rateEntry.createMany({
      data: toCreate.map(({ propertyId, date, price }) => ({
        propertyId, date, price, available: true, status: 'abierto', closedUntil: null, planIds: [], extra: {},
      })),
    })] : []),
    ...toUpdate.map(({ propertyId, date, price }) => prisma.rateEntry.update({
      where: { propertyId_date: { propertyId, date } }, data: { price },
    })),
  ])
  return items.size
}

export const rates: Collection = {
  async list() {
    const rows = await prisma.rateEntry.findMany({ orderBy: [{ propertyId: 'asc' }, { date: 'asc' }] })
    return rows.map((r) => ({ propertyId: r.propertyId, date: r.date, ...fromRow(r as unknown as Item, rateSpec) }))
  },
  async apply({ upsert = [], delete: del = [] }) {
    const writes = upsert.map((item) => {
      const propertyId = String(item.propertyId ?? '')
      const date = String(item.date ?? '')
      if (!propertyId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new BadItemError('Tarifa sin propiedad/fecha válida')
      const data = toRow(item, rateSpec, ['propertyId', 'date']) as Parameters<typeof prisma.rateEntry.create>[0]['data']
      return prisma.rateEntry.upsert({
        where: { propertyId_date: { propertyId, date } },
        create: { ...data, propertyId, date },
        update: data,
      })
    })
    const deletes = del.map((id) => prisma.rateEntry.deleteMany({ where: splitRateId(id) }))
    await prisma.$transaction([...writes, ...deletes])
  },
}

// ---------- Usuarios ----------
// La contraseña se guarda hasheada (scrypt). Nunca se devuelve: la UI recibe password: ''.
// Si un upsert trae password vacío, se conserva la contraseña actual.

const userSpec: FieldSpec = {
  str: ['userType', 'username', 'name', 'lastName', 'phone', 'email'],
  bool: { enabled: true },
  date: ['createdAt'],
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex')
  const hash = crypto.scryptSync(password, salt, 64).toString('hex')
  return `scrypt$${salt}$${hash}`
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, salt, hash] = stored.split('$')
  if (scheme !== 'scrypt' || !salt || !hash) return false
  const candidate = crypto.scryptSync(password, salt, 64)
  const expected = Buffer.from(hash, 'hex')
  return expected.length === candidate.length && crypto.timingSafeEqual(candidate, expected)
}

export const users: Collection = {
  async list() {
    const rows = await prisma.user.findMany({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
    return rows.map((r) => ({ id: Number(r.id), ...fromRow(r as unknown as Item, userSpec), password: '' }))
  },
  async apply({ upsert = [], delete: del = [] }) {
    const writes = []
    for (const item of upsert) {
      const id = toBigId(item.id)
      const data = toRow(item, userSpec, ['id', 'password', 'confirmPassword']) as Parameters<
        typeof prisma.user.create
      >[0]['data']
      if (!data.email) throw new BadItemError('Usuario sin email')
      const sameEmail = await prisma.user.findFirst({ where: { email: data.email, id: { not: id } }, select: { id: true } })
      if (sameEmail) throw new BadItemError(`Ya existe otro usuario con el email ${data.email}`)
      const password = typeof item.password === 'string' ? item.password : ''
      if (password) {
        const passwordHash = hashPassword(password)
        writes.push(prisma.user.upsert({ where: { id }, create: { ...data, id, passwordHash }, update: { ...data, passwordHash } }))
      } else {
        const exists = await prisma.user.findUnique({ where: { id }, select: { id: true } })
        if (!exists) throw new BadItemError(`El usuario ${data.email} necesita contraseña`)
        writes.push(prisma.user.update({ where: { id }, data }))
      }
    }
    if (del.length) writes.push(prisma.user.deleteMany({ where: { id: { in: del.map(toBigId) } } }))
    await prisma.$transaction(writes)
  },
}

// ---------- Configuración ----------

// petCharges: precio por mascota y por estadía, { amount: string, currency: 'USD' | 'ARS' }
// (Propiedades → Categorías → Mascotas).
export const SETTING_KEYS = ['userSettings', 'channelConfig', 'general', 'petCharges', 'zonas'] as const
export type SettingKey = (typeof SETTING_KEYS)[number]

export async function getSetting(key: string): Promise<unknown | null> {
  const row = await prisma.appSetting.findUnique({ where: { key } })
  return row ? row.value : null
}

export async function setSetting(key: string, value: unknown): Promise<void> {
  const json = value as Parameters<typeof prisma.appSetting.create>[0]['data']['value']
  await prisma.appSetting.upsert({ where: { key }, create: { key, value: json }, update: { value: json } })
}

export const COLLECTIONS = {
  properties,
  reservations,
  expenses,
  inventory,
  'rate-plans': ratePlans,
  'charge-categories': chargeCategories,
  rates,
  users,
} satisfies Record<string, Collection>
