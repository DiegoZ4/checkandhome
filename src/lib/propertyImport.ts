// Importar alojamientos desde una planilla (Propiedades → Importar).
// Cada fila es un alojamiento; las columnas se reconocen por su título (sin importar
// mayúsculas, acentos ni espacios). Sólo se cargan los datos que vienen en el archivo: lo que
// falta o no se reconoce se omite (queda vacío) y se informa en la vista previa. Nada se inventa.
// Si ya existe un alojamiento con el mismo nombre se actualiza sólo con los datos del archivo.

import { AMENITIES, BED_TYPES, getZonaList, type BedConfig, type Property } from './properties'
import type { ChargeCategory, ChargeCategoryType, PetCharge } from './chargeCategories'
import type { SheetTable } from './sheetFile'

/** Títulos de la planilla modelo (también la plantilla que se descarga). */
export const IMPORT_HEADERS = [
  'DEPARTAMENTO', 'ZONA', 'DIRECCION', 'NUMERO', 'MTS AL MAR', 'PISO', 'DEPTO', 'DORMITORIOS', 'BAÑOS',
  'MAXIMO DE HUESPEDES', 'AMBIENTES', 'COCHERA', 'CLAVE', 'TOTAL DE LLAVES', 'MATRIMONIALES', 'SIMPLES', 'SILLONES',
  'LAVARROPA', 'AIRE ACOND', 'CALEFACCION', 'MTS DEL MAR', 'PARRILLA', 'TERRAZA/PATIO', 'BALCON', 'VISTA AL MAR',
  'MASCOTA', 'JOVENES', 'CHECK IN DE', 'CHECK IN HASTA', 'CHECK OUT DE', 'CHECK OUT HASTA', 'DEPOSITO USD',
  'CATEGORIA SERVICIO', 'CATEGORIA LIMPIEZA',
]

/** Texto comparable: sin acentos, mayúsculas, sólo letras/números separados por un espacio. */
export const normalize = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim()

// Campo -> títulos aceptados (normalizados).
const COLUMNS = {
  name: ['DEPARTAMENTO', 'NOMBRE', 'PROPIEDAD', 'ALOJAMIENTO'],
  zona: ['ZONA'],
  address: ['DIRECCION', 'CALLE'],
  number: ['NUMERO', 'ALTURA', 'NRO', 'N'],
  mts: ['MTS AL MAR', 'MTS DEL MAR', 'METROS AL MAR', 'METROS DEL MAR'],
  floor: ['PISO'],
  apartment: ['DEPTO', 'DPTO', 'UNIDAD'],
  bedrooms: ['DORMITORIOS'],
  bathrooms: ['BANOS'],
  maxGuests: ['MAXIMO DE HUESPEDES', 'MAX DE HUESPEDES', 'MAX HUESPEDES', 'HUESPEDES'],
  ambientes: ['AMBIENTES'],
  cochera: ['COCHERA'],
  clave: ['CLAVE'],
  keys: ['TOTAL DE LLAVES', 'LLAVES'],
  matrimoniales: ['MATRIMONIALES', 'CAMAS MATRIMONIALES'],
  simples: ['SIMPLES', 'CAMAS SIMPLES'],
  sillones: ['SILLONES', 'SILLON CAMA', 'SILLONES CAMA'],
  lavarropas: ['LAVARROPA', 'LAVARROPAS'],
  aire: ['AIRE ACOND', 'AIRE ACONDICIONADO', 'AIRE'],
  calefaccion: ['CALEFACCION'],
  parrilla: ['PARRILLA'],
  terraza: ['TERRAZA PATIO', 'TERRAZA', 'PATIO'],
  balcon: ['BALCON'],
  vista: ['VISTA AL MAR'],
  mascota: ['MASCOTA', 'MASCOTAS'],
  jovenes: ['JOVENES'],
  checkInFrom: ['CHECK IN DE', 'CHECK IN DESDE'],
  checkInTo: ['CHECK IN HASTA'],
  checkOutFrom: ['CHECK OUT DE', 'CHECK OUT DESDE'],
  checkOutTo: ['CHECK OUT HASTA'],
  deposito: ['DEPOSITO USD', 'DEPOSITO'],
  catServicio: ['CATEGORIA SERVICIO'],
  catLimpieza: ['CATEGORIA LIMPIEZA'],
} as const
type Field = keyof typeof COLUMNS

export interface ImportRow {
  /** Hoja del Excel (si el archivo tiene varias). */
  sheet?: string
  /** Fila del archivo (1 = primera). */
  line: number
  name: string
  action: 'nueva' | 'actualiza' | 'omitida'
  /** Motivo por el que no se importa (action = omitida). */
  error?: string
  /** Datos obligatorios del alojamiento que no vienen o no se reconocieron: completar después. */
  missing: string[]
  /** Otros datos que no vienen o no se reconocieron: quedan sin cargar. */
  omitted: string[]
  zona: string
  address: string
  limpieza: string
  servicio: string
  property: Property | null
}

export interface ImportResult {
  rows: ImportRow[]
  /** Títulos del archivo que no corresponden a ningún dato (se ignoran). */
  ignoredColumns: string[]
  headerLine: number
}

/** ¿Es la fila de títulos? (tiene DEPARTAMENTO o NOMBRE). */
const isHeaderRow = (row: string[]) => row.some(c => (COLUMNS.name as readonly string[]).includes(normalize(c)))
export const hasImportHeader = (table: SheetTable) => table.slice(0, 15).some(isHeaderRow)

const YES = new Set(['SI', 'S', 'X', 'TRUE', 'VERDADERO', 'YES', 'TIENE'])
const NO = new Set(['NO', 'N', 'FALSE', 'FALSO', '0', 'NO TIENE'])
/** true / false, o null si la celda está vacía o no se entiende. */
function yesNo(raw: string): boolean | null {
  const v = normalize(raw)
  if (!v) return null
  if (YES.has(v)) return true
  if (NO.has(v)) return false
  const n = Number(raw.replace(',', '.'))
  return Number.isFinite(n) ? n > 0 : null
}

/** Número entero o decimal como texto ("680", "3"); '' si no es un número. */
function numberText(raw: string): string {
  const t = raw.trim().replace(/\s/g, '')
  if (!t) return ''
  const n = Number(/^\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, '') : t.replace(',', '.'))
  return Number.isFinite(n) && n >= 0 ? String(Math.round(n * 100) / 100) : ''
}

/** Hora del Excel (fracción del día) o texto "2:00:00 p.m." / "14:00" -> "14:00"; '' si no se entiende. */
export function timeText(raw: string): string {
  const t = raw.trim().toLowerCase()
  if (!t) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  if (/^\d*\.?\d+(e-?\d+)?$/.test(t)) {
    const n = Number(t)
    if (!(n >= 0)) return ''
    const minutes = Math.round((n % 1) * 24 * 60)
    return `${pad(Math.floor(minutes / 60) % 24)}:${pad(minutes % 60)}`
  }
  const m = t.match(/^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*([ap])?\.?\s*(m\.?)?\s*(hs?\.?)?$/)
  if (!m) return ''
  let h = Number(m[1])
  const min = Number(m[2] || 0)
  if (m[3] === 'p' && h < 12) h += 12
  if (m[3] === 'a' && h === 12) h = 0
  return h < 24 && min < 60 ? `${pad(h)}:${pad(min)}` : ''
}

/** Zona de la lista (CENTRO -> Centro, CHAPA -> Chapadmalal); '' si no está. */
function zonaOf(raw: string): string {
  const v = normalize(raw)
  if (!v) return ''
  const zonas = getZonaList()
  return zonas.find(z => normalize(z) === v) || zonas.find(z => normalize(z).startsWith(v) || v.startsWith(normalize(z))) || ''
}

/**
 * Categoría de limpieza / servicio por su nombre (o, en servicio, por su zona: "CENTRO").
 * Sólo si hay una sola que coincide.
 */
function findCategory(value: string, type: ChargeCategoryType, categories: ChargeCategory[]): ChargeCategory | null {
  const v = normalize(value)
  if (!v) return null
  const ofType = categories.filter(c => c.type === type)
  const byName = ofType.filter(c => normalize(c.name) === v)
  if (byName.length === 1) return byName[0]
  if (type === 'servicio' && !byName.length) {
    const byZona = ofType.filter(c => c.zona && normalize(c.zona) === v)
    if (byZona.length === 1) return byZona[0]
    const zona = zonaOf(value)
    const byZonaList = zona ? ofType.filter(c => normalize(c.zona || '') === normalize(zona)) : []
    if (byZonaList.length === 1) return byZonaList[0]
  }
  return null
}

export const emptyProperty = (id: number, createdAt: string): Property => ({
  id, category: 'alojamiento', name: '', zona: '', address: '', number: '', floor: '', apartment: '', description: '',
  bedrooms: '', bathrooms: '', maxGuests: '', propertyType: '', ambientes: '',
  checkInFrom: '', checkInTo: '', checkOutFrom: '', checkOutTo: '',
  beds: Object.fromEntries(BED_TYPES.map(b => [b.id, { enabled: false, quantity: 1 }])) as Record<string, BedConfig>,
  amenities: Object.fromEntries(AMENITIES.map(a => [a.id, false])),
  mtsDelMar: '', mascotasCantidad: '', chargesCurrency: 'USD',
  charges: { limpieza: '', servicio: '', limpiezaCategoryId: '', servicioCategoryId: '', mascotas: '', cochera: '', deposito: '', depositoJoven: '' },
  wifiNetwork: '', wifiPassword: '', keysCount: '', electronicKey: false, keyCode: '', bookingId: '', airbnbId: '',
  bank: { entidad: '', numeroCuenta: '', cbu: '', alias: '', titular: '', cuitDni: '' },
  photos: [], enabled: true, eliminado: false, createdAt, deletedAt: null,
})

/**
 * Arma los alojamientos de la planilla. `existing`: todos los guardados (se actualizan los
 * alojamientos activos con el mismo nombre). No guarda nada.
 */
export function buildPropertyImport(
  table: SheetTable,
  ctx: { existing: Property[]; categories: ChargeCategory[]; petCharge: PetCharge; now?: Date },
): ImportResult {
  const headerIndex = table.findIndex(isHeaderRow)
  if (headerIndex < 0) throw new Error('No se encontró la fila de títulos (tiene que haber una columna DEPARTAMENTO).')
  const header = table[headerIndex].map(normalize)
  if (header.includes('CHECK IN') && header.includes('APELLIDO')) {
    throw new Error('Este archivo parece la planilla de reservas: importalo desde Reservas → Importar.')
  }

  // Columnas de cada campo (MTS AL MAR y MTS DEL MAR pueden venir las dos).
  const cols = {} as Record<Field, number[]>
  const used = new Set<number>()
  for (const field of Object.keys(COLUMNS) as Field[]) {
    cols[field] = header.flatMap((h, i) => ((COLUMNS[field] as readonly string[]).includes(h) && !used.has(i) ? [i] : []))
    cols[field].forEach(i => used.add(i))
  }
  const ignoredColumns = table[headerIndex].filter((h, i) => h.trim() && !used.has(i)).map(h => h.trim())
  // Las categorías pueden venir corridas a columnas sin título a la derecha.
  const catStart = Math.min(...[...cols.catServicio, ...cols.catLimpieza, Infinity])
  const extraCatCols = Number.isFinite(catStart)
    ? Array.from({ length: Math.max(0, Math.max(...table.map(r => r.length)) - catStart) }, (_, k) => catStart + k)
      .filter(i => !header[i] || cols.catServicio.includes(i) || cols.catLimpieza.includes(i))
    : []

  const createdAt = (ctx.now ?? new Date()).toISOString()
  let nextId = (ctx.now ?? new Date()).getTime()
  const active = ctx.existing.filter(p => !p.eliminado && (p.category || 'alojamiento') === 'alojamiento')
  const seen = new Map<string, number>()
  const rows: ImportRow[] = []

  table.slice(headerIndex + 1).forEach((cells, k) => {
    const line = headerIndex + k + 2
    const get = (field: Field) => cols[field].map(i => (cells[i] ?? '').trim()).find(Boolean) ?? ''
    if (!cells.some(c => c && c.trim())) return
    const name = get('name')
    const base = { line, name, missing: [] as string[], omitted: [] as string[], zona: '', address: get('address'), limpieza: '', servicio: '', property: null }
    if (!name) {
      rows.push({ ...base, action: 'omitida', error: 'Sin nombre (columna DEPARTAMENTO)' })
      return
    }
    const key = normalize(name)
    if (seen.has(key)) {
      rows.push({ ...base, action: 'omitida', error: `Nombre repetido en el archivo (fila ${seen.get(key)})` })
      return
    }
    seen.set(key, line)

    const current = active.find(p => normalize(p.name) === key)
    const p: Property = current
      ? { ...current, beds: { ...current.beds }, amenities: { ...current.amenities }, charges: { ...current.charges } }
      : emptyProperty(nextId++, createdAt)
    const omitted: string[] = []
    const missing: string[] = []
    p.name = name

    // Textos y números: sólo si vienen. Los obligatorios del formulario van a «completar».
    const text = (field: Field, label: string, set: (v: string) => void, asNumber = false, required = false) => {
      const raw = get(field)
      const list = required ? missing : omitted
      if (!raw) { if (required || cols[field].length) list.push(label); return }
      const v = asNumber ? numberText(raw) : raw
      if (v) set(v)
      else list.push(`${label} («${raw}» no es un número)`)
    }
    const zonaRaw = get('zona')
    if (zonaRaw) {
      const z = zonaOf(zonaRaw)
      if (z) p.zona = z
      else omitted.push(`Zona («${zonaRaw}» no está en la lista)`)
    } else omitted.push('Zona')
    text('address', 'Dirección', v => (p.address = v), false, !p.address)
    text('number', 'N°', v => (p.number = v), false, !p.number)
    text('floor', 'Piso', v => (p.floor = v))
    text('apartment', 'Depto', v => (p.apartment = v))
    text('mts', 'Mts al mar', v => (p.mtsDelMar = v), true)
    text('bedrooms', 'Dormitorios', v => (p.bedrooms = v), true)
    text('bathrooms', 'Baños', v => (p.bathrooms = v), true)
    text('maxGuests', 'Máx. huéspedes', v => (p.maxGuests = v), true)
    text('ambientes', 'Ambientes', v => (p.ambientes = v), true)
    text('keys', 'Total de llaves', v => (p.keysCount = v), true)
    text('clave', 'Clave', v => { p.keyCode = v; p.electronicKey = true })
    text('deposito', 'Depósito', v => (p.charges.deposito = v), true, !p.charges.deposito)

    // Horarios.
    for (const [field, label] of [['checkInFrom', 'Check-in desde'], ['checkInTo', 'Check-in hasta'],
      ['checkOutFrom', 'Check-out desde'], ['checkOutTo', 'Check-out hasta']] as const) {
      const raw = get(field)
      const t = timeText(raw)
      if (t) p[field] = t
      else if (raw) omitted.push(`${label} («${raw}» no es una hora)`)
      else if (cols[field].length) omitted.push(label)
    }

    // Camas.
    for (const [field, bed, label] of [['matrimoniales', 'camaDoble', 'Matrimoniales'], ['simples', 'camaSimple', 'Simples'],
      ['sillones', 'sillonCamaSimple', 'Sillones']] as const) {
      const raw = get(field)
      if (!raw) continue
      const qty = Number(numberText(raw))
      if (numberText(raw) === '') omitted.push(`${label} («${raw}» no es un número)`)
      else p.beds[bed] = { enabled: qty > 0, quantity: qty > 0 ? qty : 1 }
    }

    // Comodidades: SI / NO (o un número). Vacías: no se tocan.
    for (const [field, amenity, label] of [['cochera', 'cochera', 'Cochera'], ['lavarropas', 'lavarropas', 'Lavarropas'],
      ['aire', 'aireAcondicionado', 'Aire acondicionado'], ['calefaccion', 'calefaccion', 'Calefacción'],
      ['parrilla', 'parrilla', 'Parrilla'], ['vista', 'vistaAlMar', 'Vista al mar'], ['jovenes', 'jovenes', 'Jóvenes']] as const) {
      const raw = get(field)
      const v = yesNo(raw)
      if (v !== null) p.amenities[amenity] = v
      else if (raw) omitted.push(`${label} («${raw}» no es SI / NO)`)
    }
    // Terraza/patio o balcón -> Terraza/Balcón.
    const terraza = [yesNo(get('terraza')), yesNo(get('balcon'))]
    if (terraza.includes(true)) p.amenities.terrazaBalcon = true
    else if (terraza.includes(false)) p.amenities.terrazaBalcon = false

    // Mascotas: cantidad máxima (0 = no acepta) o SI / NO.
    const mascotaRaw = get('mascota')
    if (mascotaRaw) {
      const qty = numberText(mascotaRaw)
      const v = yesNo(mascotaRaw)
      if (qty !== '') {
        p.amenities.mascotas = Number(qty) > 0
        p.mascotasCantidad = Number(qty) > 0 ? qty : ''
      } else if (v !== null) p.amenities.mascotas = v
      else omitted.push(`Mascotas («${mascotaRaw}» no se entiende)`)
    }
    if (p.amenities.mascotas) {
      if (ctx.petCharge.amount) p.charges.mascotas = ctx.petCharge.amount
      else missing.push('Precio de mascotas (no está cargado en Categorías)')
    }
    if (p.amenities.cochera && !p.charges.cochera) missing.push('Precio de cochera')
    if (p.amenities.jovenes && !p.charges.depositoJoven) missing.push('Depósito jóvenes')

    // Categorías de limpieza y servicio (por nombre; servicio también por zona).
    const catValues = (own: number[]) => [...own, ...extraCatCols.filter(i => !own.includes(i))].map(i => (cells[i] ?? '').trim()).filter(Boolean)
    const label: Record<ChargeCategoryType, string> = { limpieza: '', servicio: '' }
    let servicioValue = ''
    for (const type of ['servicio', 'limpieza'] as const) {
      const own = type === 'servicio' ? cols.catServicio : cols.catLimpieza
      const values = catValues(own)
      if (type === 'servicio') servicioValue = cols.catServicio.map(i => (cells[i] ?? '').trim()).find(Boolean) ?? ''
      const found = values.map(v => findCategory(v, type, ctx.categories)).find(Boolean)
      const title = type === 'servicio' ? 'Categoría de servicio' : 'Categoría de limpieza'
      if (found) {
        if (type === 'servicio') {
          p.charges.servicioCategoryId = String(found.id)
          p.charges.servicio = String(found.amount)
          p.charges.servicioCurrency = found.currency
        } else {
          p.charges.limpiezaCategoryId = String(found.id)
          p.charges.limpieza = String(found.amount)
          p.charges.limpiezaCurrency = found.currency
        }
        label[type] = found.name
      } else if (type === 'servicio' ? !p.charges.servicioCategoryId : !p.charges.limpiezaCategoryId) {
        // El valor que no se encontró (el de su columna o, si vino corrido, el que sobra).
        const shown = own.map(i => (cells[i] ?? '').trim()).find(Boolean) ??
          (type === 'limpieza' ? values.find(v => v !== servicioValue) : undefined)
        missing.push(shown ? `${title} («${shown}» no existe)` : title)
      }
    }

    rows.push({
      line, name, action: current ? 'actualiza' : 'nueva', missing, omitted, zona: p.zona, address: p.address,
      limpieza: label.limpieza, servicio: label.servicio, property: p,
    })
  })
  return { rows, ignoredColumns, headerLine: headerIndex + 1 }
}

/**
 * Excel con varias hojas de alojamientos (p. ej. Hoja1 completa y Hoja2 con nombre y dirección):
 * la primera hoja con títulos es la principal; las demás sólo suman los alojamientos que no
 * están en ella (un nombre repetido en otra hoja se ignora: vale el de la principal).
 */
export function buildPropertyImportSheets(
  sheets: { name: string; table: SheetTable }[],
  ctx: { existing: Property[]; categories: ChargeCategory[]; petCharge: PetCharge; now?: Date },
): ImportResult & { sheetNotes: string[] } {
  const usable = sheets.filter(s => hasImportHeader(s.table))
  if (!usable.length) throw new Error('No se encontró la fila de títulos (tiene que haber una columna DEPARTAMENTO).')
  const base = (ctx.now ?? new Date()).getTime()
  const rows: ImportRow[] = []
  const names = new Set<string>()
  const sheetNotes: string[] = []
  let main: ImportResult | null = null
  usable.forEach((sheet, i) => {
    // Ids distintos por hoja (cada una numera desde su base).
    const result = buildPropertyImport(sheet.table, { ...ctx, now: new Date(base + i * 100000) })
    const tag = usable.length > 1 ? sheet.name : undefined
    if (!main) {
      main = result
      result.rows.forEach(r => r.name && names.add(normalize(r.name)))
      rows.push(...result.rows.map(r => ({ ...r, sheet: tag })))
      return
    }
    const added = result.rows.filter(r => r.name && !names.has(normalize(r.name)))
    added.forEach(r => names.add(normalize(r.name)))
    rows.push(...added.map(r => ({ ...r, sheet: tag })))
    const repeated = result.rows.filter(r => r.name).length - added.length
    sheetNotes.push(`${sheet.name}: ${added.length === 1 ? 'se suma 1 alojamiento' : `se suman ${added.length} alojamientos`} que no está${added.length === 1 ? '' : 'n'} en ${usable[0].name}` +
      (repeated ? `; ${repeated} ya está${repeated === 1 ? '' : 'n'} en ${usable[0].name} (se usan los datos de ${usable[0].name})` : ''))
  })
  const first = main as unknown as ImportResult
  return { rows, ignoredColumns: first.ignoredColumns, headerLine: first.headerLine, sheetNotes }
}

/** Guarda la importación sobre la lista actual (nuevas al final, existentes reemplazadas). */
export function applyPropertyImport(existing: Property[], rows: ImportRow[], updateExisting: boolean): Property[] {
  const chosen = rows.filter(r => r.property && (r.action === 'nueva' || (updateExisting && r.action === 'actualiza')))
  const byId = new Map(chosen.map(r => [r.property!.id, r.property!]))
  const updated = existing.map(p => byId.get(p.id) ?? p)
  const ids = new Set(existing.map(p => p.id))
  return [...updated, ...chosen.filter(r => !ids.has(r.property!.id)).map(r => r.property!)]
}

/** Plantilla CSV (Excel) con los títulos. */
export function importTemplateCsv(): string {
  return '﻿' + IMPORT_HEADERS.join(';') + '\r\n'
}
