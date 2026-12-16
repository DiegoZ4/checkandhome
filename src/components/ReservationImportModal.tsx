'use client'

import { Fragment, useMemo, useState } from 'react'
import { Upload, FileSpreadsheet, Link2 } from 'lucide-react'
import Modal from './Modal'
import SearchSelect from './SearchSelect'
import { loadProperties, Property } from '@/lib/properties'
import { loadReservations, Reservation, withUsdAmounts } from '@/lib/reservations'
import { rateBasis, useExchangeRate } from '@/lib/exchangeRate'
import { loadRates, RatesMap } from '@/lib/rates'
import { readSheetFile, SheetTable } from '@/lib/sheetFile'
import { buildReservationImport, CREATE_COCHERA, hasReservationHeader, type ReservationImportRow } from '@/lib/reservationImport'
import { pullFromServer, TOKEN_KEY } from '@/lib/cloudSync'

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

/**
 * Importa reservas desde una planilla (.xlsx / .csv), sólo Admin. Vista previa y, al confirmar,
 * las manda juntas al servidor (POST /api/reservations/import), que vuelve a controlar que no se
 * superpongan. Lo que no viene en el archivo queda vacío (no se inventa).
 */
type Show = 'todas' | 'errores' | 'revisar' | 'importan'
const SHOW_FILTERS: Record<Show, (r: ReservationImportRow) => boolean> = {
  todas: () => true,
  errores: r => r.level === 'error',
  revisar: r => r.action !== 'omitida' && (r.warnings.length > 0 || r.missing.length > 0),
  importan: r => r.action !== 'omitida',
}

export interface ReservationImportSummary {
  reservations: number
  blocks: number
  cocheras: number
}

export default function ReservationImportModal({ onClose, onImported }: {
  onClose: () => void
  onImported: (summary: ReservationImportSummary) => void
}) {
  const [fileName, setFileName] = useState('')
  const [source, setSource] = useState<{ table: SheetTable; existing: Reservation[]; properties: Property[]; rates: RatesMap } | null>(null)
  // Vinculaciones elegidas (nombre del archivo → propiedad); se recuerdan para la próxima vez.
  const [links, setLinks] = useState<Record<string, string>>(loadLinks)
  // Filas sin huésped con noches (dueños, arreglos…) → noches cerradas en el calendario.
  const [blockRows, setBlockRows] = useState(true)
  const [show, setShow] = useState<Show>('todas')
  const [readError, setReadError] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<'' | 'reading' | 'saving'>('')
  // La base de las reservas es el dólar: las de la planilla en pesos se pasan a USD con la
  // cotización de hoy (queda registrada en cada una).
  const { info: rateInfo } = useExchangeRate()

  const built = useMemo(() => {
    if (!source) return { result: null, buildError: '' }
    try {
      const result = buildReservationImport(source.table, { existing: source.existing, properties: source.properties, rates: source.rates, links, blockRows })
      if (!result.rows.length) throw new Error('La planilla no tiene reservas debajo de los títulos.')
      return { result, buildError: '' }
    } catch (e) {
      return { result: null, buildError: e instanceof Error ? e.message : 'No se pudo leer el archivo.' }
    }
  }, [source, links, blockRows])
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
      const table = await readSheetFile(file, hasReservationHeader)
      setSource({ table, existing: loadReservations(), properties: loadProperties(), rates: loadRates() })
    } catch (e) {
      setReadError(e instanceof Error ? e.message : 'No se pudo leer el archivo.')
    } finally {
      setBusy('')
    }
  }

  const setLink = (key: string, propertyId: string) => setLinks(prev => ({ ...prev, [key]: propertyId }))
  const alojamientos = (source?.properties ?? []).filter(p => !p.eliminado && (p.category || 'alojamiento') === 'alojamiento')
    .sort((a, b) => a.name.localeCompare(b.name))
  const cocheras = (source?.properties ?? []).filter(p => !p.eliminado && p.category === 'cochera')
    .sort((a, b) => a.name.localeCompare(b.name))
  const alojamientosGroup = { label: 'Alojamientos', options: alojamientos.map(p => ({ value: String(p.id), label: p.name })) }
  const cocherasGroup = { label: 'Cocheras', options: cocheras.map(p => ({ value: String(p.id), label: p.name })) }

  const rows = result?.rows ?? []
  const toSave = rows.filter(r => r.reservation)
  const blocks = result?.blocks ?? []
  const newCocheras = result?.newCocheras ?? []
  const cocherasLinked = rows.filter(r => r.action === 'cochera').length
  const withErrors = rows.filter(r => r.level === 'error').length
  const expected = rows.filter(r => r.level === 'info').length
  const withMissing = toSave.filter(r => r.missing.length).length
  const withWarnings = rows.filter(r => r.action !== 'omitida' && r.warnings.length).length
  const hasBlockRows = blocks.length > 0 || (!blockRows && rows.some(r => r.error?.includes('Bloquear en el calendario')))
  const shown = rows.filter(SHOW_FILTERS[show])
  const nothing = !toSave.length && !blocks.length

  const doImport = async () => {
    if (nothing) return
    setError('')
    const rate = rateInfo?.rate ?? null
    const items = toSave.map(r => {
      const usd = withUsdAmounts(r.reservation!, rate)
      return usd && usd !== r.reservation && r.reservation!.currency === 'PESOS'
        ? { ...usd, exchangeRateBasis: rateInfo ? rateBasis(rateInfo) : null, currencyRateBasis: rateInfo ? rateBasis(rateInfo) : null }
        : usd
    })
    if (items.some(r => !r)) {
      setError('Falta la cotización del dólar para pasar a dólares las reservas en pesos. Probá de nuevo en unos segundos.')
      return
    }
    setBusy('saving')
    try {
      const res = await fetch('/api/reservations/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem(TOKEN_KEY) || ''}` },
        body: JSON.stringify({
          items,
          cocheras: newCocheras,
          blocks: blocks.map(b => ({ propertyId: b.propertyId, checkIn: b.checkIn, checkOut: b.checkOut })),
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error || `No se pudo importar (error ${res.status}).`)
      // Se recuerdan las vinculaciones usadas (elegidas o sugeridas) para la próxima planilla.
      // Las cocheras creadas no se guardan: la próxima vez coinciden por nombre.
      saveLinks({ ...links, ...Object.fromEntries(result!.links.filter(l => l.propertyId && l.propertyId !== CREATE_COCHERA).map(l => [l.key, l.propertyId])) })
      await pullFromServer()
      onImported({ reservations: toSave.length, blocks: blocks.length, cocheras: newCocheras.length })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo importar.')
      setBusy('')
    }
  }

  return (
    <Modal
      title="Importar reservas"
      description="Elegí la planilla de reservas (.xlsx o .csv) con la fila de títulos (PROPIEDAD, ESTADO RESERVA, CHECK IN, CHECK OUT…). La propiedad tiene que existir en Alojamientos con el mismo nombre (o vincularla). Se importan con el estado y el valor de la planilla (sin canal en «BOOKING ??» = Directa con importe manual); la seña se calcula con el 20 % predeterminado; teléfono, DNI, comprobante y lo recibido quedan para completar. Las fechas sin huésped (dueños, arreglos) se pueden cargar como bloqueos del calendario."
      onClose={onClose}
      wide
    >
      <div className="space-y-4">
        <label className="flex cursor-pointer items-center gap-3 rounded-md border-2 border-dashed border-gray-300 px-4 py-3 text-sm text-gray-700 hover:border-indigo-400">
          <FileSpreadsheet className="h-6 w-6 text-indigo-600" />
          <span className="flex-1 truncate">{fileName || 'Elegir archivo…'}</span>
          <span className="text-indigo-600">{busy === 'reading' ? 'Leyendo…' : fileName ? 'Cambiar' : 'Buscar'}</span>
          <input
            id="importFile"
            type="file"
            accept=".xlsx,.csv,.txt"
            className="sr-only"
            disabled={busy === 'saving'}
            onChange={e => { pick(e.target.files?.[0]); e.target.value = '' }}
          />
        </label>

        {shownError && <p className="text-sm text-red-600" id="importError">{shownError}</p>}

        {result && (
          <>
            <div className="flex flex-wrap gap-2 text-sm" id="importSummary">
              <span className="rounded bg-green-100 px-2 py-1 text-green-800">{toSave.length} reservas para importar</span>
              {blocks.length > 0 && <span className="rounded bg-slate-200 px-2 py-1 text-slate-800">{blocks.length} bloqueos del calendario</span>}
              {cocherasLinked > 0 && <span className="rounded bg-indigo-100 px-2 py-1 text-indigo-800">{cocherasLinked} cocheras sumadas a su reserva</span>}
              {newCocheras.length > 0 && <span className="rounded bg-indigo-100 px-2 py-1 text-indigo-800">{newCocheras.length} cocheras nuevas</span>}
              {withMissing > 0 && <span className="rounded bg-amber-100 px-2 py-1 text-amber-800">{withMissing} con datos para completar</span>}
              {withWarnings > 0 && <span className="rounded bg-orange-100 px-2 py-1 text-orange-800">{withWarnings} para revisar</span>}
              {withErrors > 0 && <span className="rounded bg-red-100 px-2 py-1 text-red-800">{withErrors} con error (no se importan)</span>}
              {expected > 0 && <span className="rounded bg-gray-200 px-2 py-1 text-gray-700" title="Marcas de la planilla, filas repetidas o ya cargadas, cocheras canceladas o sin huésped">{expected} no se cargan (normal)</span>}
            </div>

            {hasBlockRows && (
              <label className="flex items-start gap-2 rounded border border-slate-200 bg-slate-50 p-3 text-sm text-gray-800">
                <input id="importBlocks" type="checkbox" className="mt-0.5" checked={blockRows} onChange={e => setBlockRows(e.target.checked)} />
                <span>
                  Bloquear en el calendario las fechas sin huésped (dueños, arreglos…)
                  <span className="block text-xs text-gray-500">
                    Esas noches quedan cerradas en Tarifas y Disponibilidad para que no se ofrezcan. No se crea una reserva
                    y no se cambia el precio ni los planes de las noches que ya tienen tarifa.
                  </span>
                </span>
              </label>
            )}

            {result.links.length > 0 && (
              <div className="rounded border border-indigo-200 bg-indigo-50/50 p-3" id="importLinks">
                <p className="flex items-center gap-1.5 text-sm font-medium text-gray-900">
                  <Link2 className="h-4 w-4 text-indigo-600" /> Vincular propiedades
                </p>
                <p className="mt-0.5 text-xs text-gray-600">
                  Estos nombres del archivo no coinciden con ninguna propiedad guardada. Elegí a cuál corresponden
                  (se recuerda para la próxima vez); «No importar» deja esas filas afuera. Para una cochera que todavía no
                  existe elegí «Crear cochera»: se crea con ese nombre (la dirección se completa después en Cocheras).
                </p>
                <div className="mt-2 space-y-1.5">
                  {result.links.map(l => (
                    <div key={l.key} className="flex items-center gap-2 text-xs text-gray-700">
                      <span className="w-40 shrink-0 truncate font-medium" title={l.name}>{l.name}</span>
                      <span className="w-12 shrink-0 text-gray-400">{l.rows} {l.rows === 1 ? 'fila' : 'filas'}</span>
                      <SearchSelect
                        value={l.propertyId}
                        onChange={v => setLink(l.key, v)}
                        emptyLabel="No importar"
                        searchPlaceholder={l.cochera ? 'Buscar cochera o alojamiento…' : 'Buscar alojamiento…'}
                        groups={l.cochera
                          ? [{ label: 'Nueva', options: [{ value: CREATE_COCHERA, label: `Crear cochera «${l.name}»` }] }, cocherasGroup, alojamientosGroup]
                          : [alojamientosGroup, cocherasGroup]}
                        buttonProps={{ 'data-link': l.key }}
                        className={`min-w-0 max-w-sm flex-1 rounded border px-1.5 py-1 text-xs text-black ${l.propertyId ? 'border-gray-300 bg-white' : 'border-amber-400 bg-amber-50'}`}
                      />
                      {l.source === 'sugerida' && <span className="shrink-0 text-indigo-600">sugerida</span>}
                      {l.propertyId === CREATE_COCHERA && <span className="shrink-0 text-indigo-600">se crea</span>}
                    </div>
                  ))}
                </div>
                {result.links.some(l => l.cochera) && !cocheras.length && (
                  <p className="mt-2 text-xs text-gray-600">No hay cocheras cargadas en Propiedades → Cocheras: las del archivo se crean con su nombre.</p>
                )}
              </div>
            )}

            <div className="flex items-center gap-2 text-xs text-gray-600">
              <span>Mostrar</span>
              <select id="importShow" value={show} onChange={e => setShow(e.target.value as Show)} className="rounded border border-gray-300 bg-white px-1.5 py-1 text-xs text-black">
                <option value="todas">Todas las filas ({rows.length})</option>
                <option value="errores">Con error ({withErrors})</option>
                <option value="revisar">Para completar o revisar</option>
                <option value="importan">Las que se cargan</option>
              </select>
            </div>

            <div className="max-h-[45vh] overflow-auto rounded border border-gray-200">
              <table className="min-w-full divide-y divide-gray-200 text-xs" id="importPreview">
                <thead className="sticky top-0 bg-gray-50 text-left font-medium uppercase tracking-wide text-gray-500">
                  <tr>
                    <th className="px-2 py-2">Fila</th>
                    <th className="px-2 py-2">Propiedad</th>
                    <th className="px-2 py-2">Huésped</th>
                    <th className="px-2 py-2">Estadía</th>
                    <th className="px-2 py-2">Valor</th>
                    <th className="px-2 py-2">Canal</th>
                    <th className="px-2 py-2">Estado</th>
                  </tr>
                </thead>
                <tbody className="bg-white text-gray-800">
                  {shown.length === 0 && (
                    <tr><td colSpan={7} className="px-2 py-3 text-center text-gray-500">No hay filas para mostrar.</td></tr>
                  )}
                  {shown.map(r => {
                    const hasDetail = !!r.error || r.warnings.length > 0 || r.missing.length > 0 || r.omitted.length > 0
                    const cell = `px-2 align-top ${hasDetail ? 'pt-1.5 pb-0.5' : 'py-1.5'}`
                    return (
                      <Fragment key={r.line}>
                        <tr className={`border-t border-gray-100 ${r.action !== 'omitida' ? '' : 'text-gray-400'}`}>
                          <td className={cell}>{r.line}</td>
                          <td className={`${cell} font-medium`}>{r.propertyName || '—'}</td>
                          <td className={cell}>{r.guest || '—'}</td>
                          <td className={`${cell} whitespace-nowrap`}>
                            {r.checkIn && r.checkOut
                              ? <>{r.checkIn.split('-').reverse().join('/')} → {r.checkOut.split('-').reverse().join('/')}<div className="text-gray-500">{r.nights} noches</div></>
                              : '—'}
                          </td>
                          <td className={`${cell} whitespace-nowrap`}>{r.amount || '—'}</td>
                          <td className={cell}>{r.channel || '—'}</td>
                          <td className={cell}>
                            <div>{r.status || '—'}</div>
                            <span className={`whitespace-nowrap rounded px-1.5 py-0.5 ${r.reservation ? 'bg-green-100 text-green-800'
                              : r.action === 'cochera' ? 'bg-indigo-100 text-indigo-800'
                                : r.action === 'bloqueo' ? 'bg-slate-200 text-slate-800'
                                  : r.level === 'error' ? 'bg-red-100 text-red-700' : 'bg-gray-200 text-gray-700'}`}>
                              {r.reservation ? 'Nueva' : r.action === 'cochera' ? `Cochera → fila ${r.linkedLine}`
                                : r.action === 'bloqueo' ? 'Bloqueo' : r.level === 'error' ? 'Error' : 'No se carga'}
                            </span>
                          </td>
                        </tr>
                        {hasDetail && (
                          <tr>
                            <td />
                            <td colSpan={6} className="px-2 pb-2 pt-0">
                              {r.error && <div className={r.level === 'error' ? 'text-red-600' : 'text-gray-500'}>{r.error}</div>}
                              {r.warnings.map(w => <div key={w} className="text-orange-700">Revisar: {w}</div>)}
                              {r.missing.length > 0 && <div className="text-amber-700">Para completar: {r.missing.join(', ')}</div>}
                              {r.omitted.length > 0 && <div className="text-gray-500">Sin dato: {r.omitted.join(', ')}</div>}
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>

            {result.ignoredColumns.length > 0 && (
              <p className="text-xs text-gray-500">
                Columnas que no se cargan (la reserva no tiene ese dato): {result.ignoredColumns.join(', ')}
              </p>
            )}
          </>
        )}

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy === 'saving'} className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50">
            Cancelar
          </button>
          <button
            type="button"
            id="importConfirm"
            onClick={doImport}
            disabled={nothing || !!busy}
            className="inline-flex items-center gap-2 rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            <Upload className="h-4 w-4" />
            {busy === 'saving' ? 'Importando…'
              : nothing ? 'Importar'
                : `Importar ${[toSave.length ? (toSave.length === 1 ? '1 reserva' : `${toSave.length} reservas`) : '',
                  blocks.length ? (blocks.length === 1 ? '1 bloqueo' : `${blocks.length} bloqueos`) : ''].filter(Boolean).join(' y ')}`}
          </button>
        </div>
      </div>
    </Modal>
  )
}
