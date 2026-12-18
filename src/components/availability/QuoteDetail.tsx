'use client'

import { useEffect, useState } from 'react'
import { rateBasis, useExchangeRate } from '@/lib/exchangeRate'
import { useRouter } from 'next/navigation'
import { ArrowLeft, Calendar, CalendarPlus, Check, CheckCircle2, ChevronLeft, ChevronRight, Copy, Home, Images, MapPin, ShieldCheck, X } from 'lucide-react'
import { buildQuoteMessage, quotedTotal, senaAmount, type SenaPct } from '@/lib/quoteMessage'
import { copyText } from '@/lib/reservationSummary'
import { saveQuoteHandoff } from '@/lib/quoteHandoff'
import { canCurrent } from '@/lib/permissions'
import { AMENITIES, type Property } from '@/lib/properties'
import CopyPropertyInfoButton from '@/components/CopyPropertyInfoButton'
import { formatUnit, pendingKindOf, pendingOf, quoteStay, type AvailabilityData, type NightIssue, type StayRequest, type Unit } from '@/lib/availability'
import { PENDING_DNI_BLOCKED, PENDING_SENA_WARNING, SENA_PCT_DEFAULT, type Reservation } from '@/lib/reservations'
import ConfirmDialog from '@/components/ConfirmDialog'
import UnitToggle from './UnitToggle'

const longDate = (d: string) => {
  const [y, m, day] = d.split('-').map(Number)
  return new Date(y, m - 1, day).toLocaleDateString('es-AR', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
}
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
const shortDate = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`
const REASON: Record<NightIssue, string> = {
  reservada: 'ocupada por una reserva confirmada',
  pendiente_dni: 'ocupada por una reserva pendiente de DNI',
  bloqueada: 'bloqueada por la oficina',
}
const guestOf = (r: Reservation) => `${r.firstName} ${r.lastName}`.trim() || `Reserva #${r.id}`

function Row({ label, value, strong = false, hint }: { label: string; value: string; strong?: boolean; hint?: string }) {
  return (
    <div className={`flex items-baseline justify-between gap-4 py-1.5 ${strong ? 'text-base font-semibold text-gray-900' : 'text-sm text-gray-700'}`}>
      <span>
        {label}
        {hint && <small className="block text-xs font-normal text-gray-500">{hint}</small>}
      </span>
      <span className="whitespace-nowrap">{value}</span>
    </div>
  )
}

/**
 * Cotización de un departamento para las fechas, huéspedes y mascotas de la búsqueda.
 * Usa quoteStay (el mismo cálculo que las tarjetas). La cochera se suma al total a
 * pagar sólo si el huésped la pide; el depósito de garantía va aparte.
 */
export default function QuoteDetail({ property: p, request, data, unit, onUnit, onBack, initial }: {
  property: Property
  request: StayRequest
  data: AvailabilityData
  unit: Unit
  onUnit: (u: Unit) => void
  onBack: () => void
  /** Al volver del formulario de reserva: la cotización que se había armado (cochera, seña, dólar). */
  initial?: { garage: boolean; senaPct: SenaPct; usdArs: number | null; rateBasis?: string | null; quotedAt: string }
}) {
  const [garage, setGarage] = useState(initial?.garage ?? !!request.garage)
  // Cotización del dólar del momento en que se abre la cotización: el equivalente en pesos
  // corresponde a ese momento (si la cotización cambia después, esta no se mueve).
  const [quotedAt] = useState(() => (initial ? new Date(initial.quotedAt) : new Date()))
  const [frozenRate] = useState(() => initial?.usdArs ?? data.usdArs)
  const { info: rateInfo } = useExchangeRate()
  const [frozenBasis] = useState(() => (initial ? initial.rateBasis ?? null : rateInfo?.rate ? rateBasis(rateInfo) : null))
  const rate = frozenRate ?? data.usdArs
  const quoteData = { ...data, usdArs: rate }
  const q = quoteStay(p, { ...request, garage }, quoteData)
  const money = (usd: number) => formatUnit(usd, unit, rate)
  const pets = request.pets ?? 0
  const guests = (request.adults ?? 1) + (request.minors ?? 0)
  const amenities = AMENITIES.filter(a => p.amenities?.[a.id]).map(a => a.name)
  const allPhotos = p.photos || []
  const photos = allPhotos.slice(0, 3)
  const [viewer, setViewer] = useState<number | null>(null) // foto ampliada (índice)

  // Seña y copia de la cotización. La seña elegida se usará también al pasar al formulario.
  const [senaPct, setSenaPct] = useState<SenaPct>(initial?.senaPct ?? SENA_PCT_DEFAULT)
  const [copied, setCopied] = useState<'idle' | 'ok' | 'error'>('idle')
  const canQuote = q.available && q.meetsMinNights && q.missingRates.length === 0 && !q.needsRate
  const copyQuote = async () => {
    const ok = await copyText(buildQuoteMessage(p, q, { ...request, garage }, senaPct, rate))
    setCopied(ok ? 'ok' : 'error')
    setTimeout(() => setCopied('idle'), 2500)
  }

  // Reservar: abre el formulario de reserva con la estadía y los importes de esta cotización.
  // No ocupa las fechas hasta que se guarde la reserva.
  const router = useRouter()
  const [canBook] = useState(() => canCurrent('bookings.edit'))
  // Prioridad: lo que impide reservar (pendiente de DNI, confirmada, bloqueo) antes que el aviso de seña.
  const bookBlocked = q.onlyPendingDni ? PENDING_DNI_BLOCKED
    : !q.available ? 'El departamento no está libre toda la estadía.'
    : !q.meetsMinNights ? q.minNightsIssue
    : q.missingRates.length ? 'Faltan tarifas en el calendario.'
      : q.needsRate ? 'Falta la cotización del dólar.'
        : !q.fitsGuests ? 'Supera la capacidad del departamento.'
          : !q.acceptsPets ? 'El departamento no admite esas mascotas.'
            : ''
  // Pendientes de seña (o sin tipo) en esas fechas: permiten reservar, con advertencia antes.
  const senaPending = pendingOf(p, data.reservations).filter(r =>
    pendingKindOf(r) !== 'DNI' && r.checkInDate < request.checkOut && request.checkIn < r.checkOutDate)
  const [askSena, setAskSena] = useState(false)
  const onReserve = () => (senaPending.length ? setAskSena(true) : book())
  const book = () => {
    const ars = unit === 'ARS' && !!rate
    saveQuoteHandoff({
      propertyId: String(p.id),
      checkIn: request.checkIn,
      checkOut: request.checkOut,
      adults: request.adults ?? 1,
      minors: request.minors ?? 0,
      pets,
      garage: q.garage.requested,
      unit: ars ? 'ARS' : 'USD',
      usdArs: rate,
      rateBasis: frozenBasis,
      quotedAt: quotedAt.toISOString(),
      usd: {
        lodging: q.lodging,
        cleaning: q.cleaning,
        service: q.service,
        pets: q.pets,
        garage: q.garage.requested ? q.garage.amount : 0,
        deposit: q.deposit,
        total: quotedTotal(q),
      },
      senaPct,
      senaAmount: senaAmount(quotedTotal(q), senaPct, ars ? rate : null),
      pendingSenaAccepted: senaPending.map(r => r.id),
    })
    router.push('/bookings/new?cotizacion=1')
  }

  const facts = [
    p.maxGuests && `Hasta ${p.maxGuests} huéspedes`,
    p.ambientes && plural(Number(p.ambientes) || 0, 'ambiente', 'ambientes'),
    p.bathrooms && plural(Number(p.bathrooms) || 0, 'baño', 'baños'),
    p.mtsDelMar && `${p.mtsDelMar} m del mar`,
  ].filter(Boolean)

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <button type="button" onClick={onBack} className="inline-flex items-center text-sm font-medium text-gray-500 hover:text-gray-700">
          <ArrowLeft className="mr-2 h-4 w-4" /> Volver a resultados
        </button>
        <UnitToggle value={unit} onChange={onUnit} disabledArs={!rate} />
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-5">
        {/* Alojamiento */}
        <section className="rounded-lg bg-white p-5 shadow lg:col-span-3">
          <h2 className="text-2xl font-bold text-gray-900">{p.name}</h2>
          {p.zona && <p className="mt-1 flex items-center gap-1 text-sm text-gray-500"><MapPin className="h-4 w-4" /> {p.zona}</p>}
          <div className="mt-4 grid grid-cols-3 grid-rows-2 gap-2 h-64">
            {photos.length === 0 ? (
              <div className="col-span-3 row-span-2 flex items-center justify-center rounded-md bg-gray-100"><Home className="h-12 w-12 text-gray-300" /></div>
            ) : photos.map((src, i) => (
              <button
                key={src}
                type="button"
                onClick={() => setViewer(i)}
                aria-label={`Ampliar foto ${i + 1} de ${allPhotos.length}`}
                className={`relative overflow-hidden rounded-md focus:outline-none focus:ring-2 focus:ring-indigo-500 ${
                  i === 0 ? (photos.length === 1 ? 'col-span-3 row-span-2' : 'col-span-2 row-span-2') : photos.length === 2 ? 'row-span-2' : ''
                }`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={src} alt={`${p.name} — foto ${i + 1}`} className="h-full w-full object-cover transition-transform hover:scale-105" />
                {i === photos.length - 1 && allPhotos.length > photos.length && (
                  <span className="absolute inset-0 flex items-center justify-center bg-black/50 text-lg font-semibold text-white">
                    +{allPhotos.length - photos.length} fotos
                  </span>
                )}
              </button>
            ))}
          </div>
          {allPhotos.length > 0 && (
            <button type="button" onClick={() => setViewer(0)} className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-indigo-600 hover:text-indigo-800">
              <Images className="h-4 w-4" /> Ver {allPhotos.length === 1 ? 'la foto' : `las ${allPhotos.length} fotos`}
            </button>
          )}
          {facts.length > 0 && <p className="mt-4 text-sm font-semibold text-gray-900">{facts.join(' · ')}</p>}
          {amenities.length > 0 && <p className="mt-1 text-sm text-gray-600">{amenities.join(' · ')}</p>}
          {/* Mensaje para WhatsApp con el enlace a la ficha pública de la propiedad. */}
          <CopyPropertyInfoButton property={p} className="mt-4 w-full" />
          {p.description && <p className="mt-3 text-sm text-gray-600 whitespace-pre-line">{p.description}</p>}
        </section>

        {/* Cotización */}
        <section className="rounded-lg bg-white p-5 shadow lg:col-span-2">
          <h2 className="text-lg font-semibold text-gray-900">Cotización de estadía</h2>
          <div className="mt-3 grid grid-cols-2 gap-3 text-sm">
            <div className="rounded-md border border-gray-200 p-2">
              <span className="flex items-center gap-1 text-xs text-gray-500"><Calendar className="h-3.5 w-3.5" /> Entrada</span>
              <b className="capitalize text-gray-900">{longDate(request.checkIn)}</b>
            </div>
            <div className="rounded-md border border-gray-200 p-2">
              <span className="flex items-center gap-1 text-xs text-gray-500"><Calendar className="h-3.5 w-3.5" /> Salida</span>
              <b className="capitalize text-gray-900">{longDate(request.checkOut)}</b>
            </div>
          </div>
          <p className="mt-2 text-xs text-gray-500">
            {plural(q.nightCount, 'noche', 'noches')} · {plural(guests, 'huésped', 'huéspedes')}
            {pets > 0 ? ` · ${plural(pets, 'mascota', 'mascotas')}` : ''}
          </p>

          {q.onlyPendingDni ? (
            // Pendiente de DNI en esas fechas: ocupa las noches, no se cotiza ni se puede reservar.
            <div data-blocked="dni" className="mt-3 rounded-md border border-orange-200 bg-orange-50 p-3 text-sm text-orange-900">
              <p className="font-semibold">No disponible</p>
              <p className="mt-1">{PENDING_DNI_BLOCKED}</p>
              <ul className="mt-1 list-disc pl-5 text-xs">
                {q.occupied.map(o => <li key={o.date}>{longDate(o.date)}: {REASON[o.reason]}</li>)}
              </ul>
            </div>
          ) : !q.available ? (
            // Disponibilidad parcial: no se cotiza ni se puede reservar ese período.
            <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
              <p className="font-semibold">
                Disponibilidad parcial: {q.nightCount - q.occupied.length} de {plural(q.nightCount, 'noche libre', 'noches libres')}
              </p>
              <ul className="mt-1 list-disc pl-5 text-xs">
                {q.occupied.map(o => (
                  <li key={o.date}>{longDate(o.date)}: {REASON[o.reason]}</li>
                ))}
              </ul>
              <p className="mt-2 text-xs">
                Para ofrecer otro período, cambiá la entrada y la salida en la barra de búsqueda y volvé a buscar.
              </p>
            </div>
          ) : !q.meetsMinNights ? (
            // Plan de tarifa con mínimo de noches: no se cotiza ni se puede reservar.
            <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
              <p className="font-semibold">No cumple el mínimo de noches</p>
              <p className="mt-1 text-xs">{q.minNightsIssue} Cambiá la entrada o la salida en la barra de búsqueda y volvé a buscar.</p>
            </div>
          ) : (q.missingRates.length > 0 || q.needsRate) ? (
            <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
              {q.missingRates.length
                ? `Faltan tarifas en el calendario para: ${q.missingRates.map(longDate).join(', ')}. Cargalas para poder cotizar.`
                : 'Falta la cotización del dólar para pasar a USD los cargos en pesos.'}
            </div>
          ) : (
          <div className="mt-3 divide-y divide-gray-100">
            <div>
              <Row
                label={`Alojamiento · ${plural(q.nightCount, 'noche', 'noches')}`}
                value={money(q.lodging)}
                hint={q.planEffects.length ? `Planes de tarifa: ${q.planEffects.join(' · ')}` : undefined}
              />
              <Row label="Limpieza" value={money(q.cleaning)} />
              <Row label="Servicio de check-in / check-out" value={money(q.service)} />
              {q.pets > 0 && <Row label={`${plural(pets, 'mascota', 'mascotas')} por estadía`} value={money(q.pets)} />}
            </div>
            <div className="pt-1">
              <Row label="Total de la estadía" value={money(q.stayTotal)} strong />
              <Row label="Precio promedio final por noche" value={money(q.averagePerNight)} />
            </div>

            {q.garage.offered && (
              <div className="pt-2">
                <label className="flex items-center gap-2 py-1.5 text-sm text-gray-700">
                  <input type="checkbox" checked={garage} onChange={e => setGarage(e.target.checked)}
                    className="h-4 w-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500" />
                  Agregar cochera ({money(q.garage.amount)})
                </label>
                {garage && (
                  <>
                    <Row label="Cochera solicitada" value={money(q.garage.amount)} />
                    <Row label="Total a pagar con cochera" value={money(q.garage.totalWithGarage)} strong />
                  </>
                )}
              </div>
            )}

            {/* Seña que debería hacer el huésped (sobre el total cotizado, con la regla de la reserva) */}
            <div className="flex items-center justify-between gap-4 py-2 text-sm text-gray-700">
              <label htmlFor="sena-pct" className="flex items-center gap-2">
                Seña para reservar
                <select id="sena-pct" value={senaPct} onChange={e => setSenaPct(Number(e.target.value) as SenaPct)}
                  className="rounded-md border-gray-300 py-1 text-sm text-black focus:border-indigo-500 focus:ring-indigo-500">
                  <option value={10}>10 %</option>
                  <option value={20}>20 %</option>
                </select>
              </label>
              <span className="whitespace-nowrap font-medium">
                {unit === 'ARS' && rate
                  ? `$ ${senaAmount(quotedTotal(q), senaPct, rate).toLocaleString('es-AR')}`
                  : `USD ${senaAmount(quotedTotal(q), senaPct, null).toLocaleString('es-AR')}`}
              </span>
            </div>
          </div>
          )}

          {q.deposit > 0 && (
            <div className="mt-3 flex items-start gap-2 rounded-md border border-gray-200 bg-gray-50 p-3 text-sm">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-gray-500" />
              <div>
                <b className="text-gray-900">Depósito reembolsable: {money(q.deposit)}</b>
                <p className="text-xs text-gray-500">Se informa por separado del total de la estadía.</p>
              </div>
            </div>
          )}

          {/* Tipo de cambio: el precio base es en USD; en pesos se informa la cotización aplicada. */}
          <p className="mt-3 text-xs text-gray-500">
            {unit === 'ARS' && rate ? (
              <>
                Tipo de cambio aplicado: <b className="text-gray-700">USD 1 = ARS {rate.toLocaleString('es-AR', { maximumFractionDigits: 2 })}</b>
                {frozenBasis && ` (${frozenBasis})`}
                {' '}· cotización del {quotedAt.toLocaleString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}.
                {' '}Precio base en dólares.
              </>
            ) : (
              'Precios en dólares (USD).'
            )}
          </p>

          {q.available && (
            <p className="mt-3 flex items-center gap-2 rounded-md bg-green-50 px-3 py-2 text-sm font-medium text-green-700">
              <CheckCircle2 className="h-4 w-4" /> Disponible en las fechas seleccionadas
            </p>
          )}

          {/* Copiar la propuesta para WhatsApp (sin datos del titular). Las fechas quedan
              libres hasta que se confirme la reserva. */}
          {canQuote && (
            <button
              type="button"
              onClick={copyQuote}
              className={`mt-3 inline-flex w-full items-center justify-center gap-2 rounded-md border px-4 py-2 text-sm font-medium ${
                copied === 'ok' ? 'border-green-600 bg-green-50 text-green-700'
                  : copied === 'error' ? 'border-red-600 text-red-700'
                    : 'border-indigo-600 text-indigo-600 hover:bg-indigo-50'
              }`}
            >
              {copied === 'ok' ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
              {copied === 'ok' ? 'Cotización copiada' : copied === 'error' ? 'No se pudo copiar' : 'Copiar cotización'}
            </button>
          )}
          {canBook && (
            <>
              <button
                type="button"
                onClick={onReserve}
                disabled={!!bookBlocked}
                title={bookBlocked || undefined}
                className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <CalendarPlus className="h-4 w-4" /> Reservar
              </button>
              {bookBlocked && (q.onlyPendingDni
                ? <p className="mt-1 text-xs font-medium text-orange-800">{PENDING_DNI_BLOCKED}</p>
                : <p className="mt-1 text-xs text-gray-500">No se puede reservar: {bookBlocked.charAt(0).toLowerCase() + bookBlocked.slice(1)}</p>)}
            </>
          )}
          {q.pendingCount > 0 && (
            <p className={`mt-2 text-xs ${q.pendingByKind.DNI > 0 ? 'text-orange-800' : 'text-amber-700'}`}>
              {plural(q.pendingCount, 'reserva pendiente', 'reservas pendientes')} en esas fechas
              {' '}({[
                q.pendingByKind.SENA && `${q.pendingByKind.SENA} de seña`,
                q.pendingByKind.DNI && `${q.pendingByKind.DNI} de DNI`,
                q.pendingByKind.OTRA && `${q.pendingByKind.OTRA} sin tipo`,
              ].filter(Boolean).join(', ')})
              {q.pendingByKind.DNI > 0 ? ': con una pendiente de DNI no se permite una nueva reserva.' : ': permite reservar, con aviso.'}
            </p>
          )}
          {askSena && (
            <ConfirmDialog
              title={PENDING_SENA_WARNING}
              confirmLabel="Reservar igualmente"
              onCancel={() => setAskSena(false)}
              onConfirm={() => { setAskSena(false); book() }}
            >
              <ul className="list-disc pl-5">
                {senaPending.map(r => (
                  <li key={r.id}>{guestOf(r)} · {shortDate(r.checkInDate)} al {shortDate(r.checkOutDate)}</li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-gray-500">La pendiente de seña no ocupa las noches hasta que se confirme.</p>
            </ConfirmDialog>
          )}
        </section>
      </div>

      {viewer !== null && allPhotos.length > 0 && (
        <PhotoViewer photos={allPhotos} index={viewer} name={p.name} onIndex={setViewer} onClose={() => setViewer(null)} />
      )}
    </div>
  )
}

/** Galería ampliada: anterior / siguiente (también con las flechas del teclado), Escape cierra. */
function PhotoViewer({ photos, index, name, onIndex, onClose }: {
  photos: string[]; index: number; name: string; onIndex: (i: number) => void; onClose: () => void
}) {
  const go = (d: number) => onIndex((index + d + photos.length) % photos.length)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      else if (e.key === 'ArrowRight') onIndex((index + 1) % photos.length)
      else if (e.key === 'ArrowLeft') onIndex((index - 1 + photos.length) % photos.length)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [index, photos.length, onIndex, onClose])

  return (
    <div role="dialog" aria-modal="true" aria-label={`Fotos de ${name}`}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/90 p-4"
      onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <button type="button" onClick={onClose} aria-label="Cerrar" className="absolute right-4 top-4 rounded-full p-2 text-white hover:bg-white/10">
        <X className="h-6 w-6" />
      </button>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={photos[index]} alt={`${name} — foto ${index + 1}`} className="max-h-[80vh] max-w-full rounded-md object-contain" />
      <div className="mt-4 flex items-center gap-6 text-white">
        <button type="button" onClick={() => go(-1)} disabled={photos.length < 2} aria-label="Foto anterior"
          className="rounded-full p-2 hover:bg-white/10 disabled:opacity-30"><ChevronLeft className="h-6 w-6" /></button>
        <span className="text-sm">{index + 1} / {photos.length}</span>
        <button type="button" onClick={() => go(1)} disabled={photos.length < 2} aria-label="Foto siguiente"
          className="rounded-full p-2 hover:bg-white/10 disabled:opacity-30"><ChevronRight className="h-6 w-6" /></button>
      </div>
    </div>
  )
}
