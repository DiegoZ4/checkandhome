'use client'

import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, Search, SlidersHorizontal, X } from 'lucide-react'
import Link from 'next/link'
import Navbar from '@/components/Navbar'
import ExchangeRatePanel from '@/components/ExchangeRatePanel'
import SearchBar, { ALL_ZONES, EMPTY_SEARCH, guestsLabel, petsLabel, type SearchValues } from '@/components/availability/SearchBar'
import MoreFiltersModal from '@/components/availability/MoreFiltersModal'
import ResultCard from '@/components/availability/ResultCard'
import QuoteDetail from '@/components/availability/QuoteDetail'
import UnitToggle from '@/components/availability/UnitToggle'
import PropertyMultiSelect from '@/components/availability/PropertyMultiSelect'
import AvailabilityCalendar, { startFor, type CalendarSpan } from '@/components/availability/AvailabilityCalendar'
import { AMENITIES, loadProperties } from '@/lib/properties'
import { loadAvailabilityData, useExchangeRate } from '@/lib/exchangeRate'
import { stayNights, type Unit } from '@/lib/availability'
import { NO_FILTERS, byName, onlySelected, runSearch, searchableProperties, zonesOf, type ExtraFilters, type SearchResult } from '@/lib/availabilitySearch'
import { loadSearchState, saveSearchState, type CalendarSortKey, type SortKey } from '@/lib/searchState'
import { loadQuoteHandoff } from '@/lib/quoteHandoff'
import { DATA_UPDATED_EVENT, pullFromServer } from '@/lib/cloudSync'

const amenityName = (id: string) => AMENITIES.find(a => a.id === id)?.name || id
const SORTS: { id: SortKey; name: string }[] = [
  { id: 'totalAsc', name: 'Menor precio total' },
  { id: 'totalDesc', name: 'Mayor precio total' },
  { id: 'nightAsc', name: 'Menor promedio por noche' },
  { id: 'nameAsc', name: 'Nombre (A–Z)' },
]
const CALENDAR_SORTS: { id: CalendarSortKey; name: string }[] = [
  { id: 'free', name: 'Más noches libres' },
  { id: 'nameAsc', name: 'Nombre (A–Z)' },
]

/**
 * Ordena por el cálculo de la tarjeta 02. Primero los que permiten reservar; los que tienen una
 * pendiente de DNI (No disponible) y los que no se pueden cotizar van al final.
 */
function sortResults(list: SearchResult[], sort: SortKey): SearchResult[] {
  const priced = (r: SearchResult) => r.quote.missingRates.length === 0 && !r.quote.needsRate
  return [...list].sort((a, b) => {
    if (a.quote.available !== b.quote.available) return a.quote.available ? -1 : 1
    if (priced(a) !== priced(b)) return priced(a) ? -1 : 1
    if (sort === 'nameAsc') return byName(a.property, b.property)
    if (sort === 'totalDesc') return b.quote.stayTotal - a.quote.stayTotal
    if (sort === 'nightAsc') return a.quote.averagePerNight - b.quote.averagePerNight
    return a.quote.stayTotal - b.quote.stayTotal
  })
}

/** Chip de un criterio activo; con onRemove muestra la ✕ para quitarlo. */
function Chip({ label, onRemove }: { label: string; onRemove?: () => void }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-3 py-1 text-xs font-medium text-indigo-700">
      {label}
      {onRemove && (
        <button type="button" onClick={onRemove} aria-label={`Quitar ${label}`} className="text-indigo-400 hover:text-indigo-700">
          <X className="h-3 w-3" />
        </button>
      )}
    </span>
  )
}

/**
 * Buscador de disponibilidad (Tarifas y Disponibilidad → Buscador de disponibilidad).
 * Acceso para cualquiera que consulte disponibilidad, incluido el usuario Reservas.
 * Búsqueda (barra), filtros (Más filtros), orden y moneda se guardan acá, en la página,
 * para que todas las vistas (Tarjetas, Calendario, Detalle, cotización) usen los mismos
 * criterios y el mismo cálculo: runSearch() / quoteStay(). Al volver del detalle se
 * conserva todo.
 */
export default function AvailabilitySearchPage() {
  // CloudSyncGate no renderiza en el servidor: se puede leer localStorage al iniciar.
  const [properties, setProperties] = useState(() => loadProperties())
  const zones = useMemo(() => zonesOf(properties), [properties])
  const [base, setBase] = useState(() => loadAvailabilityData(null))
  // Cotización del dólar compartida por toda la app (también si se vuelve directo al detalle).
  const { info: rateInfo } = useExchangeRate()
  const usdArs = rateInfo?.rate ?? null

  // Estado guardado en la pestaña: al volver (desde el formulario de reserva, Atrás o el menú)
  // se retoma la misma búsqueda, vista y detalle.
  const [saved] = useState(loadSearchState)
  const [bar, setBar] = useState<SearchValues>(saved.bar ?? EMPTY_SEARCH) // lo que muestra la barra
  const [applied, setApplied] = useState<SearchValues | null>(saved.applied ?? null) // última búsqueda ejecutada
  const [filters, setFilters] = useState<ExtraFilters>(saved.filters ?? NO_FILTERS) // Más filtros aplicados
  const [showFilters, setShowFilters] = useState(false)
  const [sort, setSort] = useState<SortKey>(saved.sort ?? 'totalAsc')
  const [unit, setUnit] = useState<Unit>(saved.unit ?? 'USD') // moneda en que se muestran los importes
  const [detailId, setDetailId] = useState<number | null>(saved.detailId ?? null) // departamento en "Ver detalle"
  // Vista y período visible del calendario (se conservan al volver del detalle).
  const [view, setView] = useState<'cards' | 'calendar'>(saved.view ?? 'cards')
  const [span, setSpan] = useState<CalendarSpan>(saved.span ?? 14)
  const [calStart, setCalStart] = useState<string | null>(saved.calStart ?? null)
  // Buscador de propiedades (varias a la vez; [] = todas) y orden del calendario.
  const [propertyIds, setPropertyIds] = useState<string[]>(Array.isArray(saved.propertyIds) ? saved.propertyIds.map(String) : [])
  const [calSort, setCalSort] = useState<CalendarSortKey>(saved.calSort === 'nameAsc' ? 'nameAsc' : 'free')

  useEffect(() => {
    saveSearchState({ bar, applied, filters, sort, unit, detailId, view, span, calStart, propertyIds, calSort })
  }, [bar, applied, filters, sort, unit, detailId, view, span, calStart, propertyIds, calSort])

  // Volviendo del formulario de reserva al mismo detalle: se recupera la cochera, la seña y
  // la cotización del dólar con que se armó la cotización.
  const [handoff] = useState(loadQuoteHandoff)

  // Disponibilidad al día: cuando cambian reservas, tarifas o propiedades (una reserva que se
  // confirma, se cancela o cambia de pendiente de seña a DNI, acá o en otra computadora) se
  // vuelve a calcular con la misma búsqueda. Al volver a la pestaña se consulta el servidor.
  useEffect(() => {
    const reload = () => {
      setProperties(loadProperties())
      setBase(loadAvailabilityData(null))
    }
    const onVisible = () => { if (document.visibilityState === 'visible') void pullFromServer() }
    window.addEventListener(DATA_UPDATED_EVENT, reload)
    window.addEventListener('checkandpoint:data-restored', reload)
    window.addEventListener('storage', reload) // otra pestaña
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener(DATA_UPDATED_EVENT, reload)
      window.removeEventListener('checkandpoint:data-restored', reload)
      window.removeEventListener('storage', reload)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  const data = useMemo(() => ({ ...base, usdArs }), [base, usdArs])
  // Alojamientos que se pueden elegir y los que entran en la búsqueda (los elegidos, o todos).
  const selectable = useMemo(() => searchableProperties(properties), [properties])
  const pool = useMemo(() => onlySelected(selectable, propertyIds), [selectable, propertyIds])
  const chosen = useMemo(
    () => selectable.filter(p => propertyIds.includes(String(p.id))).sort(byName),
    [selectable, propertyIds],
  )
  // Tarjetas: sólo libres toda la estadía. Calendario: también parciales (mismos filtros).
  const results = useMemo(
    () => (applied ? sortResults(runSearch(pool, applied, data, filters), sort) : []),
    [applied, pool, data, filters, sort],
  )
  // Tarjetas que permiten reservar (libres toda la estadía: sin pendiente de DNI en esas fechas).
  const bookableCount = results.filter(r => r.quote.available).length
  const calendarResults = useMemo(
    () => {
      if (!applied) return []
      const list = runSearch(pool, applied, data, filters, { partial: true })
      return calSort === 'nameAsc' ? [...list].sort((a, b) => byName(a.property, b.property)) : list
    },
    [applied, pool, data, filters, calSort],
  )

  const onSearch = (values: SearchValues) => {
    // Datos frescos (reservas/tarifas que pudieron cambiar desde que se abrió la página).
    setProperties(loadProperties())
    setBase(loadAvailabilityData(null))
    setApplied(values)
    setCalStart(null) // el calendario vuelve a mostrar la nueva estadía
  }

  const setZone = (zone: string) => {
    setBar(b => ({ ...b, zone }))
    setApplied(a => (a ? { ...a, zone } : a))
  }

  const applyFilters = (next: ExtraFilters, zone: string) => {
    setFilters(next)
    setZone(zone)
    setShowFilters(false)
  }

  // Limpiar: quita los filtros adicionales (y la zona); conserva fechas, huéspedes y mascotas.
  const clearFilters = () => {
    setFilters(f => ({ ...NO_FILTERS, currency: f.currency }))
    setZone(ALL_ZONES)
    setShowFilters(false)
  }

  const openDetail = (id: number) => {
    setDetailId(id)
    window.scrollTo({ top: 0 })
  }

  const patchFilters = (patch: Partial<ExtraFilters>) => setFilters(f => ({ ...f, ...patch }))
  // Los chips de presupuesto se muestran en la moneda en que se cargaron los límites.
  const budget = (v: string) => `${filters.currency === 'ARS' ? '$' : 'USD'} ${Number(v).toLocaleString('es-AR')}`
  const nights = applied ? stayNights(applied.checkIn, applied.checkOut).length : 0
  const wantsGarage = filters.amenities.includes('cochera')
  const detail = detailId !== null ? properties.find(p => p.id === detailId) : undefined
  const detailInitial = handoff && detail && applied
    && handoff.propertyId === String(detail.id) && handoff.checkIn === applied.checkIn && handoff.checkOut === applied.checkOut
    && handoff.adults === applied.adults && handoff.minors === applied.minors && handoff.pets === applied.pets
    ? { garage: handoff.garage, senaPct: handoff.senaPct, usdArs: handoff.usdArs, rateBasis: handoff.rateBasis, quotedAt: handoff.quotedAt }
    : undefined

  return (
    <div className="min-h-screen bg-gray-50">
      <Navbar title="Buscar disponibilidad - Check and Home" />
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {applied && detail ? (
          <QuoteDetail
            property={detail}
            request={{ ...applied, garage: false }}
            initial={detailInitial}
            data={data}
            unit={unit}
            onUnit={setUnit}
            onBack={() => setDetailId(null)}
          />
        ) : (
          <>
            <Link href="/rates" className="inline-flex items-center text-sm font-medium text-gray-500 hover:text-gray-700 mb-4">
              <ArrowLeft className="h-4 w-4 mr-2" /> Volver a Tarifas y Disponibilidad
            </Link>
            <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
              <div className="flex items-center">
                <Search className="h-8 w-8 text-indigo-600 mr-3" />
                <h1 className="text-3xl font-bold text-gray-900">Buscar disponibilidad</h1>
              </div>
              <div className="w-full sm:w-auto sm:flex-1 sm:pl-4">
                <PropertyMultiSelect properties={selectable} value={propertyIds} onChange={setPropertyIds} />
              </div>
              <UnitToggle value={unit} onChange={setUnit} disabledArs={!usdArs} />
            </div>

            <SearchBar value={bar} zones={zones} onChange={setBar} onSearch={onSearch} />

            {/* Más filtros + criterios activos */}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => setShowFilters(true)}
                className="inline-flex items-center gap-2 rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50">
                <SlidersHorizontal className="h-4 w-4" /> Más filtros
              </button>
              {applied && (
                <>
                  <Chip label={`${nights} noche${nights === 1 ? '' : 's'}`} />
                  <Chip label={guestsLabel(applied)} />
                  {applied.pets > 0 && <Chip label={petsLabel(applied.pets)} />}
                </>
              )}
              {chosen.slice(0, 8).map(p => (
                <Chip key={p.id} label={p.name} onRemove={() => setPropertyIds(ids => ids.filter(id => id !== String(p.id)))} />
              ))}
              {chosen.length > 8 && <Chip label={`+${chosen.length - 8} propiedades`} />}
              {(applied ?? bar).zone !== ALL_ZONES && <Chip label={(applied ?? bar).zone} onRemove={() => setZone(ALL_ZONES)} />}
              {filters.totalMin && <Chip label={`Total desde ${budget(filters.totalMin)}`} onRemove={() => patchFilters({ totalMin: '' })} />}
              {filters.totalMax && <Chip label={`Total hasta ${budget(filters.totalMax)}`} onRemove={() => patchFilters({ totalMax: '' })} />}
              {filters.nightMin && <Chip label={`Noche desde ${budget(filters.nightMin)}`} onRemove={() => patchFilters({ nightMin: '' })} />}
              {filters.nightMax && <Chip label={`Noche hasta ${budget(filters.nightMax)}`} onRemove={() => patchFilters({ nightMax: '' })} />}
              {filters.minBedrooms && <Chip label={`Habitaciones mín. ${filters.minBedrooms}`} onRemove={() => patchFilters({ minBedrooms: '' })} />}
              {filters.maxSeaDistance && <Chip label={`Hasta ${filters.maxSeaDistance} m del mar`} onRemove={() => patchFilters({ maxSeaDistance: '' })} />}
              {filters.amenities.map(a => (
                <Chip key={a} label={amenityName(a)} onRemove={() => patchFilters({ amenities: filters.amenities.filter(x => x !== a) })} />
              ))}
            </div>

            <div className="mt-3">
              <ExchangeRatePanel />
            </div>

            {!applied ? (
              <div className="mt-6 bg-white shadow rounded-lg p-10 text-center">
                <Search className="h-12 w-12 text-gray-300 mx-auto" />
                <p className="mt-3 text-sm text-gray-500">Elegí las fechas y presioná Buscar para ver los alojamientos disponibles.</p>
              </div>
            ) : (
              <div className="mt-6">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-4">
                    <h2 className="text-lg font-semibold text-gray-900">
                      {view === 'cards'
                        // Las que tienen una reserva pendiente de DNI en esas fechas no permiten reservar.
                        ? `${results.length} alojamiento${results.length === 1 ? '' : 's'} · ${bookableCount} disponible${bookableCount === 1 ? '' : 's'} toda la estadía`
                        : `${calendarResults.length} alojamiento${calendarResults.length === 1 ? '' : 's'} · ${results.length} libre${results.length === 1 ? '' : 's'} toda la estadía`}
                    </h2>
                    {view === 'calendar' && calendarResults.length > 1 && (
                      <label className="flex items-center gap-2 text-sm text-gray-600">
                        Ordenar:
                        <select id="calendarSort" value={calSort} onChange={e => setCalSort(e.target.value as CalendarSortKey)}
                          className="rounded-md border-gray-300 text-sm text-black focus:border-indigo-500 focus:ring-indigo-500">
                          {CALENDAR_SORTS.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                        </select>
                      </label>
                    )}
                    {view === 'cards' && results.length > 1 && (
                      <label className="flex items-center gap-2 text-sm text-gray-600">
                        Ordenar:
                        <select id="cardsSort" value={sort} onChange={e => setSort(e.target.value as SortKey)}
                          className="rounded-md border-gray-300 text-sm text-black focus:border-indigo-500 focus:ring-indigo-500">
                          {SORTS.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                        </select>
                      </label>
                    )}
                  </div>
                  <div className="inline-flex overflow-hidden rounded-md border border-gray-300" role="group" aria-label="Vista de resultados">
                    {([['cards', 'Tarjetas'], ['calendar', 'Calendario']] as const).map(([v, label]) => (
                      <button key={v} type="button" onClick={() => setView(v)} aria-pressed={view === v}
                        className={`px-4 py-1.5 text-sm font-medium ${view === v ? 'bg-indigo-600 text-white' : 'bg-white text-gray-700 hover:bg-gray-50'}`}>
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {view === 'calendar' ? (
                  calendarResults.length === 0 ? (
                    <div className="bg-white shadow rounded-lg p-8 text-center text-sm text-gray-500">
                      No hay alojamientos que cumplan los requisitos de la búsqueda y los filtros seleccionados{chosen.length ? ' entre las propiedades elegidas' : ''}.
                    </div>
                  ) : (
                    <AvailabilityCalendar
                      results={calendarResults}
                      checkIn={applied.checkIn}
                      checkOut={applied.checkOut}
                      data={data}
                      unit={unit}
                      span={span}
                      start={calStart ?? startFor(applied.checkIn, span)}
                      onSpan={setSpan}
                      onStart={setCalStart}
                      onDetail={openDetail}
                    />
                  )
                ) : results.length === 0 ? (
                  <div className="bg-white shadow rounded-lg p-8 text-center text-sm text-gray-500">
                    No hay alojamientos disponibles para toda la estadía con los filtros seleccionados{chosen.length ? ' entre las propiedades elegidas' : ''}.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
                    {results.map(({ property, quote }) => (
                      <ResultCard
                        key={property.id}
                        property={property}
                        quote={quote}
                        pets={applied.pets}
                        wantsGarage={wantsGarage}
                        unit={unit}
                        usdArs={usdArs}
                        onDetail={() => openDetail(property.id)}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {showFilters && (
        <MoreFiltersModal
          filters={filters}
          zone={bar.zone}
          zones={zones}
          usdArs={usdArs}
          onApply={applyFilters}
          onClear={clearFilters}
          onClose={() => setShowFilters(false)}
        />
      )}
    </div>
  )
}
