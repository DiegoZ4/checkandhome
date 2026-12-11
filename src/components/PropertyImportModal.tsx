'use client'

import { useState } from 'react'
import { Upload, FileSpreadsheet } from 'lucide-react'
import Modal from './Modal'
import { loadProperties, saveProperties } from '@/lib/properties'
import { loadChargeCategories, loadPetCharge } from '@/lib/chargeCategories'
import { readSheetFiles } from '@/lib/sheetFile'
import { applyPropertyImport, buildPropertyImportSheets } from '@/lib/propertyImport'

const STATUS: Record<'nueva' | 'actualiza' | 'omitida', { text: string; cls: string }> = {
  nueva: { text: 'Nueva', cls: 'bg-green-100 text-green-800' },
  actualiza: { text: 'Actualiza', cls: 'bg-blue-100 text-blue-800' },
  omitida: { text: 'No se importa', cls: 'bg-gray-200 text-gray-700' },
}

/**
 * Importa alojamientos desde una planilla (.xlsx / .csv). Muestra una vista previa y guarda
 * solo al confirmar. Los datos que no vienen o no se reconocen quedan vacíos (no se inventan).
 */
export default function PropertyImportModal({ onClose, onImported }: {
  onClose: () => void
  onImported: (count: number) => void
}) {
  const [fileName, setFileName] = useState('')
  const [result, setResult] = useState<ReturnType<typeof buildPropertyImportSheets> | null>(null)
  const [error, setError] = useState('')
  const [reading, setReading] = useState(false)
  const [updateExisting, setUpdateExisting] = useState(true)

  const pick = async (file: File | undefined) => {
    setResult(null)
    setError('')
    if (!file) return
    setFileName(file.name)
    setReading(true)
    try {
      const sheets = await readSheetFiles(file)
      const built = buildPropertyImportSheets(sheets, {
        existing: loadProperties(),
        categories: loadChargeCategories(),
        petCharge: loadPetCharge(),
      })
      if (!built.rows.length) throw new Error('La planilla no tiene alojamientos debajo de los títulos.')
      setResult(built)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo leer el archivo.')
    } finally {
      setReading(false)
    }
  }

  const rows = result?.rows ?? []
  const count = (a: 'nueva' | 'actualiza' | 'omitida') => rows.filter(r => r.action === a).length
  const toSave = count('nueva') + (updateExisting ? count('actualiza') : 0)
  const withMissing = rows.filter(r => r.action !== 'omitida' && r.missing.length).length

  const doImport = () => {
    if (!result || !toSave) return
    saveProperties(applyPropertyImport(loadProperties(), result.rows, updateExisting))
    onImported(toSave)
  }

  return (
    <Modal
      title="Importar alojamientos"
      description="Elegí la planilla de propiedades (.xlsx o .csv) con la fila de títulos (DEPARTAMENTO, ZONA, DIRECCION…). Los datos que falten quedan vacíos para completar después."
      onClose={onClose}
      wide
    >
      <div className="space-y-4">
        <label className="flex cursor-pointer items-center gap-3 rounded-md border-2 border-dashed border-gray-300 px-4 py-3 text-sm text-gray-700 hover:border-indigo-400">
          <FileSpreadsheet className="h-6 w-6 text-indigo-600" />
          <span className="flex-1 truncate">{fileName || 'Elegir archivo…'}</span>
          <span className="text-indigo-600">{reading ? 'Leyendo…' : fileName ? 'Cambiar' : 'Buscar'}</span>
          <input
            id="importFile"
            type="file"
            accept=".xlsx,.csv,.txt"
            className="sr-only"
            onChange={e => { pick(e.target.files?.[0]); e.target.value = '' }}
          />
        </label>

        {error && <p className="text-sm text-red-600" id="importError">{error}</p>}

        {result && (
          <>
            <div className="flex flex-wrap gap-2 text-sm" id="importSummary">
              <span className="rounded bg-green-100 px-2 py-1 text-green-800">{count('nueva')} nuevas</span>
              <span className="rounded bg-blue-100 px-2 py-1 text-blue-800">{count('actualiza')} ya existen</span>
              {count('omitida') > 0 && <span className="rounded bg-gray-200 px-2 py-1 text-gray-700">{count('omitida')} no se importan</span>}
              {withMissing > 0 && <span className="rounded bg-amber-100 px-2 py-1 text-amber-800">{withMissing} con datos para completar</span>}
            </div>

            {count('actualiza') > 0 && (
              <label className="flex items-start gap-2 text-sm text-gray-700">
                <input
                  id="updateExisting"
                  type="checkbox"
                  checked={updateExisting}
                  onChange={e => setUpdateExisting(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-gray-300 text-indigo-600"
                />
                <span>
                  Actualizar los alojamientos que ya existen (mismo nombre). Solo se cambian los datos que trae la
                  planilla; fotos, wifi y lo demás se mantienen.
                </span>
              </label>
            )}

            <div className="max-h-[45vh] overflow-auto rounded border border-gray-200">
              <table className="min-w-full divide-y divide-gray-200 text-xs" id="importPreview">
                <thead className="sticky top-0 bg-gray-50 text-left font-medium uppercase tracking-wide text-gray-500">
                  <tr>
                    <th className="px-2 py-2">Fila</th>
                    <th className="px-2 py-2">Propiedad</th>
                    <th className="px-2 py-2">Zona</th>
                    <th className="px-2 py-2">Dirección</th>
                    <th className="px-2 py-2">Limpieza</th>
                    <th className="px-2 py-2">Servicio</th>
                    <th className="px-2 py-2">Estado</th>
                    <th className="px-2 py-2">Detalle</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 bg-white text-gray-800">
                  {rows.map(r => {
                    const skipped = r.action === 'omitida' || (r.action === 'actualiza' && !updateExisting)
                    return (
                      <tr key={`${r.sheet}-${r.line}`} className={skipped ? 'text-gray-400' : ''}>
                        <td className="px-2 py-1.5 align-top whitespace-nowrap">{r.sheet ? `${r.sheet} · ${r.line}` : r.line}</td>
                        <td className="px-2 py-1.5 align-top font-medium">{r.name || '—'}</td>
                        <td className="px-2 py-1.5 align-top">{r.zona || '—'}</td>
                        <td className="px-2 py-1.5 align-top">{r.address || '—'}</td>
                        <td className="px-2 py-1.5 align-top">{r.limpieza || '—'}</td>
                        <td className="px-2 py-1.5 align-top">{r.servicio || '—'}</td>
                        <td className="px-2 py-1.5 align-top">
                          <span className={`whitespace-nowrap rounded px-1.5 py-0.5 ${STATUS[r.action].cls}`}>
                            {r.action === 'actualiza' && !updateExisting ? 'Se deja igual' : STATUS[r.action].text}
                          </span>
                        </td>
                        <td className="px-2 py-1.5 align-top">
                          {r.error && <div className="text-red-600">{r.error}</div>}
                          {r.missing.length > 0 && (
                            <div className="text-amber-700">Para completar: {r.missing.join(', ')}</div>
                          )}
                          {r.omitted.length > 0 && (
                            <div className="text-gray-500">Sin dato: {r.omitted.join(', ')}</div>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            {result.sheetNotes.map(n => <p key={n} className="text-xs text-gray-600">{n}</p>)}
            {result.ignoredColumns.length > 0 && (
              <p className="text-xs text-gray-500">
                Columnas que no se usan: {result.ignoredColumns.join(', ')}
              </p>
            )}
          </>
        )}

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50">
            Cancelar
          </button>
          <button
            type="button"
            id="importConfirm"
            onClick={doImport}
            disabled={!toSave}
            className="inline-flex items-center gap-2 rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            <Upload className="h-4 w-4" />
            {toSave ? `Importar ${toSave === 1 ? '1 alojamiento' : `${toSave} alojamientos`}` : 'Importar'}
          </button>
        </div>
      </div>
    </Modal>
  )
}
