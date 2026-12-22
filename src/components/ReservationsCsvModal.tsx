'use client'

import { useState } from 'react'
import { Download } from 'lucide-react'
import Modal from './Modal'
import { useExchangeRate } from '@/lib/exchangeRate'
import { loadReservations, type Reservation } from '@/lib/reservations'
import { pullFromServer } from '@/lib/cloudSync'
import {
  EMPTY_CSV_FILTERS,
  csvFileName,
  csvFiltersError,
  downloadCsv,
  filterForCsv,
  reservationsCsv,
  type CsvFilters,
  type DateRange,
} from '@/lib/reservationsCsv'

/**
 * Reservas → Descargar CSV: planilla con toda la información de las reservas, filtrada por
 * fecha de check-in y/o de check-out (rangos inclusivos, opcionales).
 */
export default function ReservationsCsvModal({
  reservations,
  cocheraName,
  onClose,
}: {
  reservations: Reservation[]
  cocheraName: (id: string) => string
  onClose: () => void
}) {
  const [f, setF] = useState<CsvFilters>(EMPTY_CSV_FILTERS)
  // Reservas en pesos: con la cotización de hoy (la base es el dólar).
  const { info: rateInfo } = useExchangeRate()
  const error = csvFiltersError(f)
  const rows = error ? [] : filterForCsv(reservations, f)

  const setRange = (key: keyof CsvFilters, part: keyof DateRange, value: string) =>
    setF(prev => ({ ...prev, [key]: { ...prev[key], [part]: value } }))

  const [busy, setBusy] = useState(false)
  const download = async () => {
    if (error || !rows.length || busy) return
    // Lo último del servidor: la auditoría (última modificación, usuario, pasó a Pendiente de
    // DNI / Confirmada) la registra el servidor al guardar. Sin conexión, lo de este navegador.
    setBusy(true)
    await pullFromServer().catch(() => null)
    setBusy(false)
    const fresh = filterForCsv(loadReservations(), f)
    downloadCsv(reservationsCsv(fresh.length ? fresh : rows, cocheraName, rateInfo?.rate ?? null), csvFileName(f))
    onClose()
  }

  const inputClass = 'mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:border-indigo-500 focus:ring-indigo-500 sm:text-sm text-black'
  const Range = ({ label, k }: { label: string; k: keyof CsvFilters }) => (
    <fieldset>
      <legend className="text-sm font-medium text-gray-700">{label}</legend>
      <div className="mt-1 grid grid-cols-2 gap-3">
        <label className="text-xs text-gray-500">
          Desde
          <input type="date" value={f[k].from} onChange={e => setRange(k, 'from', e.target.value)} className={inputClass} />
        </label>
        <label className="text-xs text-gray-500">
          Hasta
          <input type="date" value={f[k].to} onChange={e => setRange(k, 'to', e.target.value)} className={inputClass} />
        </label>
      </div>
    </fieldset>
  )

  return (
    <Modal
      title="Descargar CSV de reservas"
      description="Planilla con toda la información de las reservas (abre en Excel). Los filtros son opcionales e incluyen las fechas elegidas."
      onClose={onClose}
    >
      <div className="space-y-4">
        {Range({ label: 'Fecha de check-in', k: 'checkIn' })}
        {Range({ label: 'Fecha de check-out', k: 'checkOut' })}
        {error ? (
          <p className="text-sm text-red-600">{error}</p>
        ) : (
          <p className="text-sm text-gray-600">
            {rows.length === 1 ? '1 reserva' : `${rows.length} reservas`}
            {f === EMPTY_CSV_FILTERS ? ' (todas)' : ''}
          </p>
        )}
        <div className="flex justify-end gap-2">
          {f !== EMPTY_CSV_FILTERS && (
            <button type="button" onClick={() => setF(EMPTY_CSV_FILTERS)} className="mr-auto text-sm text-indigo-600 hover:text-indigo-800">
              Limpiar filtros
            </button>
          )}
          <button type="button" onClick={onClose} className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50">
            Cancelar
          </button>
          <button
            type="button"
            onClick={download}
            disabled={!!error || !rows.length || busy}
            className="inline-flex items-center gap-2 rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            <Download className="h-4 w-4" /> {busy ? 'Preparando…' : 'Descargar'}
          </button>
        </div>
      </div>
    </Modal>
  )
}
