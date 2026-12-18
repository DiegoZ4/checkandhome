'use client'

import { useState, useEffect } from 'react'
import { Calendar, ArrowLeft, Edit, Download, Copy, Check } from 'lucide-react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import Navbar from '@/components/Navbar'
import {
  currencyRateOf,
  formatRate,
  importeModoText,
  loadReservations,
  Reservation,
  statusLabel,
  getStatusColor,
  getChannelName,
  getConditionName,
  getCurrencyName,
  pendingExpiryLabel,
  senaReceivedAsEntered,
  bookingDisplay,
  bookingUsd,
  formatAmount,
  senaWaivedOf,
  paymentProofRequired,
} from '@/lib/reservations'
import { useExchangeRate } from '@/lib/exchangeRate'
import { loadProperties, scheduleText } from '@/lib/properties'
import { buildReservationSummary, copyText } from '@/lib/reservationSummary'
import { canCurrent } from '@/lib/permissions'
import { formatDay } from '@/lib/rates'

const Field = ({ label, value }: { label: string; value: React.ReactNode }) => (
  <div>
    <p className="text-xs font-medium text-gray-500">{label}</p>
    <p className="mt-1 text-sm text-gray-900">{value || '-'}</p>
  </div>
)

const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <div className="bg-white shadow rounded-lg">
    <div className="px-4 py-5 sm:p-6">
      <h3 className="text-lg font-medium text-gray-900 mb-6">{title}</h3>
      {children}
    </div>
  </div>
)

export default function ReservationDetailPage() {
  const params = useParams()
  const id = Number(params.id)

  const [reservation, setReservation] = useState<Reservation | null | undefined>(undefined)
  const [copyState, setCopyState] = useState<'idle' | 'ok' | 'error'>('idle')
  // Pesos: los importes (base en dólares) se muestran con la cotización de hoy.
  const { info: rateInfo } = useExchangeRate()
  const liveRate = rateInfo?.rate ?? null

  useEffect(() => {
    setReservation(loadReservations().find(r => r.id === id) || null)
  }, [id])

  const formatDate = (dateString: string) =>
    formatDay(dateString) // sin pasar por UTC (si no, en Argentina muestra el día anterior)

  const money = (value: number) => value.toLocaleString('es-AR')

  if (reservation === undefined) {
    return <div className="min-h-screen bg-gray-50" />
  }

  if (reservation === null) {
    return (
      <div className="min-h-screen bg-gray-50">
        <Navbar title="Reservas - Check and Home" />
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8 text-center">
          <p className="text-gray-600">No se encontró la reserva.</p>
          <Link href="/bookings" className="mt-4 inline-flex items-center text-sm font-medium text-indigo-600 hover:text-indigo-800">
            <ArrowLeft className="h-4 w-4 mr-2" /> Volver a Reservas
          </Link>
        </div>
      </div>
    )
  }

  const r = reservation
  const property = loadProperties().find(p => String(p.id) === String(r.propertyId))

  // Horario previsto = el de la propiedad. Las reservas viejas pueden tener una hora
  // registrada a mano (el formulario ya no la pide): se muestra al lado.
  const planned = (from?: string, to?: string, registered?: string) =>
    `${property ? scheduleText(from, to) : '-'}${registered ? ` (registrado: ${registered} hs)` : ''}`

  // Copia el texto de la reserva (con los horarios y el depósito del alojamiento).
  const handleCopy = async () => {
    const ok = await copyText(buildReservationSummary(r, property, liveRate))
    setCopyState(ok ? 'ok' : 'error')
    setTimeout(() => setCopyState('idle'), 2500)
  }

  // Importes en la moneda de la reserva (pesos: base en dólares × cotización de hoy).
  const d = bookingDisplay(r, liveRate)
  const amount = (value: number) => formatAmount(d, value)
  const usd = bookingUsd(r, liveRate)
  const entered = senaReceivedAsEntered(r)

  return (
    <div className="min-h-screen bg-gray-50">
      <Navbar title="Reservas - Check and Home" />
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="mb-8">
          <Link href="/bookings" className="inline-flex items-center text-sm font-medium text-gray-500 hover:text-gray-700 mb-4">
            <ArrowLeft className="h-4 w-4 mr-2" />
            Volver a Reservas
          </Link>
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div className="flex items-center">
              <Calendar className="h-8 w-8 text-indigo-600 mr-3" />
              <div>
                <h1 className="text-3xl font-bold text-gray-900">{r.propertyName || `Reserva #${r.id}`}</h1>
                <p className="mt-1 text-sm text-gray-500">
                  {r.firstName} {r.lastName} ·{' '}
                  <span className={`px-2 py-1 text-xs font-medium rounded-full ${getStatusColor(r.status)}`}>
                    {statusLabel(r)}{pendingExpiryLabel(r) && ` · ${pendingExpiryLabel(r)}`}
                  </span>
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={handleCopy}
                className={`inline-flex items-center px-4 py-2 border shadow-sm text-sm font-medium rounded-md bg-white transition-colors ${
                  copyState === 'ok'
                    ? 'border-green-600 text-green-700'
                    : copyState === 'error'
                      ? 'border-red-600 text-red-700'
                      : 'border-indigo-600 text-indigo-600 hover:bg-indigo-50'
                }`}
              >
                {copyState === 'ok' ? <Check className="h-4 w-4 mr-2" /> : <Copy className="h-4 w-4 mr-2" />}
                {copyState === 'ok' ? '¡Copiado!' : copyState === 'error' ? 'No se pudo copiar' : 'Copiar datos de la reserva'}
              </button>
              {canCurrent('bookings.edit') && (
                <Link
                  href={`/bookings/new?id=${r.id}`}
                  className="inline-flex items-center px-4 py-2 border border-transparent shadow-sm text-sm font-medium rounded-md text-white bg-indigo-600 hover:bg-indigo-700"
                >
                  <Edit className="h-4 w-4 mr-2" />
                  Editar
                </Link>
              )}
            </div>
          </div>
        </div>

        <div className="space-y-8">
          <Section title="Datos de la reserva">
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-6">
              <Field label="Propiedad" value={r.propertyName} />
              <Field label="Fecha check-in" value={formatDate(r.checkInDate)} />
              <Field label="Fecha check-out" value={formatDate(r.checkOutDate)} />
              <Field label="Horario check-in previsto" value={planned(property?.checkInFrom, property?.checkInTo, r.checkInTime)} />
              <Field label="Horario check-out previsto" value={planned(property?.checkOutFrom, property?.checkOutTo, r.checkOutTime)} />
              <Field
                label="Cantidad de huéspedes"
                value={r.adults !== undefined
                  ? `${r.guests} (${r.adults} adulto${r.adults === 1 ? '' : 's'}${r.minors ? `, ${r.minors} menor${r.minors === 1 ? '' : 'es'}` : ''})`
                  : r.guests}
              />
              {r.status === 'PENDIENTE' && (
                <Field label="Vencimiento" value={r.pendingNoExpiry || !r.pendingExpiresAt ? 'Sin vencimiento' : pendingExpiryLabel(r)} />
              )}
            </div>
          </Section>

          <Section title="Información del huésped">
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-6">
              <Field label="Nombre" value={r.firstName} />
              <Field label="Apellido" value={r.lastName} />
              <Field label="Teléfono" value={r.phone} />
              <Field label="Tipo de documento" value={r.docType} />
              <Field label="DNI" value={r.dni || (r.dniException ? 'No requerido (excepción autorizada por admin)' : '')} />
              <Field
                label="Archivo adjunto"
                value={
                  r.hasAttachment
                    ? (r.attachmentName || 'Sí')
                    : (r.dniException ? 'No (excepción autorizada por admin)' : 'No')
                }
              />
            </div>
          </Section>

          <Section title="Valor de la reserva">
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-6">
              <Field label="Moneda" value={getCurrencyName(r.currency)} />
              <Field
                label="Cotización (al hacer la reserva)"
                value={currencyRateOf(r)
                  ? `USD 1 = ARS ${formatRate(currencyRateOf(r)!.rate)}${currencyRateOf(r)!.basis ? ` · ${currencyRateOf(r)!.basis}` : ''}`
                  : '—'}
              />
              <Field
                label="Canal"
                value={r.condition ? `${getChannelName(r.channel)} (${getConditionName(r.condition)})` : getChannelName(r.channel)}
              />
              {(r.relocatedFrom || r.relocatedTo || r.channel === 'CAMBIO_DEPTO') && (
                <Field
                  label="Cambio de Depto"
                  value={r.relocatedFrom
                    ? <>Viene de la reserva <Link href={`/bookings/${r.relocatedFrom}`} className="text-indigo-600 underline">#{r.relocatedFrom}</Link></>
                    : r.relocatedTo
                      ? <>Reubicada a la reserva <Link href={`/bookings/${r.relocatedTo}`} className="text-indigo-600 underline">#{r.relocatedTo}</Link></>
                      : 'Sin reserva anterior (no estaba cargada en el sistema)'}
                />
              )}
              <Field label="Noches" value={r.nights} />
              {d.rate && usd && (
                <Field
                  label="Base en dólares"
                  value={`Total a pagar US$${money(Math.round(usd.pagar * 100) / 100)} · en pesos con la cotización de hoy (USD 1 = ARS ${formatRate(d.rate)})`}
                />
              )}
              <Field
                label="Importe"
                value={`${importeModoText(r)}${d.importeTotal != null ? ` · ${amount(d.importeTotal)} (bruto, sin garantía)` : ''}`}
              />
              <Field label="Valor noches" value={amount(d.valorNoches)} />
              <Field label="Mascotas" value={r.mascotasEnabled ? `${r.mascotasQty} - ${amount(d.mascotasValue)}` : 'No'} />
              {d.limpiezaValue != null && d.servicioValue != null ? (
                <>
                  <Field label="Limpieza" value={amount(d.limpiezaValue)} />
                  <Field label="Servicio check-in/out" value={amount(d.servicioValue)} />
                </>
              ) : (
                <Field label="Cargos (limpieza + servicio)" value={amount(d.cargos)} />
              )}
              {d.extras > 0 && (
                <Field
                  label="Extras"
                  value={`${amount(d.extras)}${r.extrasDescripcion ? ` · ${r.extrasDescripcion}` : ''}${
                    r.extrasMonto != null && r.extrasMoneda && (r.extrasMoneda === 'ARS' || r.extrasMoneda !== (d.symbol === '$' ? 'ARS' : 'USD'))
                      ? ` (cargado ${r.extrasMoneda === 'ARS' ? '$' : 'US$'}${r.extrasMonto.toLocaleString('es-AR')}${
                        r.extrasCotizacion ? ` · cotización USD 1 = ARS ${formatRate(r.extrasCotizacion)}${r.extrasCotizacionBasis ? `, ${r.extrasCotizacionBasis}` : ''}` : ''})`
                      : ''}`}
                />
              )}
              <Field label="Total BRUTO (antes del descuento)" value={amount(d.bruto)} />
              <Field
                label="Descuento sobre noches"
                value={r.descuento ? `${r.descuento}% (− ${amount(d.descuento)})` : '-'}
              />
              <Field label="Total NETO (con descuento)" value={amount(d.neto)} />
              {d.mascotasExtra > 0 && (
                <Field label="Extra mascotas (Booking)" value={amount(d.mascotasExtra)} />
              )}
              <Field label="Total a pagar" value={amount(d.pagar)} />
              <Field
                label="Cochera"
                value={r.cocheraEnabled ? `${amount(d.cocheraValue)}${r.totalPagar != null ? ' (aparte, no suma al total)' : ''}` : 'No'}
              />
              <Field
                label="Seña"
                value={senaWaivedOf(r)
                  ? r.channel === 'AIRBNB' ? 'Sin seña (Airbnb)' : 'Sin seña (excepción autorizada por admin)'
                  : `${r.senaPct}% (${amount(d.senaValue)})`}
              />
              <Field
                label="Seña recibida"
                value={r.montosEnUsd && r.senaRecibidaMoneda
                  // Lo recibido (en la moneda en que se pagó) y lo que cancela en dólares.
                  ? `${entered.moneda === 'ARS' ? '$' : 'US$'}${money(entered.amount)}${entered.moneda === 'ARS'
                    ? ` (= US$${money(Math.round((usd?.recibida ?? 0) * 100) / 100)}${r.senaRecibidaCotizacion ? ` a $${formatRate(r.senaRecibidaCotizacion)}` : ''})`
                    : ''}${d.rate && entered.moneda === 'USD' ? ` (= ${amount(d.recibida)} hoy)` : ''}`
                  : amount(d.recibida)}
              />
              <Field label="Restante" value={amount(d.restante)} />
              {!!r.garantia && <Field label="Garantía reembolsable (aparte)" value={amount(d.garantia)} />}
              {!!r.exchangeRate && r.exchangeRate !== currencyRateOf(r)?.rate && (
                <Field
                  label="Tipo de cambio de la conversión"
                  value={`USD 1 = ARS ${r.exchangeRate.toLocaleString('es-AR', { maximumFractionDigits: 2 })}${r.exchangeRateBasis ? ` · ${r.exchangeRateBasis}` : ''}`}
                />
              )}
            </div>
          </Section>

          {(r.hasPaymentProof || r.hasVideo || r.observaciones) && (
            <Section title="Comprobante de pago / Observaciones">
              <div className="grid grid-cols-1 gap-6">
                <Field label="Comprobante de pago" value={r.hasPaymentProof ? (r.paymentProofName || 'Sí') : paymentProofRequired(r.channel) ? 'No' : 'No se pide (Airbnb)'} />
                <div>
                  <Field label="Video" value={r.hasVideo ? (r.videoName || 'Sí') : 'No'} />
                  {r.videoUrl && (
                    <>
                      <video src={r.videoUrl} controls preload="metadata" className="mt-2 w-full max-h-96 rounded-md bg-black" />
                      <a href={`${r.videoUrl}?download=1`} className="mt-2 inline-flex items-center text-sm font-medium text-indigo-600 hover:text-indigo-800">
                        <Download className="h-4 w-4 mr-1" /> Descargar video
                      </a>
                    </>
                  )}
                </div>
                {r.observaciones && (
                  <div>
                    <p className="text-xs font-medium text-gray-500">Observaciones / Notas</p>
                    <p className="mt-1 text-sm text-gray-900 whitespace-pre-wrap">{r.observaciones}</p>
                  </div>
                )}
              </div>
            </Section>
          )}
        </div>
      </div>
    </div>
  )
}
