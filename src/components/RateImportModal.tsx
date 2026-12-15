'use client'

import { useMemo, useState } from 'react'
import { Upload, FileSpreadsheet, Link2 } from 'lucide-react'
import Modal from './Modal'
import SearchSelect from './SearchSelect'
import { loadProperties, Property } from '@/lib/properties'
import { loadRates, RatesMap } from '@/lib/rates'
import { readSheetFiles, SheetTable } from '@/lib/sheetFile'
import { buildRateImport, RATE_PREVIEW_LIMIT, type RateImportRow } from '@/lib/rateImport'
import { pullFromServer, TOKEN_KEY } from '@/lib/cloudSync'

// Mismas vinculaciones que el importador de reservas (nombre del archivo → alojamiento).
const LINKS_KEY = 'checkAndHomeImportLinks'
function loadLinks(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(LINKS_KEY) || '{}') || {}
  } catch {
    return {}
  }
}
function saveLinks(links: Record<string, string>) {
  try {
    localStorage.setItem(LINKS_KEY, JSON.stringify(links))
  } catch { /* sin espacio: no se recuerdan */ }
}

type Show = 'todas' | 'errores' | 'cambian' | 'nuevas'
const SHOW_FILTERS: Record<Show, (r: RateImportRow) => boolean> = {
  todas: () => true,
  errores: r => r.level === 'error',
  cambian: r => r.action === 'cambia',
  nuevas: r => r.action === 'nueva',
}

const usd = (v: number | null) => (v == null ? '—' : `US$ ${v.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`)
const day = (d: string) => (d ? d.split('-').reverse().join('/') : '—')

/**
 * Importa precios del calendario desde una planilla (.xlsx / .csv): Propiedad, Fecha, Valor [USD].
 * Vista previa y, al confirmar, los manda juntos al servidor (POST /api/rates/import). Sólo cambia
 * el precio de cada noche (la disponibilidad y los planes se conservan).
 */
export default function RateImportModal({ onClose, onImported }: {
  onClose: () => void
  onImported: (count: number) => void
}) {
  const [fileName, setFileName] = useState('')
  const [source, setSource] = useState<{ sheets: { name: string; table: SheetTable }[]; properties: Property[]; rates: RatesMap } | null>(null)
  const [links, setLinks] = useState<Record<string, string>>(loadLinks)
  const [show, setShow] = useState<Show>('todas')
  const [readError, setReadError] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<'' | 'reading' | 'saving'>('')

  const built = useMemo(() => {
    if (!source) return { result: null, buildError: '' }
    try {
      const result = buildRateImport(source.sheets, { properties: source.properties, rates: source.rates, links })
      if (!result.rows.length) throw new Error('La planilla no tiene precios debajo de los títulos.')
      return { result, buildError: '' }
    } catch (e) {
      return { result: null, buildError: e instanceof Error ? e.message : 'No se pudo leer el archivo.' }
    }
  }, [source, links])
  const result = built.result
  const shownError = readError || built.buildError || error

  const pick = async (file: File | undefined) => {
    setSource(null)
    setReadError('')
    setError('')
    if (!file) return
    setFileName(file.name)
    setBusy('reading')
    try {
      const sheets = await readSheetFiles(file)
      setSource({ sheets, properties: loadProperties(), rates: loadRates() })
    } catch (e) {
      setReadError(e instanceof Error ? e.message : 'No se pudo leer el archivo.')
    } finally {
      setBusy('')
    }
  }

  const setLink = (key: string, propertyId: string) => setLinks(prev => ({ ...prev, [key]: propertyId }))
  const alojamientos = (source?.properties ?? []).filter(p => !p.eliminado && (p.category || 'alojamiento') === 'alojamiento')
    .sort((a, b) => a.name.localeCompare(b.name))
  const alojamientosGroup = { label: 'Alojamientos', options: alojamientos.map(p => ({ value: String(p.id), label: p.name })) }

  const rows = result?.rows ?? []
  const items = result?.items ?? []
  const count = (a: RateImportRow['action']) => rows.filter(r => r.action === a).length
  const nuevas = count('nueva'), cambian = count('cambia'), iguales = count('igual')
  const withErrors = rows.filter(r => r.level === 'error').length
  const repeated = rows.filter(r => r.level === 'info').length
  const propertiesTouched = new Set(items.map(i => i.propertyId)).size
  const shownAll = rows.filter(SHOW_FILTERS[show])
  const shown = shownAll.slice(0, RATE_PREVIEW_LIMIT)

  const doImport = async () => {
    if (!items.length) return
    setBusy('saving')
    setError('')
    try {
      const res = await fetch('/api/rates/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem(TOKEN_KEY) || ''}` },
        body: JSON.stringify({ items }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error || `No se pudo importar (error ${res.status}).`)
      saveLinks({ ...links, ...Object.fromEntries(result!.links.filter(l => l.propertyId).map(l => [l.key, l.propertyId])) })
      await pullFromServer()
      onImported(items.length)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo importar.')
      setBusy('')
    }
  }

  return (
    <Modal
      title="Importar precios"
      description="Elegí la planilla (.xlsx o .csv) con las columnas Propiedad, Fecha y Valor [USD]: una fila por noche. Sólo se cambia el precio de cada noche; si está abierta o cerrada y sus planes de tarifa se mantienen."
      onClose={onClose}
      wide
    >
      <div className="space-y-4">
        <label className="flex cursor-pointer items-center gap-3 rounded-md border-2 border-dashed border-gray-300 px-4 py-3 text-sm text-gray-700 hover:border-indigo-400">
          <FileSpreadsheet className="h-6 w-6 text-indigo-600" />
          <span className="flex-1 truncate">{fileName || 'Elegir archivo…'}</span>
          <span className="text-indigo-600">{busy === 'reading' ? 'Leyendo…' : fileName ? 'Cambiar' : 'Buscar'}</span>
          <input
            id="rateImportFile"
            type="file"
            accept=".xlsx,.csv,.txt"
            className="sr-only"
            disabled={busy === 'saving'}
            onChange={e => { pick(e.target.files?.[0]); e.target.value = '' }}
          />
        </label>

        {shownError && <p className="text-sm text-red-600" id="rateImportError">{shownError}</p>}

        {result && (
          <>
            <div className="flex flex-wrap gap-2 text-sm" id="rateImportSummary">
              <span className="rounded bg-green-100 px-2 py-1 text-green-800">{nuevas} noches nuevas</span>
              {cambian > 0 && <span className="rounded bg-indigo-100 px-2 py-1 text-indigo-800">{cambian} cambian de precio</span>}
              {iguales > 0 && <span className="rounded bg-gray-200 px-2 py-1 text-gray-700">{iguales} ya tienen ese precio</span>}
              {repeated > 0 && <span className="rounded bg-gray-200 px-2 py-1 text-gray-700">{repeated} repetidas</span>}
              {withErrors > 0 && <span className="rounded bg-red-100 px-2 py-1 text-red-800">{withErrors} con error (no se cargan)</span>}
              {propertiesTouched > 0 && <span className="rounded bg-slate-100 px-2 py-1 text-slate-700">{propertiesTouched} {propertiesTouched === 1 ? 'alojamiento' : 'alojamientos'}</span>}
            </div>

            {result.skippedSheets.length > 0 && (
              <p className="text-xs text-gray-500">Hojas sin la fila de títulos (no se leen): {result.skippedSheets.join(', ')}</p>
            )}

            {result.links.length > 0 && (
              <div className="rounded border border-indigo-200 bg-indigo-50/50 p-3" id="rateImportLinks">
                <p className="flex items-center gap-1.5 text-sm font-medium text-gray-900">
                  <Link2 className="h-4 w-4 text-indigo-600" /> Vincular propiedades
                </p>
                <p className="mt-0.5 text-xs text-gray-600">
                  Estos nombres del archivo no coinciden con ningún alojamiento. Elegí a cuál corresponden
                  (se recuerda para la próxima vez); «No importar» deja esas filas afuera.
                </p>
                <div className="mt-2 space-y-1.5">
                  {result.links.map(l => (
                    <div key={l.key} className="flex items-center gap-2 text-xs text-gray-700">
                      <span className="w-40 shrink-0 truncate font-medium" title={l.name}>{l.name}</span>
                      <span className="w-14 shrink-0 text-gray-400">{l.rows} {l.rows === 1 ? 'fila' : 'filas'}</span>
                      <SearchSelect
                        value={l.propertyId}
                        onChange={v => setLink(l.key, v)}
                        emptyLabel="No importar"
                        searchPlaceholder="Buscar alojamiento…"
                        groups={[alojamientosGroup]}
                        buttonProps={{ 'data-link': l.key }}
                        className={`min-w-0 max-w-sm flex-1 rounded border px-1.5 py-1 text-xs text-black ${l.propertyId ? 'border-gray-300 bg-white' : 'border-amber-400 bg-amber-50'}`}
                      />
                      {l.source === 'sugerida' && <span className="shrink-0 text-indigo-600">sugerida</span>}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex items-center gap-2 text-xs text-gray-600">
              <span>Mostrar</span>
              <select id="rateImportShow" value={show} onChange={e => setShow(e.target.value as Show)} className="rounded border border-gray-300 bg-white px-1.5 py-1 text-xs text-black">
                <option value="todas">Todas las filas ({rows.length})</option>
                <option value="errores">Con error ({withErrors})</option>
                <option value="cambian">Cambian de precio ({cambian})</option>
                <option value="nuevas">Noches nuevas ({nuevas})</option>
              </select>
              {shownAll.length > shown.length && <span>Se muestran {shown.length} de {shownAll.length} (se importan todas).</span>}
            </div>

            <div className="max-h-[45vh] overflow-auto rounded border border-gray-200">
              <table className="min-w-full divide-y divide-gray-200 text-xs" id="rateImportPreview">
                <thead className="sticky top-0 bg-gray-50 text-left font-medium uppercase tracking-wide text-gray-500">
                  <tr>
                    <th className="px-2 py-2">Fila</th>
                    <th className="px-2 py-2">Propiedad</th>
                    <th className="px-2 py-2">Fecha</th>
                    <th className="px-2 py-2">Precio actual</th>
                    <th className="px-2 py-2">Precio nuevo</th>
                    <th className="px-2 py-2">Estado</th>
                  </tr>
                </thead>
                <tbody className="bg-white text-gray-800">
                  {shown.length === 0 && (
                    <tr><td colSpan={6} className="px-2 py-3 text-center text-gray-500">No hay filas para mostrar.</td></tr>
                  )}
                  {shown.map(r => (
                    <tr key={`${r.sheet ?? ''}-${r.line}`} className={`border-t border-gray-100 align-top ${r.action === 'omitida' || r.action === 'igual' ? 'text-gray-400' : ''}`}>
                      <td className="px-2 py-1.5 whitespace-nowrap">{r.sheet ? `${r.sheet} · ${r.line}` : r.line}</td>
                      <td className="px-2 py-1.5 font-medium">{r.propertyName || '—'}</td>
                      <td className="px-2 py-1.5 whitespace-nowrap">{day(r.date)}</td>
                      <td className="px-2 py-1.5 whitespace-nowrap">{r.action === 'omitida' ? '' : usd(r.oldPrice)}</td>
                      <td className="px-2 py-1.5 whitespace-nowrap">{usd(r.price)}</td>
                      <td className="px-2 py-1.5">
                        <span className={`whitespace-nowrap rounded px-1.5 py-0.5 ${r.action === 'nueva' ? 'bg-green-100 text-green-800'
                          : r.action === 'cambia' ? 'bg-indigo-100 text-indigo-800'
                            : r.level === 'error' ? 'bg-red-100 text-red-700' : 'bg-gray-200 text-gray-700'}`}>
                          {r.action === 'nueva' ? 'Nueva' : r.action === 'cambia' ? 'Cambia' : r.action === 'igual' ? 'Sin cambio' : r.level === 'error' ? 'Error' : 'No se carga'}
                        </span>
                        {r.error && <div className={`mt-0.5 ${r.level === 'error' ? 'text-red-600' : 'text-gray-500'}`}>{r.error}</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy === 'saving'} className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50">
            Cancelar
          </button>
          <button
            type="button"
            id="rateImportConfirm"
            onClick={doImport}
            disabled={!items.length || !!busy}
            className="inline-flex items-center gap-2 rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            <Upload className="h-4 w-4" />
            {busy === 'saving' ? 'Importando…' : items.length ? `Importar ${items.length === 1 ? '1 precio' : `${items.length} precios`}` : 'Importar'}
          </button>
        </div>
      </div>
    </Modal>
  )
}
