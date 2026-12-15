// Importar precios del calendario desde una planilla (Tarifas y Disponibilidad → Calendario →
// Importar). Cada fila es el precio en USD de una noche de un alojamiento:
//   Propiedad | Fecha | Valor [USD]
// Sólo cambia el precio: la disponibilidad (abierto / cerrado) y los planes de cada noche se
// conservan; una noche sin tarifa queda abierta y sin planes. Lo que no se reconoce no se carga
// (se informa en la vista previa); nada se inventa.
// La propiedad se vincula por nombre como en el importador de reservas (mismo nombre, vinculación
// elegida —se recuerda— o sugerencia por abreviatura).

import { normalize } from './propertyImport'
import type { Property } from './properties'
import { getEntry, type RatesMap } from './rates'
import { abbreviates, amountNumber, dateText, type PropertyLink } from './reservationImport'
import type { SheetTable } from './sheetFile'

/** Títulos de la planilla modelo (también la plantilla que se descarga). */
export const RATE_IMPORT_HEADERS = ['Propiedad', 'Fecha', 'Valor [USD]']

// Campo -> títulos aceptados (normalizados: «Valor [USD]» = «VALOR USD»).
const COLUMNS = {
  property: ['PROPIEDAD', 'DEPARTAMENTO', 'ALOJAMIENTO', 'DEPTO'],
  date: ['FECHA', 'DIA', 'NOCHE'],
  price: ['VALOR USD', 'VALOR', 'PRECIO USD', 'PRECIO', 'TARIFA USD', 'TARIFA', 'USD'],
} as const
type Field = keyof typeof COLUMNS

/** Máximo de filas que se muestran en la vista previa (se importan todas). */
export const RATE_PREVIEW_LIMIT = 500

export type RateImportAction = 'nueva' | 'cambia' | 'igual' | 'omitida'

export interface RateImportRow {
  /** Hoja (si el archivo tiene varias) y fila del archivo (1 = primera). */
  sheet?: string
  line: number
  propertyName: string
  propertyId: string
  date: string
  price: number | null
  /** Precio que tiene hoy esa noche en el calendario (null = sin tarifa). */
  oldPrice: number | null
  /** nueva = noche sin tarifa; cambia = otro precio; igual = mismo precio (no se manda); omitida = no se carga. */
  action: RateImportAction
  /** Motivo por el que no se carga (action = omitida). */
  error?: string
  /** error = hay que corregir algo; info = es lo esperado (repetida con el mismo valor). */
  level?: 'error' | 'info'
}

export interface RateImportResult {
  rows: RateImportRow[]
  links: PropertyLink[]
  /** Precios a guardar (nuevas y que cambian). */
  items: { propertyId: string; date: string; price: number }[]
  /** Hojas del archivo que no tienen la fila de títulos (no se leen). */
  skippedSheets: string[]
}

function headerColumns(row: string[]): Record<Field, number> | null {
  const cells = row.map(normalize)
  const col = {} as Record<Field, number>
  const used = new Set<number>()
  for (const field of Object.keys(COLUMNS) as Field[]) {
    // El primer alias que aparezca manda (VALOR USD antes que VALOR).
    let i = -1
    for (const alias of COLUMNS[field]) {
      i = cells.findIndex((c, n) => !used.has(n) && c === alias)
      if (i >= 0) break
    }
    col[field] = i
    if (i >= 0) used.add(i)
  }
  return col.property >= 0 && col.date >= 0 && col.price >= 0 ? col : null
}

/** ¿La hoja tiene la fila de títulos (Propiedad, Fecha, Valor)? */
export const hasRateHeader = (table: SheetTable) => table.slice(0, 15).some(r => headerColumns(r) !== null)

const fmt = (v: number) => v.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/**
 * Arma los precios de la planilla. `sheets`: hojas del archivo (se leen todas las que tienen la
 * fila de títulos); `properties`: alojamientos; `rates`: calendario guardado; `links`:
 * vinculaciones elegidas para los nombres que no coinciden (nombre normalizado → id, '' = no
 * importar). No guarda nada.
 */
export function buildRateImport(
  sheets: { name: string; table: SheetTable }[],
  ctx: { properties: Property[]; rates: RatesMap; links?: Record<string, string> },
): RateImportResult {
  const active = ctx.properties.filter(p => !p.eliminado && p.name && (p.category || 'alojamiento') === 'alojamiento')
  const byKey = new Map<string, Property>()
  for (const p of active) {
    const key = normalize(p.name)
    if (key && !byKey.has(key)) byKey.set(key, p)
  }
  const byId = new Map(active.map(p => [String(p.id), p]))
  const linkOf = new Map<string, PropertyLink>()
  const resolve = (name: string): Property | null => {
    const key = normalize(name)
    if (!key) return null
    const exact = byKey.get(key)
    if (exact) return exact
    let link = linkOf.get(key)
    if (!link) {
      const chosen = ctx.links?.[key]
      let propertyId = ''
      let source: PropertyLink['source'] = 'ninguna'
      if (chosen !== undefined && (chosen === '' || byId.has(chosen))) {
        propertyId = chosen
        source = chosen ? 'elegida' : 'ninguna'
      } else {
        const candidates = active.filter(p => abbreviates(key, normalize(p.name)))
        if (candidates.length === 1) { propertyId = String(candidates[0].id); source = 'sugerida' }
      }
      link = { key, name: name.trim(), rows: 0, propertyId, source, cochera: false }
      linkOf.set(key, link)
    }
    link.rows++
    return link.propertyId ? byId.get(link.propertyId) ?? null : null
  }

  const withHeader = sheets.filter(s => hasRateHeader(s.table))
  if (!withHeader.length) {
    throw new Error('No se encontró la fila de títulos: tiene que haber columnas Propiedad, Fecha y Valor [USD].')
  }
  const multi = withHeader.length > 1
  const rows: RateImportRow[] = []
  const seen = new Map<string, RateImportRow>() // propiedad|fecha -> primera fila

  for (const sheet of withHeader) {
    const headerIndex = sheet.table.findIndex(r => headerColumns(r) !== null)
    const col = headerColumns(sheet.table[headerIndex])!
    sheet.table.slice(headerIndex + 1).forEach((cells, n) => {
      if (!cells.some(c => String(c ?? '').trim())) return
      const get = (f: Field) => String(cells[col[f]] ?? '').trim()
      const rawName = get('property'), rawDate = get('date'), rawPrice = get('price')
      const property = resolve(rawName)
      const date = dateText(rawDate)
      const price = amountNumber(rawPrice)
      const row: RateImportRow = {
        sheet: multi ? sheet.name : undefined,
        line: headerIndex + 2 + n,
        propertyName: property?.name ?? rawName,
        propertyId: property ? String(property.id) : '',
        date,
        price,
        oldPrice: null,
        action: 'omitida',
      }
      rows.push(row)
      const skip = (error: string) => { row.error = error; row.level = 'error' }
      const where = (r: RateImportRow) => (r.sheet ? `fila ${r.line} de la hoja «${r.sheet}»` : `fila ${r.line}`)

      if (!rawName) return skip('Sin propiedad')
      if (!property) return skip(`La propiedad «${rawName}» no está vinculada a un alojamiento`)
      if (!date) return skip(rawDate ? `Fecha «${rawDate}» no es una fecha` : 'Sin fecha')
      if (price == null) return skip(rawPrice ? `Valor «${rawPrice}» no es un importe` : 'Sin valor')
      if (price <= 0) return skip('Valor 0 o negativo: no se carga (para dejar una noche sin tarifa, hacelo desde el Calendario)')

      const key = `${row.propertyId}|${date}`
      const first = seen.get(key)
      if (first) {
        if (first.price === price) { row.error = `Repetida: mismo valor que la ${where(first)}`; row.level = 'info'; return }
        return skip(`Otro valor para la misma noche en la ${where(first)} (US$ ${fmt(first.price!)}): se usa ese`)
      }
      seen.set(key, row)
      const entry = getEntry(ctx.rates, row.propertyId, date)
      row.oldPrice = entry && entry.price > 0 ? entry.price : null
      row.action = row.oldPrice == null ? 'nueva' : row.oldPrice === price ? 'igual' : 'cambia'
    })
  }

  const items = rows
    .filter(r => r.action === 'nueva' || r.action === 'cambia')
    .map(r => ({ propertyId: r.propertyId, date: r.date, price: r.price! }))
  const links = [...linkOf.values()].sort((a, b) => a.name.localeCompare(b.name))
  const skippedSheets = sheets.filter(s => !withHeader.includes(s) && s.table.some(r => r.some(c => String(c ?? '').trim()))).map(s => s.name)
  return { rows, links, items, skippedSheets }
}

/** Plantilla CSV (Excel) con los títulos. */
export function rateImportTemplateCsv(): string {
  return '﻿' + RATE_IMPORT_HEADERS.join(';') + '\r\n'
}
