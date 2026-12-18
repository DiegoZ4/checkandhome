// Importar reservas desde una planilla (Reservas → Importar, sólo Admin).
// Cada fila es una reserva; las columnas se reconocen por su título (sin importar mayúsculas,
// acentos ni espacios). Sólo se cargan los datos que vienen en el archivo y que tienen un campo
// en la reserva: las columnas sin campo (p. ej. FECHA SEÑA) se omiten, y lo que falta o no se
// reconoce queda vacío y se informa en la vista previa. Nada se inventa.
//
// Vinculaciones por nombre (tablas de referencia):
//  - PROPIEDAD con los alojamientos / cocheras guardados: mismo nombre; si no coincide, una
//    vinculación elegida en la vista previa (se recuerda) o la sugerida por abreviatura
//    («CHAPA H II» = «CHAPA HORNERO II»).
//  - Estado «CAMBIO DE DEPTO»: es la reserva original; se vincula con la del mismo huésped en
//    las mismas fechas en otro departamento (como el canal Cambio de Depto del formulario).
//  - Filas de cocheras: se suman a la reserva del mismo huésped en esas fechas. Si la cochera
//    no existe se puede crear con el nombre del archivo («Crear cochera»).
//  - Filas sin huésped con noches (DUEÑOS, ARREGLOS…): no son reservas; se pueden cargar como
//    bloqueo del calendario (noches cerradas, sin tocar el precio ni los planes).

import { emptyProperty, normalize } from './propertyImport'
import type { Property } from './properties'
import { addDays, dateKey, getEntry, isEntryAvailable, type RatesMap } from './rates'
import { calcNights, isSinSenaChannel, roundUp, SENA_PCT_DEFAULT, senaRoundingBase, type ImporteModo, type PendienteDe, type Reservation, type ReservationStatus } from './reservations'
import type { SheetTable } from './sheetFile'

/** Valor de la vinculación que crea una cochera nueva con el nombre del archivo. */
export const CREATE_COCHERA = '__crear__'

/** Títulos de la planilla modelo (también la plantilla que se descarga). */
export const RESERVATION_IMPORT_HEADERS = [
  'PROPIEDAD', 'ESTADO RESERVA', 'CHECK IN', 'CHECK OUT', 'FECHA SEÑA', 'NOMBRE', 'APELLIDO', 'NOCHES', 'PAX',
  'EXTRA MASCOTA', 'RESERVA EN', 'VALOR', 'BOOKING ??',
]

// Campo -> títulos aceptados (normalizados). FECHA SEÑA no tiene campo en la reserva: se omite.
const COLUMNS = {
  property: ['PROPIEDAD', 'DEPARTAMENTO', 'ALOJAMIENTO'],
  status: ['ESTADO RESERVA', 'ESTADO'],
  checkIn: ['CHECK IN', 'CHECKIN', 'ENTRADA', 'INGRESO'],
  checkOut: ['CHECK OUT', 'CHECKOUT', 'SALIDA', 'EGRESO'],
  firstName: ['NOMBRE'],
  lastName: ['APELLIDO'],
  nights: ['NOCHES'],
  pax: ['PAX', 'HUESPEDES', 'PERSONAS'],
  pets: ['EXTRA MASCOTA', 'EXTRA MASCOTAS'],
  currency: ['RESERVA EN', 'MONEDA'],
  valor: ['VALOR', 'IMPORTE', 'TOTAL'],
  channel: ['BOOKING', 'CANAL'],
} as const
type Field = keyof typeof COLUMNS

export type ImportAction = 'nueva' | 'omitida' | 'cochera' | 'bloqueo'

/** Noches que se cierran en el calendario (fila sin huésped: dueños, arreglos…). */
export interface ImportBlock {
  line: number
  propertyId: string
  propertyName: string
  checkIn: string
  checkOut: string
}

/** Noches de una estadía (desde el check-in hasta el día anterior al check-out). */
export function stayNights(checkIn: string, checkOut: string): string[] {
  const out: string[] = []
  const [y, m, d] = checkIn.split('-').map(Number)
  for (let day = new Date(y, m - 1, d); dateKey(day) < checkOut && out.length < 1000; day = addDays(day, 1)) out.push(dateKey(day))
  return out
}

export interface ReservationImportRow {
  /** Fila del archivo (1 = primera). */
  line: number
  propertyName: string
  guest: string
  checkIn: string
  checkOut: string
  nights: number
  amount: string
  channel: string
  status: string
  /**
   * nueva = se importa; cochera = se suma a otra reserva (linkedLine); bloqueo = cierra esas
   * noches en el calendario; omitida = no se importa.
   */
  action: ImportAction
  linkedLine?: number
  /** Motivo por el que no se importa (action = omitida). */
  error?: string
  /** error = hay que hacer algo (vincular, corregir la planilla…); info = es lo esperado (marcas, repetidas…). */
  level?: 'error' | 'info'
  block?: ImportBlock
  /** Datos que el formulario pide y no vienen o no se reconocieron: completar después. */
  missing: string[]
  /** Otros datos que no vienen o no se reconocieron: quedan sin cargar. */
  omitted: string[]
  /** Avisos para revisar (la fila se importa igual). */
  warnings: string[]
  reservation: Reservation | null
}

/** Nombre del archivo que no coincide con ninguna propiedad guardada. */
export interface PropertyLink {
  /** Nombre normalizado (clave de la vinculación). */
  key: string
  /** Como viene en el archivo. */
  name: string
  rows: number
  /** Propiedad vinculada ('' = ninguna: esas filas no se importan; CREATE_COCHERA = se crea). */
  propertyId: string
  source: 'elegida' | 'sugerida' | 'ninguna' | 'crear'
  /** Parece una cochera (empieza con COCHERA). */
  cochera: boolean
}

export interface ReservationImportResult {
  rows: ReservationImportRow[]
  /** Títulos del archivo que no corresponden a ningún dato de la reserva (se omiten). */
  ignoredColumns: string[]
  links: PropertyLink[]
  /** Cocheras que se crean (sólo las que reciben alguna fila). */
  newCocheras: Property[]
  /** Bloqueos del calendario (filas con action = bloqueo). */
  blocks: ImportBlock[]
}

/** ¿Es la fila de títulos? (tiene PROPIEDAD y CHECK IN). */
function isHeaderRow(row: string[]) {
  const cells = row.map(normalize)
  const has = (f: Field) => cells.some(c => (COLUMNS[f] as readonly string[]).includes(c))
  return has('property') && has('checkIn')
}
export const hasReservationHeader = (table: SheetTable) => table.slice(0, 15).some(isHeaderRow)

const pad = (n: number) => String(n).padStart(2, '0')

/**
 * Fecha de la planilla -> "YYYY-MM-DD" (vacío si no se entiende). Acepta día/mes/año
 * (09/12/2026, 9-12-26), año-mes-día y el número de fecha de Excel.
 */
export function dateText(raw: string): string {
  const v = raw.trim()
  if (!v) return ''
  let y = 0, m = 0, d = 0
  let match = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/)
  if (match) {
    y = +match[1]; m = +match[2]; d = +match[3]
  } else if ((match = v.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/))) {
    d = +match[1]; m = +match[2]; y = +match[3]
    if (y < 100) y += 2000
  } else if (/^\d{5}(\.\d+)?$/.test(v)) {
    const date = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(v)) * 86400000)
    y = date.getUTCFullYear(); m = date.getUTCMonth() + 1; d = date.getUTCDate()
  } else {
    return ''
  }
  const check = new Date(y, m - 1, d)
  if (check.getFullYear() !== y || check.getMonth() !== m - 1 || check.getDate() !== d) return ''
  return `${y}-${pad(m)}-${pad(d)}`
}

/**
 * Importe de la planilla -> número (null si no se entiende). Acepta 1,260.00 / 1.260,00 /
 * 400000 / US$ 226; el último separador seguido de 1 o 2 dígitos es el decimal.
 */
export function amountNumber(raw: string): number | null {
  let v = raw.replace(/US\$|USD|ARS|\$|\s/gi, '')
  if (!v) return null
  const lastDot = v.lastIndexOf('.'), lastComma = v.lastIndexOf(',')
  if (lastDot >= 0 && lastComma >= 0) {
    const dec = lastDot > lastComma ? '.' : ','
    v = v.split(dec === '.' ? ',' : '.').join('').replace(dec, '.')
  } else if (lastComma >= 0) {
    v = /^-?\d{1,3}(,\d{3})+$/.test(v) ? v.replace(/,/g, '') : v.replace(',', '.')
  } else if (lastDot >= 0 && /^-?\d{1,3}(\.\d{3})+$/.test(v)) {
    v = v.replace(/\./g, '')
  }
  const n = Number(v)
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null
}

/** Estado de la planilla -> estado de la reserva (null si no se reconoce). */
function statusOf(raw: string): { status: ReservationStatus; pendienteDe: PendienteDe | null } | null {
  const v = normalize(raw)
  if (v === 'CONFIRMADA' || v === 'CONFIRMADO') return { status: 'CONFIRMADA', pendienteDe: null }
  if (v === 'CANCELADA' || v === 'CANCELADO') return { status: 'CANCELADA', pendienteDe: null }
  if (v.startsWith('PENDIENTE')) {
    return { status: 'PENDIENTE', pendienteDe: v.includes('SENA') ? 'SENA' : v.includes('DNI') ? 'DNI' : null }
  }
  return null
}

/** «RESERVA EN» -> moneda ('' si no se reconoce). */
function currencyOf(raw: string): string {
  const v = normalize(raw)
  if (!v) return ''
  if (v.includes('BLUE')) return 'USD_BLUE'
  if (v.includes('OFICIAL')) return 'USD_OFICIAL'
  if (v === 'PESOS' || v === 'ARS' || v === 'PESO' || v === 'PESOS ARGENTINOS') return 'PESOS'
  return ''
}

/** Columna del canal («BOOKING ??»): el canal y, si dice algo más, el texto para observaciones. */
function channelOf(raw: string): { channel: string; note: string } {
  const v = normalize(raw)
  if (!v) return { channel: '', note: '' }
  const channel = v.includes('AIRBNB') ? 'AIRBNB' : v.includes('BOOKING') ? 'BOOKING' : v.includes('DIRECTA') ? 'DIRECTA' : ''
  const plain = channel && v === channel
  return { channel, note: plain ? '' : raw.trim() }
}

const CHANNEL_NAMES: Record<string, string> = { DIRECTA: 'Directa', BOOKING: 'Booking', AIRBNB: 'Airbnb', CAMBIO_DEPTO: 'Cambio de Depto' }
const CURRENCY_NAMES: Record<string, string> = { USD_OFICIAL: 'USD oficial', USD_BLUE: 'USD blue', PESOS: '$' }
const STATUS_NAMES: Record<ReservationStatus, string> = { CONFIRMADA: 'Confirmada', PENDIENTE: 'Pendiente', CANCELADA: 'Cancelada' }
const shortDate = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`
const overlaps = (a: { checkInDate: string; checkOutDate: string }, b: { checkInDate: string; checkOutDate: string }) =>
  a.checkInDate < b.checkOutDate && a.checkOutDate > b.checkInDate
const money = (currency: string, v: number) =>
  `${CURRENCY_NAMES[currency] ?? ''} ${v.toLocaleString('es-AR', { maximumFractionDigits: 2 })}`.trim()

const ROMAN = /^(I|II|III|IV|V|VI|VII|VIII|IX|X)$/
/** Palabras del nombre; sin número romano al final se entiende «I» (CHAPA H = CHAPA H I). */
function nameTokens(key: string): string[] {
  const t = key.split(' ').filter(Boolean)
  if (t.length && !ROMAN.test(t[t.length - 1])) t.push('I')
  return t
}
/** ¿El nombre del archivo es una abreviatura del de la propiedad? («CHAPA H II» → «CHAPA HORNERO II»). */
export function abbreviates(fileKey: string, propertyKey: string): boolean {
  const a = nameTokens(fileKey), b = nameTokens(propertyKey)
  if (a.length !== b.length || a.join(' ') === b.join(' ')) return false
  return a.every((x, i) => x === b[i] || (!ROMAN.test(x) && !ROMAN.test(b[i]) && /^[A-Z]/.test(x) && b[i].startsWith(x)))
}

/** Montos de la reserva según el canal (VALOR tal cual; EXTRA MASCOTA aparte). */
function amountsFor(channel: string, valor: number | null, extra: number) {
  const v = valor ?? 0
  // Booking: las mascotas van fuera de su importe; en los demás canales el bruto las incluye.
  const bruto = channel === 'BOOKING' ? v : v + extra
  const modo: ImporteModo | null = !valor ? null
    : channel === 'DIRECTA' || channel === 'CAMBIO_DEPTO' ? 'MANUAL'
      : channel === 'BOOKING' || channel === 'AIRBNB' ? 'PLATAFORMA' : null
  return {
    valorNoches: v, totalBruto: bruto, totalNeto: bruto, totalPagar: v + extra, restante: v + extra,
    importeModo: modo, importeTotal: modo ? bruto : null,
  }
}

/** Clave del huésped: nombre y apellido normalizados, en cualquier orden («AGUILERA GISELA» = «GISELA AGUILERA»). */
const guestKeyOf = (first: string, last: string) => normalize(`${first} ${last}`).split(' ').filter(Boolean).sort().join(' ')

interface Parsed {
  row: ReservationImportRow
  property: Property | null
  isCochera: boolean
  rawStatus: string
  relocation: boolean // estado «CAMBIO DE DEPTO»
  firstName: string
  lastName: string
  guestKey: string
  checkIn: string
  checkOut: string
  status: ReservationStatus | null
  currency: string
  valor: number | null
  paxText: string // texto en PAX (en cocheras, el edificio del huésped)
  sheetChannel: string // canal escrito en la planilla ('' si la columna está vacía)
}

/**
 * Arma las reservas de la planilla. `existing`: reservas guardadas (para no repetirlas ni
 * superponerlas); `properties`: alojamientos y cocheras; `links`: vinculaciones elegidas para
 * los nombres que no coinciden (nombre normalizado → id de propiedad, '' = no importar).
 * No guarda nada.
 */
export function buildReservationImport(
  table: SheetTable,
  ctx: {
    existing: Reservation[]
    properties: Property[]
    links?: Record<string, string>
    /** Calendario guardado (para no repetir bloqueos). */
    rates?: RatesMap
    /** Cargar las filas sin huésped como bloqueo del calendario (por defecto sí). */
    blockRows?: boolean
    now?: Date
  },
): ReservationImportResult {
  const now = ctx.now ?? new Date()
  const blockRows = ctx.blockRows !== false
  const headerIndex = table.findIndex(isHeaderRow)
  if (headerIndex < 0) throw new Error('No se encontró la fila de títulos (tiene que haber columnas PROPIEDAD y CHECK IN).')
  const header = table[headerIndex].map(normalize)
  const col = {} as Record<Field, number>
  const used = new Set<number>()
  for (const field of Object.keys(COLUMNS) as Field[]) {
    const i = header.findIndex((h, n) => !used.has(n) && (COLUMNS[field] as readonly string[]).includes(h))
    col[field] = i
    if (i >= 0) used.add(i)
  }
  const ignoredColumns = table[headerIndex]
    .map((h, i) => (h.trim() && !used.has(i) ? h.trim() : ''))
    .filter(Boolean)

  // Propiedades activas por nombre (alojamientos y cocheras).
  const active = ctx.properties.filter(p => !p.eliminado && p.name)
  const byKey = new Map<string, Property>()
  for (const p of active) {
    const key = normalize(p.name)
    if (key && !byKey.has(key)) byKey.set(key, p)
  }
  const byId = new Map(active.map(p => [String(p.id), p]))
  const isCocheraProp = (p: Property) => (p.category || 'alojamiento') === 'cochera'
  const hasCocheras = active.some(isCocheraProp)
  const linkOf = new Map<string, PropertyLink>()
  const created = new Map<string, Property>() // cocheras nuevas por nombre normalizado
  const resolve = (name: string): Property | null => {
    const key = normalize(name)
    if (!key) return null
    const exact = byKey.get(key)
    if (exact) return exact
    let link = linkOf.get(key)
    if (!link) {
      const chosen = ctx.links?.[key]
      const cochera = key.startsWith('COCHERA')
      let propertyId = ''
      let source: PropertyLink['source'] = 'ninguna'
      if (chosen !== undefined && (chosen === '' || byId.has(chosen) || (chosen === CREATE_COCHERA && cochera))) {
        propertyId = chosen
        source = chosen === CREATE_COCHERA ? 'crear' : chosen ? 'elegida' : 'ninguna'
      } else {
        const candidates = active.filter(p => isCocheraProp(p) === cochera && abbreviates(key, normalize(p.name)))
        if (candidates.length === 1) { propertyId = String(candidates[0].id); source = 'sugerida' }
        // Sin cocheras cargadas, las del archivo se crean (se puede elegir otra cosa).
        else if (cochera && !hasCocheras) { propertyId = CREATE_COCHERA; source = 'crear' }
      }
      link = { key, name: name.trim(), rows: 0, propertyId, source, cochera }
      linkOf.set(key, link)
    }
    link.rows++
    if (link.propertyId === CREATE_COCHERA) {
      let p = created.get(key)
      if (!p) {
        p = { ...emptyProperty(now.getTime() + 900000 + created.size, now.toISOString()), category: 'cochera', name: name.trim(), beds: {}, amenities: {} }
        created.set(key, p)
      }
      return p
    }
    return link.propertyId ? byId.get(link.propertyId) ?? null : null
  }

  const existingActive = ctx.existing.filter(r => r.status !== 'CANCELADA')
  const parsed: Parsed[] = []

  // 1) Lectura de cada fila.
  table.slice(headerIndex + 1).forEach((cells, n) => {
    if (!cells.some(c => String(c ?? '').trim())) return
    const line = headerIndex + 2 + n
    const get = (f: Field) => (col[f] >= 0 ? String(cells[col[f]] ?? '').trim() : '')
    const clean = (v: string) => (/^\d+$/.test(v) ? '' : v) // un número no es un nombre
    const propertyName = get('property')
    const firstName = clean(get('firstName'))
    const lastName = clean(get('lastName'))
    const checkIn = dateText(get('checkIn'))
    const checkOut = dateText(get('checkOut'))
    const rawStatus = get('status')
    const relocation = normalize(rawStatus) === 'CAMBIO DE DEPTO'
    const st = relocation ? { status: 'CANCELADA' as const, pendienteDe: null } : statusOf(rawStatus)
    const currency = currencyOf(get('currency'))
    const valor = amountNumber(get('valor'))
    const { channel } = channelOf(get('channel'))
    const paxRaw = get('pax')
    // Filas que no se cargan igual (marcas sin noches, cocheras canceladas o sin huésped): no
    // piden vincular la propiedad.
    const cocheraName = normalize(propertyName).startsWith('COCHERA')
    const noGuest = !firstName && !lastName
    const notLoaded = (noGuest && (!checkIn || !checkOut || checkOut <= checkIn || cocheraName)) ||
      (cocheraName && st?.status === 'CANCELADA')
    const property = notLoaded ? byKey.get(normalize(propertyName)) ?? null : resolve(propertyName)
    const isCochera = property ? isCocheraProp(property) : cocheraName
    const row: ReservationImportRow = {
      line, propertyName: property?.name ?? propertyName, guest: `${firstName} ${lastName}`.trim(), checkIn, checkOut,
      nights: checkIn && checkOut ? calcNights(checkIn, checkOut) : 0,
      amount: valor != null ? money(currency, valor) : '',
      channel: CHANNEL_NAMES[channel] ?? '',
      status: relocation ? 'Cambio de depto' : st ? STATUS_NAMES[st.status] : rawStatus,
      action: 'omitida', missing: [], omitted: [], warnings: [], reservation: null,
    }
    parsed.push({
      row, property, isCochera, rawStatus, relocation, firstName, lastName,
      guestKey: guestKeyOf(firstName, lastName), checkIn, checkOut, status: st?.status ?? null,
      currency, valor, paxText: /^\d+([.,]\d+)?$/.test(paxRaw) ? '' : paxRaw, sheetChannel: channel,
    })
    const skip = (error: string) => { row.error = error; row.level = 'error' }
    const info = (text: string) => { row.error = text; row.level = 'info' }

    // Sin huésped: no es una reserva. Sin noches (ARRANCA / TERMINA / EMPIEZA) es una marca de
    // la planilla; con noches (DUEÑOS / ARREGLOS…) las noches están ocupadas: bloqueo del calendario.
    if (!firstName && !lastName) {
      const text = [paxRaw, get('channel')].find(t => t && !/^\d+([.,]\d+)?$/.test(t))
      const said = text ? ` («${text}»)` : ''
      if (!checkIn || !checkOut || checkOut <= checkIn) return info(`Marca de la planilla${said}: no es una reserva`)
      if (!st) return skip(rawStatus ? `Sin huésped${said} y estado «${rawStatus}» no se reconoce` : `Sin huésped${said} y sin estado`)
      if (st.status === 'CANCELADA') return info(`Sin huésped${said} y cancelada: no se carga`)
      if (isCochera) return info(`Cochera sin huésped${said}: no se carga (las cocheras se ocupan con las reservas)`)
      if (!property) return skip(`Sin huésped${said}: para bloquear esas noches, vinculá «${propertyName}» a un alojamiento`)
      if (!blockRows) return info(`Sin huésped${said}: no se carga (activá «Bloquear en el calendario» para cerrar esas noches)`)
      row.guest = text ? `(${text})` : '(sin huésped)'
      row.action = 'bloqueo'
      row.block = { line, propertyId: String(property.id), propertyName: property.name, checkIn, checkOut }
      return
    }
    if (!propertyName) return skip('Sin propiedad')
    if (isCochera && st?.status === 'CANCELADA') return info('Cochera cancelada: no se carga')
    if (!property) {
      return skip(isCochera ? `La cochera «${propertyName}» no está vinculada a una cochera de Cocheras`
        : `La propiedad «${propertyName}» no está vinculada a un alojamiento`)
    }
    if (!checkIn) return skip(get('checkIn') ? `Check-in «${get('checkIn')}» no es una fecha` : 'Sin check-in')
    if (!checkOut) return skip(get('checkOut') ? `Check-out «${get('checkOut')}» no es una fecha` : 'Sin check-out')
    if (checkOut <= checkIn) return skip('El check-out no es posterior al check-in')
    if (!st) return skip(rawStatus ? `Estado «${rawStatus}» no se reconoce` : 'Sin estado')
    if (valor != null && valor < 0) return skip('El valor es negativo')
  })

  // 2) Reservas de alojamientos.
  const accepted: { line: number; r: Reservation; p: Parsed }[] = []
  for (const p of parsed) {
    const { row } = p
    if (row.error || row.action === 'bloqueo' || p.isCochera || !p.property || !p.status) continue
    const property = p.property
    const skip = (error: string) => { row.error = error; row.level = 'error' }
    const info = (text: string) => { row.error = text; row.level = 'info' }
    const stay = { checkInDate: p.checkIn, checkOutDate: p.checkOut }
    const samePlace = (r: Reservation) => String(r.propertyId) === String(property.id)
    const sameGuest = (r: Reservation) => guestKeyOf(r.firstName, r.lastName) === p.guestKey
    const dup = ctx.existing.find(r => samePlace(r) && r.checkInDate === p.checkIn && r.checkOutDate === p.checkOut && sameGuest(r))
    if (dup) { info(`Ya está cargada (reserva #${dup.id})`); continue }
    const dupFile = accepted.find(a => samePlace(a.r) && a.r.checkInDate === p.checkIn && a.r.checkOutDate === p.checkOut && sameGuest(a.r))
    if (dupFile) { info(`Repetida en el archivo (fila ${dupFile.line}): se carga una sola vez`); continue }
    if (p.status !== 'CANCELADA') {
      // Igual que al guardar una reserva: no puede pisar noches de una confirmada.
      const clash = existingActive.find(r => r.status === 'CONFIRMADA' && samePlace(r) && overlaps(r, stay))
      if (clash) {
        skip(`Se superpone con la reserva #${clash.id} (${`${clash.firstName} ${clash.lastName}`.trim()}, ` +
          `${shortDate(clash.checkInDate)}–${shortDate(clash.checkOutDate)})`)
        continue
      }
      const inFile = accepted.find(a => a.r.status === 'CONFIRMADA' && samePlace(a.r) && overlaps(a.r, stay))
      if (inFile && p.status === 'CONFIRMADA') { skip(`Se superpone con la fila ${inFile.line}`); continue }
      if (inFile) row.warnings.push(`Se superpone con la confirmada de la fila ${inFile.line}`)
    }

    const cell = (f: Field) => (col[f] >= 0 ? String(table[row.line - 1]?.[col[f]] ?? '').trim() : '')
    // «BOOKING ??» vacío = reserva directa con importe manual (criterio del cliente, 11/12/2026).
    const { channel: sheetChannel, note } = channelOf(cell('channel'))
    const channel = sheetChannel || (cell('channel') ? '' : 'DIRECTA')
    row.channel = CHANNEL_NAMES[channel] ?? ''
    if (!p.firstName) row.missing.push('Nombre')
    if (!p.lastName) row.missing.push('Apellido')
    if (!channel && !p.relocation) row.missing.push(cell('channel') ? `Canal («${cell('channel')}» no se reconoce)` : 'Canal')
    if (!p.currency) row.missing.push(cell('currency') ? `Moneda («${cell('currency')}» no se reconoce)` : 'Moneda')
    if (p.valor == null) row.omitted.push(cell('valor') ? `Valor («${cell('valor')}» no es un importe)` : 'Valor')
    const paxRaw = cell('pax')
    const pax = /^\d+$/.test(paxRaw) ? Number(paxRaw) : null
    if (pax == null) row.missing.push(paxRaw ? `Pax («${paxRaw}» no es un número)` : 'Pax')
    const petsRaw = cell('pets')
    let extra = 0
    if (petsRaw) {
      const pets = amountNumber(petsRaw)
      if (pets == null || pets < 0) row.omitted.push(`Extra mascota («${petsRaw}» no es un importe)`)
      else if (p.valor != null && pets > p.valor) {
        row.omitted.push(`Extra mascota (${petsRaw} es más que el valor de la reserva: no se carga, revisar)`)
      } else extra = pets
    }
    const nightsRaw = cell('nights')
    if (nightsRaw && /^\d+$/.test(nightsRaw) && Number(nightsRaw) !== row.nights) {
      row.warnings.push(`La planilla dice ${nightsRaw} noches; por las fechas son ${row.nights} (se usan las fechas)`)
    }
    if (note) row.warnings.push(`«${note}» queda en observaciones`)
    if (extra > 0) row.missing.push('Cantidad de mascotas')

    const st = statusOf(p.rawStatus)
    const reservation: Reservation = {
      id: now.getTime() + accepted.length,
      status: p.status,
      pendienteDe: st?.pendienteDe ?? null,
      propertyId: String(property.id),
      propertyName: property.name,
      checkInDate: p.checkIn,
      checkOutDate: p.checkOut,
      checkInTime: '',
      checkOutTime: '',
      guests: pax ?? 0,
      firstName: p.firstName,
      lastName: p.lastName,
      phone: '',
      docType: '',
      dni: '',
      hasAttachment: false,
      attachmentName: '',
      dniException: false,
      // Airbnb: sin seña (regla del cliente, 18/12/2026).
      senaException: isSinSenaChannel(channel),
      hasPaymentProof: false,
      paymentProofName: '',
      hasVideo: false,
      videoName: '',
      observaciones: note ? `Planilla: ${note}` : '',
      currency: p.currency,
      channel,
      condition: '',
      nights: row.nights,
      mascotasEnabled: extra > 0,
      mascotasQty: 0,
      mascotasValue: extra,
      cocheraEnabled: false,
      cocheraId: '',
      cocheraValue: 0,
      descuento: 0,
      cargos: 0,
      limpiezaValue: null,
      servicioValue: null,
      ...amountsFor(channel, p.valor, extra),
      // Seña: el porcentaje predeterminado (20 %) sobre el total a pagar; lo recibido arranca en 0.
      senaPct: isSinSenaChannel(channel) ? 0 : SENA_PCT_DEFAULT,
      senaValue: isSinSenaChannel(channel) ? 0 : roundUp(((p.valor ?? 0) + extra) * SENA_PCT_DEFAULT / 100, senaRoundingBase(p.currency)),
      senaRecibida: 0,
      createdAt: now.toISOString(),
    }
    row.action = 'nueva'
    row.reservation = reservation
    accepted.push({ line: row.line, r: reservation, p })
  }

  // Reservas importadas del mismo huésped que se cruzan con [checkIn, checkOut) en otra fila.
  const sameGuestIn = (p: Parsed, filter: (a: { line: number; r: Reservation; p: Parsed }) => boolean) =>
    accepted.filter(a => a.line !== p.row.line && a.p.guestKey === p.guestKey && p.guestKey &&
      overlaps(a.r, { checkInDate: p.checkIn, checkOutDate: p.checkOut }) && filter(a))

  // 3) Cambio de Depto: la fila «CAMBIO DE DEPTO» es la reserva original (queda cancelada) y se
  //    vincula con la del mismo huésped en esas fechas en otro departamento, que pasa al canal
  //    Cambio de Depto (como al reubicar desde el formulario).
  const relocatedTargets = new Set<number>()
  for (const a of accepted.filter(x => x.p.relocation)) {
    const orig = a.r
    const options = sameGuestIn(a.p, b => !b.p.relocation && b.r.propertyId !== orig.propertyId && !relocatedTargets.has(b.line))
    const target = options.find(b => b.r.status !== 'CANCELADA') ?? options[0]
    if (!target || options.filter(b => b.r.status !== 'CANCELADA').length > 1) {
      a.p.row.warnings.push(target ? 'Hay más de una reserva del huésped en esas fechas: vinculá el cambio a mano'
        : 'No se encontró la reserva a la que se cambió: queda cancelada')
      orig.observaciones = ['Planilla: CAMBIO DE DEPTO', orig.observaciones].filter(Boolean).join('\n')
      continue
    }
    relocatedTargets.add(target.line)
    const t = target.r
    const planillaChannel = target.p.sheetChannel
    orig.relocatedTo = t.id
    orig.observaciones = [`Planilla: CAMBIO DE DEPTO. Reubicada en ${t.propertyName} (reserva #${t.id}).`, orig.observaciones].filter(Boolean).join('\n')
    t.relocatedFrom = orig.id
    t.channel = 'CAMBIO_DEPTO'
    Object.assign(t, amountsFor('CAMBIO_DEPTO', target.p.valor, t.mascotasValue))
    t.observaciones = [`Cambio de depto desde ${orig.propertyName} (reserva #${orig.id}).` +
      (planillaChannel ? ` Canal en la planilla: ${CHANNEL_NAMES[planillaChannel] ?? planillaChannel}.` : ''), t.observaciones].filter(Boolean).join('\n')
    target.p.row.channel = CHANNEL_NAMES.CAMBIO_DEPTO
    target.p.row.missing = target.p.row.missing.filter(m => !m.startsWith('Canal'))
    target.p.row.warnings.push(`Cambio de depto: viene de la fila ${a.line} (${orig.propertyName})`)
    a.p.row.warnings.push(`Cambio de depto: se vincula con la fila ${target.line} (${t.propertyName}), queda cancelada`)
    if (t.status === 'CANCELADA') a.p.row.warnings.push(`La reserva de la fila ${target.line} también está cancelada`)
  }

  // 4) Cocheras: se suman a la reserva del huésped en esas fechas (en PAX suele venir el
  //    edificio, que desempata; si tiene varias, a la primera que todavía no tiene cochera).
  const cocheraOf = new Map<number, number>() // fila de la reserva -> fila de la cochera
  for (const p of parsed) {
    const { row } = p
    if (row.error || !p.isCochera || !p.property || !p.status) continue
    const cochera = p.property
    const skip = (error: string) => { row.error = error; row.level = 'error' }
    let options = sameGuestIn(p, b => b.r.status !== 'CANCELADA' && !b.p.isCochera)
    if (options.length > 1 && p.paxText) {
      const building = byKey.get(normalize(p.paxText))
      const filtered = building ? options.filter(b => b.r.propertyId === String(building.id)) : []
      if (filtered.length) options = filtered
    }
    if (!options.length) {
      // ¿Ya está guardada la reserva del huésped (archivo importado antes)?
      const saved = existingActive.filter(r => guestKeyOf(r.firstName, r.lastName) === p.guestKey &&
        overlaps(r, { checkInDate: p.checkIn, checkOutDate: p.checkOut }))
      const withIt = saved.find(r => r.cocheraEnabled && String(r.cocheraId) === String(cochera.id))
      if (withIt) { row.error = `Ya está cargada (reserva #${withIt.id})`; row.level = 'info'; continue }
      if (saved.length === 1) { skip(`La reserva del huésped ya está guardada (#${saved[0].id}): sumale la cochera desde Editar`); continue }
      skip('No se encontró la reserva del huésped en esas fechas para sumarle la cochera')
      continue
    }
    const free = options.filter(o => !cocheraOf.has(o.line))
    if (!free.length) {
      skip(`La reserva de la fila ${options[0].line} ya tiene cochera (fila ${cocheraOf.get(options[0].line)})`)
      continue
    }
    const target = free[0]
    if (options.length > 1) {
      row.warnings.push(`El huésped tiene ${options.length} reservas en esas fechas (filas ${options.map(o => o.line).join(', ')}): ` +
        `se suma a la de la fila ${target.line}, revisar`)
    }
    const t = target.r
    const stay = { checkInDate: t.checkInDate, checkOutDate: t.checkOutDate }
    const taken = existingActive.find(r => r.status === 'CONFIRMADA' && r.cocheraEnabled && String(r.cocheraId) === String(cochera.id) && overlaps(r, stay))
    if (taken && t.status === 'CONFIRMADA') { skip(`La cochera ya está reservada (reserva #${taken.id})`); continue }
    const takenFile = accepted.find(b => b.r.status === 'CONFIRMADA' && b.r.cocheraEnabled && b.r.cocheraId === String(cochera.id) && overlaps(b.r, stay))
    if (takenFile && t.status === 'CONFIRMADA') {
      // En la reserva la cochera ocupa toda la estadía: se cruza con la otra reserva que la tiene.
      skip(`La cochera ya está en la reserva de la fila ${takenFile.line} (${shortDate(takenFile.r.checkInDate)}–${shortDate(takenFile.r.checkOutDate)}), ` +
        `que se cruza con la estadía de la fila ${target.line} (${shortDate(t.checkInDate)}–${shortDate(t.checkOutDate)}): sumala a mano`)
      continue
    }
    cocheraOf.set(target.line, row.line)
    t.cocheraEnabled = true
    t.cocheraId = String(cochera.id)
    if (p.valor != null && p.currency && p.currency === t.currency) t.cocheraValue = p.valor
    else if (p.valor != null) {
      row.warnings.push(`El valor de la cochera (${money(p.currency, p.valor)}) está en otra moneda que la reserva: completarlo`)
      target.p.row.missing.push('Valor de cochera')
    }
    if (p.checkIn !== t.checkInDate || p.checkOut !== t.checkOutDate) {
      row.warnings.push(`La cochera es del ${shortDate(p.checkIn)} al ${shortDate(p.checkOut)}; en la reserva queda para toda la estadía`)
    }
    if (created.has(normalize(cochera.name))) row.warnings.push(`Se crea la cochera «${cochera.name}» (completar la dirección en Cocheras)`)
    row.action = 'cochera'
    row.linkedLine = target.line
    target.p.row.warnings.push(`Cochera ${cochera.name} (fila ${row.line})`)
  }

  // 5) Bloqueos (filas sin huésped): una vez por propiedad y fechas; avisa si ya estaba cerrado
  //    o si se cruza con una reserva.
  const blocks: ImportBlock[] = []
  for (const p of parsed) {
    const b = p.row.block
    if (p.row.action !== 'bloqueo' || !b) continue
    const info = (text: string) => { p.row.action = 'omitida'; p.row.block = undefined; p.row.error = text; p.row.level = 'info' }
    const same = blocks.find(x => x.propertyId === b.propertyId && x.checkIn === b.checkIn && x.checkOut === b.checkOut)
    if (same) { info(`Repetida en el archivo (fila ${same.line}): se bloquea una sola vez`); continue }
    const nights = stayNights(b.checkIn, b.checkOut)
    if (ctx.rates && nights.every(d => { const e = getEntry(ctx.rates!, b.propertyId, d); return e && !isEntryAvailable(e) })) {
      info('Esas noches ya están cerradas en el calendario')
      continue
    }
    const stay = { checkInDate: b.checkIn, checkOutDate: b.checkOut }
    const clash = existingActive.find(r => r.status === 'CONFIRMADA' && String(r.propertyId) === b.propertyId && overlaps(r, stay))
    if (clash) p.row.warnings.push(`Se cruza con la reserva #${clash.id} (${`${clash.firstName} ${clash.lastName}`.trim()}, ${shortDate(clash.checkInDate)}–${shortDate(clash.checkOutDate)})`)
    const clashFile = accepted.find(a => a.r.status === 'CONFIRMADA' && a.r.propertyId === b.propertyId && overlaps(a.r, stay))
    if (clashFile) p.row.warnings.push(`Se cruza con la reserva de la fila ${clashFile.line} (${clashFile.r.firstName} ${clashFile.r.lastName})`)
    blocks.push(b)
  }

  const links = [...linkOf.values()].sort((a, b) => Number(a.cochera) - Number(b.cochera) || a.name.localeCompare(b.name))
  const usedCocheras = new Set(parsed.filter(p => p.row.action === 'cochera').map(p => String(p.property?.id)))
  const newCocheras = [...created.values()].filter(c => usedCocheras.has(String(c.id)))
  return { rows: parsed.map(p => p.row), ignoredColumns, links, newCocheras, blocks }
}

/** Plantilla CSV (Excel) con los títulos. */
export function reservationImportTemplateCsv(): string {
  return '\uFEFF' + RESERVATION_IMPORT_HEADERS.join(';') + '\r\n'
}
