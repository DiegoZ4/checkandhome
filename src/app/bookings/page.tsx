'use client'

import { useState, useEffect, useRef } from 'react'
import { Calendar, Plus, Search, Eye, Edit, Trash2, SlidersHorizontal, Users, Minus, Check, X, Download, Upload, ChevronDown, ArrowUp, ArrowDown, ArrowUpDown } from 'lucide-react'
import Link from 'next/link'
import Navbar from '@/components/Navbar'
import ReservationsCsvModal from '@/components/ReservationsCsvModal'
import ReservationImportModal from '@/components/ReservationImportModal'
import { reservationImportTemplateCsv } from '@/lib/reservationImport'
import { downloadCsv } from '@/lib/reservationsCsv'
import {
  loadReservations,
  saveReservations,
  Reservation,
  statusLabel,
  getStatusColor,
  getChannelName,
  getConditionName,
  getCurrencyName,
  pendingExpiryLabel,
  currencyRateOf,
  formatRate,
  bookingDisplay,
  formatAmount,
} from '@/lib/reservations'
import { useExchangeRate } from '@/lib/exchangeRate'
import { loadProperties, Property, getZonaList, PROPERTY_TYPES, AMENITIES } from '@/lib/properties'
import { canCurrent, currentUserType, isAdminType } from '@/lib/permissions'
import { formatDay } from '@/lib/rates'
import {
  STATUS_FILTERS, matchesStatus, statusCounts, sortReservations, nextSort, SORTABLE_HEADERS,
  type StatusFilter, type SortState,
} from '@/lib/bookingsView'

// Filtro de estado y orden elegidos: se conservan en la pestaña al ir a Ver / Editar y volver.
const VIEW_KEY = 'checkAndHomeBookingsView'

const BEDROOM_BUCKETS = ['1', '2', '3', '4', '+ de 5'] as const

function matchesBedroomBucket(bedrooms: string, bucket: string) {
  const n = parseInt(bedrooms) || 0
  return bucket === '+ de 5' ? n > 5 : String(n) === bucket
}

export default function BookingsPage() {
  const [reservations, setReservations] = useState<Reservation[]>([])
  const [loading, setLoading] = useState(true)

  // Búsqueda rápida (se aplica mientras se escribe): ID, huésped, DNI, teléfono o propiedad.
  const [fText, setFText] = useState('')

  // Filtro rápido por estado y orden por columna (clic en el encabezado).
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('TODAS')
  const [sort, setSort] = useState<SortState | null>(null)

  // Buscador avanzado
  const [showAdvanced, setShowAdvanced] = useState(false)
  // Descargar CSV (con filtros por fecha de check-in / check-out).
  const [showCsv, setShowCsv] = useState(false)
  // Importar reservas desde Excel / CSV (sólo Admin).
  const [isAdmin, setIsAdmin] = useState(false)
  const [importMenu, setImportMenu] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [importNotice, setImportNotice] = useState('')
  const importMenuRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!importMenu) return
    const close = (e: MouseEvent) => {
      if (!importMenuRef.current?.contains(e.target as Node)) setImportMenu(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [importMenu])
  const [showPax, setShowPax] = useState(false)
  const [fProperty, setFProperty] = useState('')
  const [fCheckIn, setFCheckIn] = useState('')
  const [fCheckOut, setFCheckOut] = useState('')
  const [fMayores, setFMayores] = useState(0)
  const [fMenores, setFMenores] = useState(0)
  const [fHabitaciones, setFHabitaciones] = useState(0)
  const [fMascotas, setFMascotas] = useState(false)
  const [fCochera, setFCochera] = useState(false)

  // Filtros por atributos de la propiedad
  const [fBedrooms, setFBedrooms] = useState<string[]>([])
  const [fPropertyTypes, setFPropertyTypes] = useState<string[]>([])
  const [fZonas, setFZonas] = useState<string[]>([])
  const [fAmenities, setFAmenities] = useState<string[]>([])

  const [applied, setApplied] = useState<null | {
    property: string; checkIn: string; checkOut: string; pax: number; mascotas: boolean; cochera: boolean
    bedrooms: string[]; propertyTypes: string[]; zonas: string[]; amenities: string[]
  }>(null)

  const [properties, setProperties] = useState<Property[]>([])
  // Reservas en pesos: base en dólares, se muestran con la cotización de hoy.
  const { info: rateInfo } = useExchangeRate()
  const liveRate = rateInfo?.rate ?? null

  useEffect(() => {
    setReservations(loadReservations())
    setProperties(loadProperties())
    setIsAdmin(isAdminType(currentUserType()))
    try {
      const v = JSON.parse(sessionStorage.getItem(VIEW_KEY) || 'null')
      if (v && STATUS_FILTERS.some(f => f.id === v.status)) setStatusFilter(v.status)
      if (v?.sort && Object.values(SORTABLE_HEADERS).includes(v.sort.key) && (v.sort.dir === 'asc' || v.sort.dir === 'desc')) setSort(v.sort)
    } catch { /* sin vista guardada */ }
    setLoading(false)
  }, [])

  useEffect(() => {
    if (loading) return
    sessionStorage.setItem(VIEW_KEY, JSON.stringify({ status: statusFilter, sort }))
  }, [loading, statusFilter, sort])

  const toggleInList = (list: string[], value: string, setList: (v: string[]) => void) => {
    setList(list.includes(value) ? list.filter(v => v !== value) : [...list, value])
  }

  // Reservas puede crear y editar, pero no eliminar (para dar de baja se usa el estado Cancelada).
  const canEdit = canCurrent('bookings.edit')
  const canDelete = canCurrent('bookings.delete')

  const deleteReservation = (id: number) => {
    if (!canDelete) return
    if (confirm('¿Estás seguro de que deseas eliminar esta reserva?')) {
      const updated = reservations.filter(r => r.id !== id)
      setReservations(updated)
      saveReservations(updated)
    }
  }

  // "2026-12-18" -> "18/12/2026" (sin pasar por UTC: si no, en Argentina muestra el día anterior).
  const formatDate = formatDay


  const runSearch = () => {
    setApplied({
      property: fProperty.trim().toLowerCase(),
      checkIn: fCheckIn,
      checkOut: fCheckOut,
      pax: fMayores + fMenores,
      mascotas: fMascotas,
      cochera: fCochera,
      bedrooms: fBedrooms,
      propertyTypes: fPropertyTypes,
      zonas: fZonas,
      amenities: fAmenities,
    })
    setShowPax(false)
  }

  const clearSearch = () => {
    setFProperty(''); setFCheckIn(''); setFCheckOut('')
    setFMayores(0); setFMenores(0); setFHabitaciones(0)
    setFMascotas(false); setFCochera(false)
    setFBedrooms([]); setFPropertyTypes([]); setFZonas([]); setFAmenities([])
    setApplied(null)
  }

  // Sin mayúsculas ni acentos ("Peña" = "pena").
  const norm = (v: unknown) =>
    String(v ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  const digits = (v: unknown) => String(v ?? '').replace(/\D/g, '')
  const matchesText = (r: Reservation) => {
    const words = norm(fText).split(/\s+/).filter(Boolean)
    if (!words.length) return true
    const haystack = norm([r.id, r.firstName, r.lastName, r.dni, r.phone, r.propertyName].join(' '))
    const haystackDigits = `${digits(r.dni)} ${digits(r.phone)}`
    // Cada palabra tiene que aparecer en algún dato. Un número (DNI, teléfono) también se
    // encuentra escrito con o sin puntos / guiones: "40.555.373" = "40555373".
    return words.every(w => {
      if (haystack.includes(w)) return true
      const isNumber = /^[\d.\-]+$/.test(w) && digits(w).length > 0
      return isNumber && haystackDigits.includes(digits(w))
    })
  }

  const searched = reservations.filter(r => {
    if (!matchesText(r)) return false
    if (!applied) return true
    if (applied.property && !r.propertyName.toLowerCase().includes(applied.property)) return false
    if (applied.checkIn && r.checkInDate < applied.checkIn) return false
    if (applied.checkOut && r.checkOutDate > applied.checkOut) return false
    // El número de pax debe ser igual o mayor que la búsqueda
    if (applied.pax > 0 && r.guests < applied.pax) return false
    if (applied.mascotas && !r.mascotasEnabled) return false
    if (applied.cochera && !r.cocheraEnabled) return false

    // Filtros por atributos de la propiedad vinculada
    const hasPropertyFilters = applied.bedrooms.length || applied.propertyTypes.length || applied.zonas.length || applied.amenities.length
    if (hasPropertyFilters) {
      const property = properties.find(p => String(p.id) === r.propertyId)
      if (!property) return false
      if (applied.bedrooms.length && !applied.bedrooms.some(b => matchesBedroomBucket(property.bedrooms, b))) return false
      if (applied.propertyTypes.length && !applied.propertyTypes.includes(property.propertyType)) return false
      if (applied.zonas.length && !applied.zonas.includes(property.zona)) return false
      if (applied.amenities.length && !applied.amenities.every(a => property.amenities?.[a])) return false
    }
    return true
  })
  // Cantidades por estado sobre lo buscado; después, el estado elegido y el orden.
  const counts = statusCounts(searched)
  const filtered = sortReservations(searched.filter(r => matchesStatus(r, statusFilter)), sort, liveRate)
  const statusName = STATUS_FILTERS.find(f => f.id === statusFilter)?.name || ''

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="text-center">
          <Calendar className="h-12 w-12 text-indigo-600 mx-auto animate-pulse" />
          <p className="mt-2 text-gray-600">Cargando reservas...</p>
        </div>
      </div>
    )
  }

  const Counter = ({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) => (
    <div className="flex items-center justify-between border border-gray-200 rounded-md px-3 py-2">
      <span className="text-sm text-gray-700">{label}</span>
      <div className="flex items-center space-x-2">
        <button type="button" onClick={() => onChange(Math.max(0, value - 1))} className="h-6 w-6 inline-flex items-center justify-center rounded border border-gray-300 text-gray-600 hover:bg-gray-100">
          <Minus className="h-3 w-3" />
        </button>
        <span className="w-6 text-center text-sm">{value}</span>
        <button type="button" onClick={() => onChange(value + 1)} className="h-6 w-6 inline-flex items-center justify-center rounded border border-gray-300 text-gray-600 hover:bg-gray-100">
          <Plus className="h-3 w-3" />
        </button>
      </div>
    </div>
  )

  const CheckboxGroup = ({
    title, options, selected, onToggle,
  }: {
    title: string
    options: { id: string; name: string }[]
    selected: string[]
    onToggle: (id: string) => void
  }) => (
    <div>
      <p className="text-xs font-semibold text-gray-700 uppercase tracking-wide mb-2">{title}</p>
      <div className="space-y-1.5">
        {options.map(o => (
          <label key={o.id} className="flex items-center text-sm text-gray-700">
            <input
              type="checkbox"
              checked={selected.includes(o.id)}
              onChange={() => onToggle(o.id)}
              className="h-4 w-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500 mr-2"
            />
            {o.name}
          </label>
        ))}
      </div>
    </div>
  )

  const Toggle = ({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) => (
    <div className="flex items-center justify-between border border-gray-200 rounded-md px-3 py-2">
      <span className="text-sm text-gray-700">{label}</span>
      <button
        type="button"
        onClick={() => onChange(!value)}
        className={`relative inline-flex h-6 w-11 flex-shrink-0 rounded-full border-2 border-transparent transition-colors ${value ? 'bg-indigo-600' : 'bg-gray-200'}`}
      >
        <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${value ? 'translate-x-5' : 'translate-x-0'}`} />
      </button>
    </div>
  )

  return (
    <div className="min-h-screen bg-gray-50">
      <Navbar title="Reservas - Check and Home" />
      <div className="max-w-full mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {/* Header */}
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center mb-6">
          <div className="flex items-center">
            <Calendar className="h-8 w-8 text-indigo-600 mr-3" />
            <h1 className="text-3xl font-bold text-gray-900">Reservas</h1>
          </div>
          <div className="mt-4 flex flex-wrap gap-2 sm:mt-0">
            <button
              type="button"
              onClick={() => setShowCsv(true)}
              disabled={!reservations.length}
              className="inline-flex items-center px-4 py-2 border border-gray-300 shadow-sm text-sm font-medium rounded-md text-gray-700 bg-white hover:bg-gray-50 disabled:opacity-50"
            >
              <Download className="h-4 w-4 mr-2" />
              Descargar CSV
            </button>
            {canEdit && <Link
              href="/bookings/new"
              className="inline-flex items-center px-4 py-2 border border-transparent shadow-sm text-sm font-medium rounded-md text-white bg-indigo-600 hover:bg-indigo-700"
            >
              <Plus className="h-4 w-4 mr-2" />
              Agregar Reserva
            </Link>}
            {canEdit && isAdmin && (
              <div className="relative" ref={importMenuRef}>
                <button
                  type="button"
                  id="importMenuButton"
                  onClick={() => setImportMenu(v => !v)}
                  aria-haspopup="menu"
                  aria-expanded={importMenu}
                  className="inline-flex items-center px-4 py-2 border border-gray-300 shadow-sm text-sm font-medium rounded-md text-gray-700 bg-white hover:bg-gray-50"
                >
                  <Upload className="h-4 w-4 mr-2" />
                  Importar
                  <ChevronDown className="h-4 w-4 ml-1" />
                </button>
                {importMenu && (
                  <div role="menu" className="absolute right-0 z-20 mt-2 w-60 rounded-md border border-gray-200 bg-white py-1 shadow-lg">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => { setImportMenu(false); setImportNotice(''); setImportOpen(true) }}
                      className="flex w-full items-center px-4 py-2 text-left text-sm text-gray-700 hover:bg-gray-100"
                    >
                      <Upload className="h-4 w-4 mr-2 text-indigo-600" />
                      Desde Excel o CSV…
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => { setImportMenu(false); downloadCsv(reservationImportTemplateCsv(), 'Plantilla reservas.csv') }}
                      className="flex w-full items-center px-4 py-2 text-left text-sm text-gray-700 hover:bg-gray-100"
                    >
                      <Download className="h-4 w-4 mr-2 text-indigo-600" />
                      Descargar plantilla (CSV)
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {importNotice && (
          <div id="importNotice" className="mb-4 flex items-start justify-between gap-3 rounded-md border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800">
            <span>{importNotice}</span>
            <button type="button" onClick={() => setImportNotice('')} className="text-green-700 hover:text-green-900" aria-label="Cerrar">
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        {importOpen && (
          <ReservationImportModal
            onClose={() => setImportOpen(false)}
            onImported={({ reservations: n, blocks, cocheras }) => {
              setImportOpen(false)
              setReservations(loadReservations())
              setImportNotice([
                n ? `Se importaron ${n === 1 ? '1 reserva' : `${n} reservas`}. Completá en cada una los datos que faltan (Editar).` : '',
                blocks ? `Se cerraron en el calendario las fechas de ${blocks === 1 ? '1 bloqueo' : `${blocks} bloqueos`} (dueños, arreglos).` : '',
                cocheras ? `Se ${cocheras === 1 ? 'creó 1 cochera' : `crearon ${cocheras} cocheras`}: completá su dirección en Propiedades → Cocheras.` : '',
              ].filter(Boolean).join(' '))
            }}
          />
        )}

        {showCsv && (
          <ReservationsCsvModal
            reservations={reservations}
            cocheraName={id => properties.find(p => String(p.id) === String(id))?.name || ''}
            onClose={() => setShowCsv(false)}
          />
        )}

        {/* Buscador */}
        <div className="mb-6">
          <label className="block text-sm font-medium text-gray-700 mb-1">Buscador</label>
          <div className="flex items-center space-x-2">
            <div className="relative max-w-md flex-1">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                <Search className="h-5 w-5 text-gray-400" />
              </div>
              <input
                type="search"
                value={fText}
                onChange={(e) => setFText(e.target.value)}
                className="block w-full pl-10 pr-9 rounded-full border-gray-300 shadow-sm focus:border-indigo-500 focus:ring-indigo-500 sm:text-sm text-black"
                placeholder="Buscar por nombre, apellido, DNI, teléfono, N° o propiedad..."
              />
              {fText && (
                <button
                  type="button"
                  onClick={() => setFText('')}
                  className="absolute inset-y-0 right-0 pr-3 flex items-center text-gray-400 hover:text-gray-600"
                  title="Borrar búsqueda"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
            <button
              onClick={() => setShowAdvanced(s => !s)}
              className="inline-flex items-center justify-center h-9 w-9 rounded-md border border-gray-300 text-gray-500 hover:bg-gray-100"
              title="Búsqueda avanzada"
            >
              <SlidersHorizontal className="h-4 w-4" />
            </button>
          </div>

          {/* Buscador avanzado */}
          {showAdvanced && (
            <div className="mt-3 flex flex-col gap-4 bg-white border border-gray-200 rounded-lg p-3 shadow-sm max-w-3xl">
              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <label className="block text-xs text-gray-500 mb-1">Nombre de la propiedad</label>
                  <input type="text" value={fProperty} onChange={(e) => setFProperty(e.target.value)} className="rounded-md border-gray-300 shadow-sm sm:text-sm text-black" placeholder="Propiedad" />
                </div>
                <div>
                  <label className="block text-xs text-gray-500 mb-1">Check - in</label>
                  <input type="date" value={fCheckIn} onChange={(e) => setFCheckIn(e.target.value)} className="rounded-md border-gray-300 shadow-sm sm:text-sm text-black" />
                </div>
                <div>
                  <label className="block text-xs text-gray-500 mb-1">Check - out</label>
                  <input type="date" value={fCheckOut} onChange={(e) => setFCheckOut(e.target.value)} className="rounded-md border-gray-300 shadow-sm sm:text-sm text-black" />
                </div>
                <div className="relative">
                  <label className="block text-xs text-gray-500 mb-1">PAX</label>
                  <button
                    type="button"
                    onClick={() => setShowPax(s => !s)}
                    className="inline-flex items-center rounded-md border border-gray-300 px-3 py-2 sm:text-sm text-gray-700 bg-white hover:bg-gray-50"
                  >
                    <Users className="h-4 w-4 mr-2 text-gray-400" />
                    {fMayores + fMenores > 0 ? `${fMayores + fMenores} pax` : 'PAX'}
                  </button>

                  {/* Popover PAX (no obligatorio) */}
                  {showPax && (
                    <div className="absolute z-10 mt-2 w-64 bg-white border border-gray-200 rounded-lg shadow-lg p-3 space-y-2">
                      <Counter label="Mayores" value={fMayores} onChange={setFMayores} />
                      <Counter label="Menores" value={fMenores} onChange={setFMenores} />
                      <Counter label="Habitaciones" value={fHabitaciones} onChange={setFHabitaciones} />
                      <Toggle label="Mascotas" value={fMascotas} onChange={setFMascotas} />
                      <Toggle label="Cochera" value={fCochera} onChange={setFCochera} />
                      <p className="text-[11px] text-gray-400 pt-1">No obligatorio</p>
                    </div>
                  )}
                </div>
              </div>

              {/* Filtros por atributos de la propiedad */}
              <div className="border-t border-gray-100 pt-4">
                <p className="text-sm font-semibold text-gray-800 mb-3">FILTROS</p>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-6">
                  <CheckboxGroup
                    title="Habitaciones"
                    options={BEDROOM_BUCKETS.map(b => ({ id: b, name: b }))}
                    selected={fBedrooms}
                    onToggle={(id) => toggleInList(fBedrooms, id, setFBedrooms)}
                  />
                  <CheckboxGroup
                    title="Tipo de alojamiento"
                    options={PROPERTY_TYPES as unknown as { id: string; name: string }[]}
                    selected={fPropertyTypes}
                    onToggle={(id) => toggleInList(fPropertyTypes, id, setFPropertyTypes)}
                  />
                  <CheckboxGroup
                    title="Zonas"
                    options={getZonaList().map(z => ({ id: z, name: z }))}
                    selected={fZonas}
                    onToggle={(id) => toggleInList(fZonas, id, setFZonas)}
                  />
                  <CheckboxGroup
                    title="Comodidades"
                    options={AMENITIES as unknown as { id: string; name: string }[]}
                    selected={fAmenities}
                    onToggle={(id) => toggleInList(fAmenities, id, setFAmenities)}
                  />
                </div>
              </div>

              <div className="flex items-center gap-3 border-t border-gray-100 pt-4">
                <button onClick={runSearch} className="inline-flex items-center px-4 py-2 rounded-md text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700">
                  <Check className="h-4 w-4 mr-1" />
                  Buscar
                </button>
                {applied && (
                  <button onClick={clearSearch} className="inline-flex items-center px-3 py-2 rounded-md text-sm font-medium text-gray-600 hover:bg-gray-100">
                    <X className="h-4 w-4 mr-1" />
                    Limpiar
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Filtro rápido por estado */}
        <div className="mb-4" role="group" aria-label="Filtrar por estado">
          <p className="mb-1 text-sm font-medium text-gray-700">Estado</p>
          <div id="statusFilter" className="flex flex-wrap gap-2">
            {STATUS_FILTERS.filter(f => f.id !== 'PENDIENTE_SIN_TIPO' || counts[f.id] > 0 || statusFilter === f.id).map(f => {
              const active = statusFilter === f.id
              const pending = f.id.startsWith('PENDIENTE')
              return (
                <button key={f.id} type="button" data-status-filter={f.id} aria-pressed={active}
                  onClick={() => setStatusFilter(f.id)}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-medium transition-colors ${
                    active
                      ? 'border-indigo-600 bg-indigo-600 text-white'
                      : pending && counts[f.id] > 0
                        ? 'border-yellow-300 bg-yellow-50 text-yellow-900 hover:bg-yellow-100'
                        : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50'
                  }`}>
                  {f.name}
                  <span className={`rounded-full px-1.5 text-xs ${active ? 'bg-white/20 text-white' : 'bg-gray-100 text-gray-600'}`}>{counts[f.id]}</span>
                </button>
              )
            })}
          </div>
        </div>

        {/* Tabla */}
        {filtered.length === 0 ? (
          <div className="bg-white shadow rounded-lg">
            <div className="text-center py-12">
              <Calendar className="mx-auto h-12 w-12 text-gray-400" />
              <h3 className="mt-2 text-sm font-medium text-gray-900">
                {reservations.length === 0 ? 'No hay reservas registradas'
                  : statusFilter !== 'TODAS' && searched.length > 0 ? `No hay reservas en «${statusName}»`
                  : 'No se encontraron resultados'}
              </h3>
              <p className="mt-1 text-sm text-gray-500">
                {reservations.length === 0 ? 'Comienza agregando una nueva reserva.' : 'Prueba con otros criterios de búsqueda.'}
              </p>
              {reservations.length > 0 && statusFilter !== 'TODAS' && (
                <button type="button" onClick={() => setStatusFilter('TODAS')}
                  className="mt-4 inline-flex items-center rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50">
                  Ver todas las reservas
                </button>
              )}
              {reservations.length === 0 && canEdit && (
                <div className="mt-6">
                  <Link href="/bookings/new" className="inline-flex items-center px-4 py-2 border border-transparent shadow-sm text-sm font-medium rounded-md text-white bg-indigo-600 hover:bg-indigo-700">
                    <Plus className="h-4 w-4 mr-2" />
                    Agregar Reserva
                  </Link>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="bg-white shadow rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-gray-200 text-sm">
                <thead className="bg-gray-100">
                  <tr>
                    <th className="sticky left-0 z-10 bg-gray-100 px-3 py-3 text-left text-xs font-medium text-gray-600 uppercase tracking-wider whitespace-nowrap">Acciones</th>
                    {['ID', 'Estado', 'Propiedad', 'Check-in', 'Check-out', 'Pax', 'Nombre', 'Apellido', 'Teléfono', 'DNI', 'Archivo', 'Moneda', 'Cotización', 'Canal', 'Noches', 'Valor noches', 'Mascotas', 'Cochera', 'Cargos', 'Descuentos', 'Total'].map((h) => (
                      <th key={h} scope="col"
                        aria-sort={sort && SORTABLE_HEADERS[h] === sort.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                        className="px-3 py-3 text-left text-xs font-medium text-gray-600 uppercase tracking-wider whitespace-nowrap">
                        {SORTABLE_HEADERS[h] ? (
                          <button type="button" data-sort={SORTABLE_HEADERS[h]} onClick={() => setSort(nextSort(sort, SORTABLE_HEADERS[h]))}
                            title={`Ordenar por ${h}`}
                            className={`group inline-flex items-center gap-1 uppercase tracking-wider hover:text-gray-900 ${sort?.key === SORTABLE_HEADERS[h] ? 'text-indigo-700' : ''}`}>
                            {h}
                            {sort?.key === SORTABLE_HEADERS[h]
                              ? (sort.dir === 'asc' ? <ArrowUp className="h-3.5 w-3.5" /> : <ArrowDown className="h-3.5 w-3.5" />)
                              : <ArrowUpDown className="h-3.5 w-3.5 text-gray-400 group-hover:text-gray-600" />}
                          </button>
                        ) : h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="bg-white divide-y divide-gray-200">
                  {filtered.map((r) => (
                    <tr key={r.id} className="hover:bg-gray-50 whitespace-nowrap">
                      <td className="sticky left-0 z-10 bg-white px-3 py-3">
                        <div className="flex space-x-2">
                          <Link href={`/bookings/${r.id}`} className="text-indigo-600 hover:text-indigo-900" title="Ver"><Eye className="h-4 w-4" /></Link>
                          {canEdit && <Link href={`/bookings/new?id=${r.id}`} className="text-gray-600 hover:text-gray-900" title="Editar"><Edit className="h-4 w-4" /></Link>}
                          {canDelete && <button className="text-red-600 hover:text-red-900" onClick={() => deleteReservation(r.id)} title="Eliminar"><Trash2 className="h-4 w-4" /></button>}
                        </div>
                      </td>
                      <td className="px-3 py-3 text-gray-500">{r.id}</td>
                      <td className="px-3 py-3">
                        <span className={`px-2 py-1 text-xs font-medium rounded-full ${getStatusColor(r.status)}`}>{statusLabel(r)}</span>
                        {pendingExpiryLabel(r) && (
                          <span className={`mt-1 block whitespace-nowrap text-xs ${pendingExpiryLabel(r) === 'vencida' ? 'text-red-600' : 'text-gray-500'}`}>
                            {pendingExpiryLabel(r)}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-3 font-medium text-gray-900">{r.propertyName}</td>
                      <td className="px-3 py-3 text-gray-700">{formatDate(r.checkInDate)}</td>
                      <td className="px-3 py-3 text-gray-700">{formatDate(r.checkOutDate)}</td>
                      <td className="px-3 py-3 text-gray-700">{r.guests}</td>
                      <td className="px-3 py-3 text-gray-700">{r.firstName}</td>
                      <td className="px-3 py-3 text-gray-700">{r.lastName}</td>
                      <td className="px-3 py-3 text-gray-700">{r.phone}</td>
                      <td className="px-3 py-3 text-gray-700">{r.dni}</td>
                      <td className="px-3 py-3">
                        <span className={`text-xs font-medium ${r.hasAttachment ? 'text-green-600' : 'text-red-600'}`}>{r.hasAttachment ? 'Sí' : 'No'}</span>
                      </td>
                      <td className="px-3 py-3 text-gray-700">{getCurrencyName(r.currency)}</td>
                      <td className="px-3 py-3 text-gray-700" title={currencyRateOf(r)?.basis || undefined}>
                        {currencyRateOf(r) ? `$${formatRate(currencyRateOf(r)!.rate)}` : '-'}
                      </td>
                      <td className="px-3 py-3 text-gray-700">
                        {getChannelName(r.channel)}
                        {r.condition && ` (${getConditionName(r.condition)})`}
                      </td>
                      <td className="px-3 py-3 text-gray-700">{r.nights}</td>
                      {(() => {
                        const d = bookingDisplay(r, liveRate)
                        const a = (v: number) => formatAmount(d, v)
                        return (
                          <>
                            <td className="px-3 py-3 text-gray-700">{a(d.valorNoches)}</td>
                            <td className="px-3 py-3 text-gray-700">{r.mascotasEnabled ? a(d.mascotasValue) : '-'}</td>
                            <td className="px-3 py-3 text-gray-700">{r.cocheraEnabled ? a(d.cocheraValue) : '-'}</td>
                            <td className="px-3 py-3 text-gray-700">{a(d.cargos)}</td>
                            <td className="px-3 py-3 text-gray-700">{r.descuento ? `${r.descuento}%` : '-'}</td>
                            <td className="px-3 py-3 font-medium text-gray-900" title={d.rate ? `En pesos con la cotización de hoy ($${formatRate(d.rate)})` : undefined}>
                              {a(d.pagar)}
                            </td>
                          </>
                        )
                      })()}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
