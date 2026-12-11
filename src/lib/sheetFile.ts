// Lectura de planillas (.xlsx de Excel / Google Sheets, o .csv) a una tabla de textos.
// Sin dependencias: el .xlsx es un zip; se descomprime con DecompressionStream (navegador y
// Node 18+) y se leen las hojas con expresiones regulares (no hace falta DOMParser).
// Los números quedan como texto tal cual vienen (p. ej. una hora de Excel: "0.5833333").

export type SheetTable = string[][]

// ---------- ZIP ----------

interface ZipEntry { method: number; data: Uint8Array }

function readZip(buf: ArrayBuffer): Map<string, ZipEntry> {
  const bytes = new Uint8Array(buf)
  const dv = new DataView(buf)
  let eocd = -1
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('El archivo no es un Excel válido (.xlsx).')
  const count = dv.getUint16(eocd + 10, true)
  let p = dv.getUint32(eocd + 16, true)
  const files = new Map<string, ZipEntry>()
  const utf8 = new TextDecoder()
  for (let k = 0; k < count && dv.getUint32(p, true) === 0x02014b50; k++) {
    const method = dv.getUint16(p + 10, true)
    const size = dv.getUint32(p + 20, true)
    const nameLen = dv.getUint16(p + 28, true)
    const extraLen = dv.getUint16(p + 30, true)
    const commentLen = dv.getUint16(p + 32, true)
    const local = dv.getUint32(p + 42, true)
    const name = utf8.decode(bytes.subarray(p + 46, p + 46 + nameLen))
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true)
    files.set(name, { method, data: bytes.subarray(start, start + size) })
    p += 46 + nameLen + extraLen + commentLen
  }
  return files
}

async function readEntry(files: Map<string, ZipEntry>, name: string): Promise<string | null> {
  const entry = files.get(name)
  if (!entry) return null
  let data = entry.data
  if (entry.method === 8) {
    const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
    data = new Uint8Array(await new Response(stream).arrayBuffer())
  } else if (entry.method !== 0) {
    throw new Error('El Excel usa una compresión que no se puede leer. Guardalo de nuevo como .xlsx o .csv.')
  }
  return new TextDecoder().decode(data)
}

// ---------- XML ----------

const decodeXml = (s: string) =>
  s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (_, e: string) =>
    e === 'lt' ? '<' : e === 'gt' ? '>' : e === 'amp' ? '&' : e === 'quot' ? '"' : e === 'apos' ? "'"
      : String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)))

/** Texto de un <si> / <is>: todos sus <t> (texto con formato en varias partes), sin la fonética. */
const richText = (xml: string) =>
  [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(m => decodeXml(m[1])).join('')

const attr = (attrs: string, name: string) => attrs.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1]

/** "AB" -> 27 (base 0). */
function columnIndex(ref: string): number {
  const letters = ref.match(/^[A-Z]+/)?.[0] || 'A'
  let n = 0
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

function parseSheet(xml: string, shared: string[]): SheetTable {
  const table: SheetTable = []
  for (const row of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    const rowIndex = Number(attr(row[1], 'r') || table.length + 1) - 1
    const cells: string[] = []
    let next = 0
    for (const c of row[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = attr(c[1], 'r')
      const col = ref ? columnIndex(ref) : next
      next = col + 1
      const type = attr(c[1], 't')
      const body = c[2] || ''
      const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1]
      let value = ''
      if (type === 's') value = shared[Number(v)] ?? ''
      else if (type === 'inlineStr') value = richText(body)
      else if (type === 'b') value = v === '1' ? 'SI' : 'NO'
      else if (v !== undefined) value = decodeXml(v)
      cells[col] = value
    }
    table[rowIndex] = Array.from(cells, x => x ?? '')
  }
  return Array.from(table, r => r ?? [])
}

/** Hojas del .xlsx con datos, en orden (nombre y tabla). */
export async function readXlsxSheets(buf: ArrayBuffer): Promise<{ name: string; table: SheetTable }[]> {
  const files = readZip(buf)
  const workbook = await readEntry(files, 'xl/workbook.xml')
  if (!workbook) throw new Error('El archivo no es un Excel válido (.xlsx).')
  const rels = (await readEntry(files, 'xl/_rels/workbook.xml.rels')) || ''
  const target = (id: string) => {
    const rel = [...rels.matchAll(/<Relationship\b([^>]*)\/?>/g)].find(m => attr(m[1], 'Id') === id)
    const t = rel ? attr(rel[1], 'Target') || '' : ''
    return t.startsWith('/') ? t.slice(1) : `xl/${t}`
  }
  const sharedXml = (await readEntry(files, 'xl/sharedStrings.xml')) || ''
  const shared = [...sharedXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map(m => richText(m[1]))
  const sheets = [...workbook.matchAll(/<sheet\b([^>]*)\/?>/g)]
    .map(m => ({ id: attr(m[1], 'r:id') || '', name: decodeXml(attr(m[1], 'name') || '') }))
  const out: { name: string; table: SheetTable }[] = []
  for (const { id, name } of sheets) {
    const xml = await readEntry(files, target(id))
    if (!xml) continue
    const table = parseSheet(xml, shared)
    if (table.some(r => r.some(c => c.trim()))) out.push({ name, table })
  }
  if (!out.length) throw new Error('El Excel no tiene datos.')
  return out
}

/** Una hoja del .xlsx: la primera que cumple `pick` (por defecto, la primera con datos). */
export async function readXlsx(buf: ArrayBuffer, pick?: (table: SheetTable) => boolean): Promise<SheetTable> {
  const sheets = await readXlsxSheets(buf)
  return (sheets.find(s => !pick || pick(s.table)) ?? sheets[0]).table
}

// ---------- CSV ----------

/** CSV con «;», «,» o tabulación (se detecta en la primera línea), comillas dobles y BOM. */
export function parseCsv(text: string): SheetTable {
  const src = text.replace(/^﻿/, '')
  const firstLine = src.slice(0, src.search(/\r?\n|$/))
  const sep = [';', '\t', ','].map(s => [s, firstLine.split(s).length] as const).sort((a, b) => b[1] - a[1])[0][0]
  const rows: SheetTable = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++ }
      else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"' && cell === '') quoted = true
    else if (ch === sep) { row.push(cell); cell = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++
      row.push(cell); rows.push(row); row = []; cell = ''
    } else cell += ch
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row) }
  return rows
}

/** Todas las hojas con datos de un .xlsx (un .csv es una sola hoja). */
export async function readSheetFiles(file: File): Promise<{ name: string; table: SheetTable }[]> {
  const name = file.name.toLowerCase()
  if (name.endsWith('.xlsx')) return readXlsxSheets(await file.arrayBuffer())
  return [{ name: file.name, table: await readSheetFile(file) }]
}

/** Lee un .xlsx o .csv elegido por el usuario. */
export async function readSheetFile(file: File, pick?: (table: SheetTable) => boolean): Promise<SheetTable> {
  const name = file.name.toLowerCase()
  if (name.endsWith('.csv') || name.endsWith('.txt')) return parseCsv(await file.text())
  if (name.endsWith('.xlsx')) return readXlsx(await file.arrayBuffer(), pick)
  if (name.endsWith('.xls')) throw new Error('El formato .xls (Excel viejo) no se puede leer. Guardalo como .xlsx o .csv.')
  throw new Error('Elegí un archivo .xlsx o .csv.')
}
