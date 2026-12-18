'use client'

import { Suspense, useState, useEffect, useMemo, useRef } from 'react'
import { Calendar, ArrowLeft, Save, Paperclip, User, Search, Video as VideoIcon, Trash2, FileText } from 'lucide-react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import Navbar from '@/components/Navbar'
import { loadProperties, Property, scheduleText } from '@/lib/properties'
import {
  AIRBNB_CURRENCY,
  bookingTotals,
  importeModoOf,
  MANUAL_AMOUNT_CHANNELS,
  petsIncludedIn,
  PLATFORM_CHANNELS,
  type ImporteModo,
  getChannelName,
  getCurrencyName,
  currencyRateOf,
  formatRate,
  loadReservations,
  saveReservations,
  calcNights,
  roundUp,
  senaRoundingBase,
  senaReceivedAsEntered,
  bookingUsd,
  bookingDisplay,
  displayAmounts,
  formatAmount,
  monedaOf,
  SENA_MONEDA_DEFAULT,
  type SenaMoneda,
  isPendingExpired,
  formatExpiry,
  toBookingAmounts,
  type BookingAmounts,
  type UsdLines,
  CHANNELS,
  BOOKING_CONDITIONS,
  DOC_TYPES,
  SENA_OPTIONS,
  SENA_PCT_DEFAULT,
  isSinSenaChannel,
  BOOKING_STATUS_OPTIONS,
  missingDocuments,
  missingDocumentsText,
  type PendienteDe,
  Reservation,
  findOverlaps,
  statusLabel,
  PENDING_DNI_BLOCKED,
  PENDING_SENA_WARNING,
} from '@/lib/reservations'
import ConfirmDialog from '@/components/ConfirmDialog'
import SearchSelect from '@/components/SearchSelect'
import { pullFromServer } from '@/lib/cloudSync'
import { canWaiveSena, currentUserType, isAdminType } from '@/lib/permissions'
import { dateKey, addDays } from '@/lib/rates'
import { quoteStay, type StayQuote } from '@/lib/availability'
import { currencyQuote, loadAvailabilityData, rateBasis, refreshExchangeRate, useExchangeRate } from '@/lib/exchangeRate'
import { quotedTotal } from '@/lib/quoteMessage'
import { bookingCurrencyFor, clearQuoteHandoff, loadQuoteHandoff, type QuoteHandoff } from '@/lib/quoteHandoff'

/** "2026-11-10" -> "2026-11-11" */
const nextDay = (d: string) => {
  const [y, m, day] = d.split('-').map(Number)
  return dateKey(addDays(new Date(y, m - 1, day), 1))
}

// "2026-11-17" -> "17/11"
const shortDate = (d: string) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}` : '?')

/** Importes base (USD) de una cotización de quoteStay. */
const linesOf = (q: StayQuote): UsdLines => ({
  lodging: q.lodging,
  cleaning: q.cleaning,
  service: q.service,
  pets: q.pets,
  garage: q.garage.requested ? q.garage.amount : 0,
  deposit: q.deposit,
  total: quotedTotal(q),
})
// Tipo de moneda (Valor Reserva V11): mismos ids que CURRENCIES, con el criterio de cada dólar.
const CURRENCY_OPTIONS = [
  { id: 'USD_OFICIAL', name: 'Dólar oficial (promedio)' },
  { id: 'PESOS', name: 'Pesos argentinos' },
  { id: 'USD_BLUE', name: 'Dólar Blue (venta)' },
] as const
const r2 = (v: number) => Math.round(v * 100) / 100
/** Cambio de Depto cuya reserva anterior no está en el sistema (se guarda sin relocatedFrom). */
const NO_PREVIOUS_BOOKING = 'NONE'
const r4 = (v: number) => Math.round(v * 10000) / 10000
/** Fecha y hora local para <input type="datetime-local">: "2026-12-01T18:00" */
const localDateTime = (d: Date) => `${dateKey(d)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
const quoteDate = (iso: string) =>
  new Date(iso).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
import { MAX_VIDEO_MB, uploadVideo } from '@/lib/videoUpload'

function BookingForm() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const editIdParam = searchParams.get('id')
  const [loading, setLoading] = useState(false)
  const [errors, setErrors] = useState<{ [key: string]: string }>({})
  const [successMessage, setSuccessMessage] = useState('')

  // Se leen al iniciar (CloudSyncGate ya bajó los datos y no renderiza en el servidor), así
  // la cotización precargada se calcula desde el primer render.
  const [properties] = useState<Property[]>(() =>
    loadProperties().filter(p => !p.eliminado && (p.category || 'alojamiento') === 'alojamiento'))
  const [cocheras] = useState<Property[]>(() => loadProperties().filter(p => !p.eliminado && p.category === 'cochera'))
  // Todas las reservas, para avisar si las fechas elegidas ya están ocupadas.
  const [allReservations, setAllReservations] = useState<Reservation[]>(() => loadReservations())
  // Datos para calcular los importes con el mismo cálculo que Ver detalle (quoteStay, precios
  // base en USD). CloudSyncGate no renderiza en el servidor: se puede leer localStorage al iniciar.
  const [baseData] = useState(() => loadAvailabilityData(null))
  const today = dateKey(new Date())

  // Cotización traída de Buscador → Ver detalle → Reservar (sólo al crear una reserva).
  const fromSearch = searchParams.get('cotizacion') === '1' && !editIdParam
  const [handoff] = useState<QuoteHandoff | null>(() => (fromSearch ? loadQuoteHandoff() : null))
  // Volver / Cancelar: al buscador de disponibilidad (retoma la búsqueda y el detalle donde
  // se estaba, ver searchState.ts) o al listado de reservas.
  const backHref = fromSearch ? '/rates/search' : '/bookings'
  // Cotización vigente del dólar (para pasar a pesos lo que no viene de la cotización).
  const { info: rateInfo, loaded: rateLoaded } = useExchangeRate()
  const currentRate = rateInfo?.rate ?? null
  // Si el precio cambió desde la cotización, Reservas elige cuál aplicar.
  const [priceChoice, setPriceChoice] = useState<'quoted' | 'current'>('quoted')

  // Al editar: datos originales. Si no cambian propiedad, fechas, mascotas, cochera ni moneda
  // se respetan los importes con los que se reservó (los precios pudieron cambiar después).
  const [original, setOriginal] = useState<{
    relocatedFrom: number | null
    propertyId: string; checkInDate: string; checkOutDate: string
    mascotasEnabled: boolean; mascotasQty: number; cocheraEnabled: boolean; currency: string
    amounts: BookingAmounts; exchangeRate: number | null; exchangeRateBasis: string | null
    currencyRate: { rate: number; basis: string | null } | null; pendingExpiresAt: string
    importeModo: ImporteModo; importeTotal: number | null
    channel: string; senaException: boolean; totalPagar: number
    received: { moneda: SenaMoneda; amount: number; usd: number; rate: number | null }
    extras: { moneda: SenaMoneda; amount: number; usd: number; rate: number | null; basis: string | null }
    status: string; hasAttachment: boolean; hasPaymentProof: boolean; dniException: boolean
    pendienteDe: PendienteDe | null; cocheraId: string
  } | null>(null)

  // Advertencia antes de guardar: pendientes de seña superpuestas (y las que se cancelan al confirmar).
  const [saveDialog, setSaveDialog] = useState<{ warn: Reservation[]; toCancel: Reservation[] } | null>(null)

  // Tipo de usuario Admin: importe manual (Directa / Cambio de Depto), sin seña fuera de Airbnb
  // y «No pedir DNI». El servidor valida lo mismo.
  const [adminUser, setAdminUser] = useState(false)

  useEffect(() => {
    setAdminUser(isAdminType(currentUserType()))
  }, [])

  const [data, setData] = useState(() => {
    const empty = {
    propertyId: '',
    checkInDate: '',
    checkOutDate: '',
    checkInTime: '',
    checkOutTime: '',
    adults: '1',
    minors: '0',
    firstName: '',
    lastName: '',
    phone: '',
    docType: 'DNI',
    dni: '',
    currency: 'PESOS',
    channel: 'DIRECTA',
    // Cambio de Depto: id de la reserva original ('' = ninguna).
    relocatedFrom: '',
    condition: '',
    // Importe: manual de Admin (Directa / Cambio de Depto) o informado por Booking / Airbnb.
    // null = sigue al cálculo automático (precargado); un texto = importe ingresado.
    importeManual: false,
    // Importe en USD (la base). null = sigue al cálculo automático (precargado); NaN = vacío.
    // Se escribe en la moneda de la reserva y se guarda en dólares (ver importeText).
    importe: null as number | null,
    valorNoches: '',
    mascotasEnabled: false,
    mascotasQty: '1',
    cocheraEnabled: false,
    cocheraId: '',
    descuento: '',
    senaPct: String(SENA_PCT_DEFAULT),
    // La seña no se edita: es el % del Total BRUTO, redondeado hacia arriba. senaManual sólo
    // conserva el importe de una reserva vieja cargada a mano ('' = calculada).
    senaManual: '',
    // Dinero efectivamente recibido (el Restante descuenta sólo esto). Arranca en 0.
    senaRecibida: '0',
    // Moneda en que se recibió la seña: pesos por defecto (pocas veces dólares).
    senaRecibidaMoneda: SENA_MONEDA_DEFAULT as SenaMoneda,
    // Extras manuales del desglose: importe como se ingresa ('' = sin extra), su moneda
    // (null = la de la reserva, hasta que se carga un importe) y la descripción.
    extrasMonto: '',
    extrasMoneda: null as SenaMoneda | null,
    extrasDescripcion: '',
    status: 'PENDIENTE',
    // Pendiente de seña (por defecto) o de DNI.
    pendienteDe: 'SENA' as PendienteDe,
    pendingExpiresAt: '',
    pendingNoExpiry: false,
    observaciones: '',
    dniException: false,
    senaException: false,
    }
    if (!handoff) return empty
    // Desde la cotización: estadía, huéspedes, mascotas, cochera, moneda y seña informada.
    // Titular, canal y comprobante los completa Reservas.
    return {
      ...empty,
      propertyId: handoff.propertyId,
      checkInDate: handoff.checkIn,
      checkOutDate: handoff.checkOut,
      adults: String(handoff.adults),
      minors: String(handoff.minors),
      mascotasEnabled: handoff.pets > 0,
      mascotasQty: String(handoff.pets || 1),
      cocheraEnabled: handoff.garage,
      currency: bookingCurrencyFor(handoff),
      senaPct: String(handoff.senaPct),
    }
  })
  // Texto del importe manual / de plataforma mientras se escribe (en la moneda de la reserva);
  // null = se muestra el importe guardado en USD, convertido.
  const [importeText, setImporteText] = useState<string | null>(null)
  const [hasAttachment, setHasAttachment] = useState(false)
  const [attachmentName, setAttachmentName] = useState('')
  const [hasPaymentProof, setHasPaymentProof] = useState(false)
  const [paymentProofName, setPaymentProofName] = useState('')
  const [hasVideo, setHasVideo] = useState(false)
  const [videoName, setVideoName] = useState('')
  const [videoUrl, setVideoUrl] = useState('')
  // Porcentaje de subida del video; null cuando no se está subiendo nada.
  const [videoProgress, setVideoProgress] = useState<number | null>(null)

  // Modo edición: si hay ?id=, precargamos los datos de la reserva existente.
  const [editingId, setEditingId] = useState<number | null>(null)
  const [editingCreatedAt, setEditingCreatedAt] = useState('')

  // La reserva se carga una sola vez (puede esperar a la cotización: ver abajo).
  const editLoaded = useRef(false)
  useEffect(() => {
    if (!editIdParam || editLoaded.current) return
    const found = loadReservations().find(r => r.id === Number(editIdParam))
    if (!found) return
    // Importes en USD (la base). Una reserva vieja en pesos sin cotización registrada se pasa a
    // dólares con la de hoy: se espera a tenerla.
    const usd = bookingUsd(found, currentRate)
    if (!usd) return
    editLoaded.current = true
    const received = senaReceivedAsEntered(found)

    setEditingId(found.id)
    setEditingCreatedAt(found.createdAt)
    setData({
      propertyId: found.propertyId,
      checkInDate: found.checkInDate,
      checkOutDate: found.checkOutDate,
      checkInTime: found.checkInTime,
      checkOutTime: found.checkOutTime,
      adults: String(found.adults ?? found.guests),
      minors: String(found.minors ?? 0),
      firstName: found.firstName,
      lastName: found.lastName,
      phone: found.phone,
      docType: found.docType,
      dni: found.dni,
      currency: found.currency,
      channel: found.channel,
      // Cambio de Depto guardado sin reserva original: «Sin reserva anterior».
      relocatedFrom: found.relocatedFrom ? String(found.relocatedFrom) : found.channel === 'CAMBIO_DEPTO' ? NO_PREVIOUS_BOOKING : '',
      condition: found.condition,
      importeManual: importeModoOf(found) === 'MANUAL',
      importe: importeModoOf(found) !== 'AUTO' && usd.importeTotal != null ? usd.importeTotal : null,
      valorNoches: String(found.valorNoches),
      mascotasEnabled: found.mascotasEnabled,
      mascotasQty: String(found.mascotasQty),
      cocheraEnabled: found.cocheraEnabled,
      cocheraId: found.cocheraId,
      descuento: String(found.descuento),
      // Sin porcentaje (p. ej. importadas de la planilla): el predeterminado, 20 %.
      senaPct: String(found.senaPct > 0 ? found.senaPct : SENA_PCT_DEFAULT),
      // Reservas viejas con la seña escrita a mano: se respeta ese importe (en USD, hasta cambiar el %).
      senaManual: !found.montosEnUsd && !found.senaException &&
        found.senaPct > 0 && found.senaValue !== roundUp((bookingTotals(found).pagar * found.senaPct) / 100, senaRoundingBase(found.currency))
        ? String(usd.senaValue) : '',
      senaRecibida: String(received.amount),
      senaRecibidaMoneda: received.moneda,
      extrasMonto: (found.extrasValue ?? 0) > 0 ? String(found.extrasMonto ?? found.extrasValue) : '',
      extrasMoneda: (found.extrasValue ?? 0) > 0 ? found.extrasMoneda ?? 'USD' : null,
      extrasDescripcion: found.extrasDescripcion ?? '',
      status: found.status,
      pendienteDe: found.pendienteDe ?? 'SENA',
      pendingExpiresAt: found.pendingExpiresAt || '',
      // Las pendientes de antes no tenían vencimiento.
      pendingNoExpiry: found.pendingNoExpiry ?? !found.pendingExpiresAt,
      observaciones: found.observaciones,
      dniException: found.dniException,
      senaException: found.senaException,
    })
    setHasAttachment(found.hasAttachment)
    setAttachmentName(found.attachmentName)
    setHasPaymentProof(found.hasPaymentProof)
    setPaymentProofName(found.paymentProofName)
    setHasVideo(found.hasVideo)
    setVideoName(found.videoName)
    setVideoUrl(found.videoUrl || '')
    setOriginal({
      relocatedFrom: found.relocatedFrom ?? null,
      propertyId: found.propertyId,
      checkInDate: found.checkInDate,
      checkOutDate: found.checkOutDate,
      mascotasEnabled: found.mascotasEnabled,
      mascotasQty: found.mascotasQty,
      cocheraEnabled: found.cocheraEnabled,
      currency: found.currency,
      amounts: {
        valorNoches: usd.valorNoches,
        cargos: usd.cargos,
        ...(usd.limpiezaValue != null && usd.servicioValue != null
          ? { limpiezaValue: usd.limpiezaValue, servicioValue: usd.servicioValue } : {}),
        mascotasValue: usd.mascotasValue,
        cocheraValue: usd.cocheraValue,
        garantia: usd.garantia,
      },
      // Reserva vieja en pesos sin cotización: queda registrada la de hoy, con la que se pasó a USD.
      exchangeRate: found.exchangeRate ?? (found.currency === 'PESOS' && !found.montosEnUsd ? currentRate : null),
      exchangeRateBasis: found.exchangeRateBasis ?? (found.currency === 'PESOS' && !found.montosEnUsd && rateInfo ? rateBasis(rateInfo) : null),
      currencyRate: currencyRateOf(found),
      pendingExpiresAt: found.pendingExpiresAt || '',
      importeModo: importeModoOf(found),
      importeTotal: usd.importeTotal,
      channel: found.channel,
      senaException: found.senaException,
      totalPagar: usd.pagar,
      // Seña recibida: si no se cambia, se conserva su conversión a USD (la del día en que se cargó).
      received: { moneda: received.moneda, amount: received.amount, usd: usd.recibida, rate: found.senaRecibidaCotizacion ?? null },
      // Extras: igual que la seña recibida, se conserva la conversión mientras no cambien.
      extras: {
        moneda: found.extrasMoneda ?? 'USD',
        amount: found.extrasMonto ?? found.extrasValue ?? 0,
        usd: usd.extras,
        rate: found.extrasCotizacion ?? null,
        basis: found.extrasCotizacionBasis ?? null,
      },
      status: found.status,
      hasAttachment: found.hasAttachment,
      hasPaymentProof: found.hasPaymentProof,
      dniException: found.dniException,
      pendienteDe: found.status === 'PENDIENTE' ? found.pendienteDe ?? null : null,
      cocheraId: found.cocheraEnabled ? String(found.cocheraId ?? '') : '',
    })
  }, [editIdParam, currentRate, rateInfo])

  const selectedProperty = properties.find(p => String(p.id) === data.propertyId)

  // Canales en los que rigen las excepciones (Airbnb queda fuera).
  // Directa, Booking y Cambio de Depto (que se trata como Directa): piden DNI y seña.
  const isDirectOrBooking = data.channel === 'DIRECTA' || data.channel === 'BOOKING' || data.channel === 'CAMBIO_DEPTO'

  // Modo del importe: automático (calendario), manual de Admin o informado por la plataforma.
  const channelName = getChannelName(data.channel)
  const manualChannel = MANUAL_AMOUNT_CHANNELS.includes(data.channel)
  const importeModo: ImporteModo = PLATFORM_CHANNELS.includes(data.channel)
    ? 'PLATAFORMA' : manualChannel && data.importeManual ? 'MANUAL' : 'AUTO'
  const customAmount = importeModo !== 'AUTO'
  // Reservas edita el importe de Booking / Airbnb; el manual, sólo Admin.
  const canEditImporte = importeModo === 'PLATAFORMA' || (importeModo === 'MANUAL' && adminUser)

  // Solo un admin puede autorizar una reserva sin DNI, y solo en canales Directa/Booking.
  const canWaiveDni = adminUser && isDirectOrBooking
  // Una autorización ya dada por un Admin se respeta al editar.
  const dniWaived = data.dniException && (canWaiveDni || !!original?.dniException)

  // Airbnb (regla del cliente, 18/12/2026): sin seña y sin comprobante de pago para confirmar.
  const isAirbnb = isSinSenaChannel(data.channel)

  // Documentación para confirmar: DNI del titular y comprobante de pago de esta reserva
  // (en Airbnb, sólo el DNI).
  const docsMissing = missingDocuments({ hasAttachment, dniException: dniWaived, hasPaymentProof, channel: data.channel })
  const docsMissingBefore = original ? missingDocuments(original) : []
  // Confirmada sólo con lo requerido (una ya confirmada sigue, si no se le quitó un archivo).
  const confirmAllowed = docsMissing.length === 0 ||
    (original?.status === 'CONFIRMADA' && docsMissing.every(d => docsMissingBefore.includes(d)))
  // Pendiente sugerida: si falta el comprobante (o faltan los dos), de seña; si sólo el DNI, de DNI.
  // En Airbnb no hay seña: de DNI.
  const suggestedPending: PendienteDe = isAirbnb ? 'DNI'
    : docsMissing.includes('COMPROBANTE') || !docsMissing.length ? 'SENA' : 'DNI'

  // Seña (20 % por defecto) en todos los canales menos Airbnb, que va siempre sin seña. «Sin seña»
  // en los demás: sólo un Admin (si ya estaba autorizada en el mismo canal, se respeta).
  const senaWaiverAllowed = canWaiveSena(adminUser ? 'admin' : null, data.channel)
  const senaWaiverKept = !!original?.senaException && original.channel === data.channel
  const senaWaived = isAirbnb || (data.senaException && (senaWaiverAllowed || senaWaiverKept))

  // Buscador de propiedad (combobox): mientras está abierto se muestra el texto buscado,
  // cerrado muestra el nombre de la propiedad seleccionada.
  const [showPropertyDropdown, setShowPropertyDropdown] = useState(false)
  const [propertySearch, setPropertySearch] = useState('')
  const filteredProperties = properties.filter(p => p.name.toLowerCase().includes(propertySearch.toLowerCase()))

  const selectProperty = (p: Property) => {
    setData(prev => ({ ...prev, propertyId: String(p.id) }))
    if (errors.propertyId) setErrors(prev => ({ ...prev, propertyId: '' }))
    setShowPropertyDropdown(false)
  }

  // Moneda elegida antes de pasar a Airbnb (al salir de Airbnb se vuelve a esa).
  const currencyBeforeAirbnb = useRef('USD_OFICIAL')

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target
    if (name === 'channel' && value === 'AIRBNB' && data.channel !== 'AIRBNB') currencyBeforeAirbnb.current = data.currency
    setData(prev => ({
      ...prev,
      [name]: value,
      ...(name === 'channel' && value !== 'BOOKING' ? { condition: '' } : {}),
      // Airbnb: Dólar Blue (venta) automático y bloqueado. Al salir, la moneda anterior.
      ...(name === 'channel' && value === 'AIRBNB' && prev.channel !== 'AIRBNB' ? { currency: AIRBNB_CURRENCY, senaManual: '' } : {}),
      ...(name === 'channel' && prev.channel === 'AIRBNB' && value !== 'AIRBNB' ? { currency: currencyBeforeAirbnb.current, senaManual: '' } : {}),
      ...(name === 'channel' && value !== 'CAMBIO_DEPTO' ? { relocatedFrom: '' } : {}),
      // Otro canal: el importe vuelve a calcularse (otra modalidad u otra plataforma).
      ...(name === 'channel' && value !== prev.channel ? { importeManual: false, importe: null } : {}),
      // Entrar o salir de Airbnb: «Sin seña» se vuelve a decidir (Airbnb va siempre sin seña).
      ...(name === 'channel' && value !== prev.channel && (value === 'AIRBNB' || prev.channel === 'AIRBNB') ? { senaException: false } : {}),
      // Airbnb no tiene seña: una pendiente de seña pasa a pendiente de DNI.
      ...(name === 'channel' && isSinSenaChannel(value) && prev.status === 'PENDIENTE' && prev.pendienteDe === 'SENA' ? { pendienteDe: 'DNI' as PendienteDe } : {}),
      // Otro porcentaje u otra moneda: la seña vuelve a calcularse.
      ...(name === 'senaPct' || name === 'currency' ? { senaManual: '' } : {}),
      // El check-out tiene que ser al menos un día después del check-in.
      ...(name === 'checkInDate' && value && (!prev.checkOutDate || prev.checkOutDate <= value)
        ? { checkOutDate: nextDay(value) }
        : {}),
    }))
    if (errors[name]) setErrors(prev => ({ ...prev, [name]: '' }))
  }

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) {
      setHasAttachment(true)
      setAttachmentName(file.name)
    }
  }

  const handlePaymentProofFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) {
      setHasPaymentProof(true)
      setPaymentProofName(file.name)
    }
  }

  // El video se sube al servidor apenas se elige; la reserva guarda su URL.
  const handleVideoFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target
    const file = input.files?.[0]
    if (!file) return
    setVideoProgress(0)
    try {
      const url = await uploadVideo(file, setVideoProgress)
      setHasVideo(true)
      setVideoName(file.name)
      setVideoUrl(url)
    } catch (err) {
      alert(`No se pudo subir el video: ${(err as Error).message}`)
    } finally {
      setVideoProgress(null)
      input.value = '' // permite volver a elegir el mismo archivo
    }
  }

  const removeVideo = () => {
    setHasVideo(false)
    setVideoName('')
    setVideoUrl('')
  }

  // ---- Cálculos en vivo ----
  const num = (v: string) => (v === '' ? 0 : parseFloat(v) || 0)

  // Mascotas: sólo si la propiedad las acepta, hasta su cantidad máxima.
  const acceptsPets = !!selectedProperty?.amenities?.mascotas
  const maxPets = acceptsPets ? parseInt(selectedProperty?.mascotasCantidad || '') || 0 : 0
  const petsQty = data.mascotasEnabled ? parseInt(data.mascotasQty) || 0 : 0
  const adults = parseInt(data.adults) || 0
  const minors = parseInt(data.minors) || 0
  const guests = adults + minors

  // ¿Siguen siendo la estadía y las condiciones de la cotización? Si Reservas las cambia,
  // los importes se recalculan con los precios y la cotización del dólar actuales.
  const quoteApplies = !!handoff &&
    data.propertyId === handoff.propertyId &&
    data.checkInDate === handoff.checkIn &&
    data.checkOutDate === handoff.checkOut &&
    petsQty === handoff.pets &&
    data.cocheraEnabled === handoff.garage
  const useQuoted = quoteApplies && priceChoice === 'quoted'
  // Cotización del dólar: la de la propuesta mientras se aplique su precio; si no, la vigente
  // (si no se pudo obtener la vigente, la de la propuesta).
  const liveRate = currentRate ?? handoff?.usdArs ?? null
  const rate = useQuoted ? (handoff!.usdArs ?? currentRate) : liveRate

  // Precio actual en USD: el mismo cálculo que Ver detalle (tarifas del calendario +
  // limpieza y servicio de las categorías + mascotas + cochera pedida; garantía aparte).
  const currentQuote = useMemo(() => {
    if (!selectedProperty || !data.checkInDate || !data.checkOutDate || data.checkInDate >= data.checkOutDate) return null
    return quoteStay(
      selectedProperty,
      { checkIn: data.checkInDate, checkOut: data.checkOutDate, adults, minors, pets: petsQty, garage: data.cocheraEnabled },
      { ...baseData, usdArs: liveRate },
    )
  }, [selectedProperty, data.checkInDate, data.checkOutDate, adults, minors, petsQty, data.cocheraEnabled, baseData, liveRate])
  const currentLines = currentQuote && !currentQuote.missingRates.length && !currentQuote.needsRate ? linesOf(currentQuote) : null

  // Editando sin cambiar lo que define el precio: se respetan los importes con que se reservó.
  // Los importes están en USD (la base): cambiar la moneda sólo cambia cómo se muestran.
  const keepOriginal = !!original &&
    original.propertyId === data.propertyId &&
    original.checkInDate === data.checkInDate &&
    original.checkOutDate === data.checkOutDate &&
    original.mascotasEnabled === data.mascotasEnabled &&
    (!data.mascotasEnabled || original.mascotasQty === petsQty) &&
    original.cocheraEnabled === data.cocheraEnabled &&
    original.importeModo === importeModo

  // Todos los importes en USD (la base); en pesos se muestran con la cotización (displayRate).
  const amounts: BookingAmounts | null = keepOriginal
    ? original!.amounts
    : useQuoted
      ? toBookingAmounts(handoff!.usd, 'USD', null)
      : currentLines ? toBookingAmounts(currentLines, 'USD', null) : null

  // Importe manual / de plataforma: sólo hacen falta limpieza, servicio, mascotas y garantía
  // (el valor noches sale del importe), aunque falten precios de noches en el calendario.
  const baseAmounts: BookingAmounts | null = amounts ??
    (customAmount && currentQuote && !currentQuote.needsRate ? toBookingAmounts(linesOf(currentQuote), 'USD', null) : null)

  // Pesos: los importes (en USD) se muestran con la cotización del día (la de la propuesta
  // mientras se aplique su precio). null = falta la cotización: se muestran en dólares.
  const pesos = data.currency === 'PESOS'
  const displayRate = pesos ? rate : null

  // Por qué no se pueden calcular los importes ('' = se pudieron, o falta elegir propiedad/fechas).
  const priceIssue = pesos && !displayRate
    ? (!rateLoaded ? 'Cargando la cotización del dólar...' : 'Falta la cotización del dólar para mostrar los importes en pesos.')
    : keepOriginal || amounts || !currentQuote || (customAmount && baseAmounts) ? ''
      : currentQuote.missingRates.length
        ? `Faltan precios en el calendario para: ${currentQuote.missingRates.map(d => shortDate(d)).join(', ')}`
        : !rateLoaded ? 'Cargando la cotización del dólar...'
          : 'Falta la cotización del dólar para pasar a dólares los cargos en pesos.'
  // Planes de tarifa: mínimo de noches (sólo si la estadía es nueva o se cambió la propiedad
  // o las fechas; las reservas ya guardadas no se bloquean por un plan cargado después).
  const staySame = !!original && original.propertyId === data.propertyId &&
    original.checkInDate === data.checkInDate && original.checkOutDate === data.checkOutDate
  const minNightsError = !staySame && data.status !== 'CANCELADA' && data.channel !== 'CAMBIO_DEPTO' && currentQuote && !currentQuote.meetsMinNights
    ? currentQuote.minNightsIssue : ''
  const closedNights = currentQuote?.occupied.filter(o => o.reason === 'bloqueada').map(o => o.date) ?? []
  // ¿Hay que volver a controlar la disponibilidad? Reserva nueva, o cambió el estado, el tipo de
  // pendiente, la propiedad, las fechas o la cochera (igual que el servidor). Así una reserva ya
  // guardada se puede seguir editando aunque después se haya cargado otra en esas fechas.
  const availabilityChanged = !staySame || original!.status !== data.status ||
    original!.pendienteDe !== (data.status === 'PENDIENTE' ? data.pendienteDe : null) ||
    original!.cocheraId !== (data.cocheraEnabled ? String(data.cocheraId) : '')

  // Precio cotizado vs. actual (misma estadía, en USD): si cambió, Reservas elige cuál aplicar.
  const priceChanged = quoteApplies && !!currentLines && Math.abs(currentLines.total - handoff!.usd.total) > 0.005
  // Cotización que queda registrada en la reserva (en cualquier moneda): la de la reserva si no
  // cambió lo que define el precio, la de la propuesta si se aplica su precio, o la vigente.
  const rateIsLive = !keepOriginal && !useQuoted
  const exchangeRate = keepOriginal ? original!.exchangeRate : rate
  const exchangeRateBasis = keepOriginal
    ? original!.exchangeRateBasis
    : useQuoted ? handoff!.rateBasis ?? null
      : rateInfo && currentRate ? rateBasis(rateInfo) : handoff?.rateBasis ?? null
  // «Cotización» de la moneda elegida, registrada al hacer la reserva. Pesos: la de la conversión.
  // Dólar oficial / blue: ese dólar de hoy con el criterio configurado; al editar se conserva
  // la registrada mientras no cambie la moneda.
  const currencyRate = pesos
    ? (exchangeRate ? { rate: exchangeRate, basis: exchangeRateBasis } : null)
    : original && original.currency === data.currency ? original.currencyRate
      : currencyQuote(data.currency, rateInfo)
  // Cotización para pasar a USD la seña recibida en pesos (la de hoy): en pesos, la que se usa
  // para mostrar; en dólar oficial / blue, ese dólar de hoy.
  const receiptRate = pesos ? displayRate : currencyQuote(data.currency, rateInfo)?.rate ?? currencyRate?.rate ?? null
  // Su criterio (para registrar el tipo de cambio aplicado a los extras).
  const receiptBasis = pesos
    ? (useQuoted ? handoff!.rateBasis ?? null : rateInfo ? rateBasis(rateInfo) : handoff?.rateBasis ?? null)
    : currencyQuote(data.currency, rateInfo)?.basis ?? currencyRate?.basis ?? null

  const calc = useMemo(() => {
    const nights = calcNights(data.checkInDate, data.checkOutDate)
    const a: BookingAmounts = baseAmounts ?? { valorNoches: 0, cargos: 0, mascotasValue: 0, cocheraValue: 0, garantia: 0 }
    // Mascotas: incluidas en el importe (Directa, Cambio de Depto, Airbnb) o aparte (Booking).
    const petsIncluded = petsIncludedIn(data.channel)
    const petsInBruto = petsIncluded ? a.mascotasValue : 0

    // Extras manuales: suman al Total BRUTO (fuera del importe manual / de plataforma y sin
    // descuento). En pesos se pasan a USD con la cotización centralizada que corresponde a la
    // reserva (pesos: la de la reserva; dólar oficial: promedio; blue: venta), la del día en que
    // se cargan. Mientras no cambien el importe, su moneda ni la de la reserva, se conserva la
    // conversión guardada (no se recalcula con la cotización de hoy). null = falta la cotización.
    const extrasMoneda = data.extrasMoneda ?? monedaOf(data.currency)
    const extrasIngresado = data.extrasMonto.trim() === '' ? 0 : Number(data.extrasMonto)
    const extrasValido = Number.isFinite(extrasIngresado) && extrasIngresado >= 0
    const sameExtras = !!original && original.extras.moneda === extrasMoneda &&
      Math.abs(original.extras.amount - extrasIngresado) < 0.005 &&
      (extrasMoneda === 'USD' || original.currency === data.currency)
    const extrasRate = extrasMoneda === 'USD' ? 1 : sameExtras ? original!.extras.rate : receiptRate
    const extrasBasis = extrasMoneda === 'USD' ? null : sameExtras ? original!.extras.basis : receiptBasis
    const extrasConv = !extrasValido ? 0 : sameExtras ? original!.extras.usd
      : extrasMoneda === 'USD' || extrasIngresado === 0 ? extrasIngresado
        : extrasRate ? r4(extrasIngresado / extrasRate) : null
    const extras = extrasConv ?? 0
    const extrasSinCotizacion = extrasConv === null

    // Importe bruto del cálculo automático (precarga del manual / de la plataforma).
    const autoBruto = amounts ? r2(amounts.valorNoches + amounts.cargos + (petsIncluded ? amounts.mascotasValue : 0)) : null
    // Importe manual o de la plataforma, en USD (null = falta).
    const importe = !customAmount ? null
      : data.importe === null ? autoBruto
        : Number.isNaN(data.importe) ? null : data.importe
    // Con importe: valor noches = importe − limpieza − servicio − mascotas incluidas.
    const valorNoches = customAmount ? (importe === null ? 0 : r4(importe - a.cargos - petsInBruto)) : a.valorNoches

    // Valor Reserva V11: el descuento se aplica sólo sobre el valor de las noches (no sobre
    // limpieza, servicio, mascotas ni garantía). La cochera va aparte: no suma al total.
    const descuentoPct = Math.min(100, Math.max(0, num(data.descuento)))
    const descuentoAmount = r4((Math.max(0, valorNoches) * descuentoPct) / 100)
    // Total BRUTO = noches + limpieza + servicio + mascotas incluidas, antes del descuento
    // (con importe manual / de plataforma, es ese importe).
    // Los extras se suman siempre encima.
    const totalBruto = r4((customAmount ? importe ?? 0 : valorNoches + a.cargos + petsInBruto) + extras)
    // Total NETO = Total BRUTO − descuento sobre noches.
    const totalNeto = r4(Math.max(0, totalBruto - descuentoAmount))
    // Total a pagar: el NETO (+ el extra de mascotas en Booking, que va fuera del importe).
    const mascotasExtra = petsIncluded ? 0 : a.mascotasValue
    const totalPagar = r4(totalNeto + mascotasExtra)

    // Restante: se descuenta sólo el dinero efectivamente recibido, en USD. Lo recibido en pesos
    // se pasa a dólares con la cotización del día en que se carga (si no se cambia, se conserva
    // la conversión guardada). null = falta la cotización.
    const recibidoIngresado = num(data.senaRecibida)
    const sameReceived = !!original && original.received.moneda === data.senaRecibidaMoneda &&
      Math.abs(original.received.amount - recibidoIngresado) < 0.005
    const recibidoRate = data.senaRecibidaMoneda === 'USD' ? 1 : sameReceived ? original!.received.rate : receiptRate
    const recibidoConv = sameReceived ? original!.received.usd
      : data.senaRecibidaMoneda === 'USD' || recibidoIngresado === 0 ? recibidoIngresado
        : recibidoRate ? r4(recibidoIngresado / recibidoRate) : null
    const recibido = recibidoConv ?? 0
    const recibidoSinCotizacion = recibidoConv === null
    const restante = r4(Math.max(0, totalPagar - recibido))

    // La seña escrita a mano en una reserva vieja (USD) vale mientras el total a pagar sea el mismo.
    const senaManualActive = !senaWaived && data.senaManual !== '' && !!original && Math.abs(totalPagar - original.totalPagar) < 0.005
    // Importes en la moneda de la reserva. Seña: % del total a pagar en esa moneda, redondeado
    // hacia arriba ($1.000 en pesos, US$10 en dólares). Sin seña: la seña requerida es 0.
    const disp = displayAmounts(
      {
        valorNoches, cargos: a.cargos, limpiezaValue: a.limpiezaValue ?? null, servicioValue: a.servicioValue ?? null,
        mascotasValue: a.mascotasValue, cocheraValue: a.cocheraValue, garantia: a.garantia, extras,
        bruto: totalBruto, descuento: r4(totalBruto - totalNeto), neto: totalNeto, pagar: totalPagar,
        senaValue: senaManualActive ? num(data.senaManual) : 0, recibida: recibido, importeTotal: importe,
      },
      { pesos: !!displayRate, rate: displayRate, senaPct: senaManualActive ? null : num(data.senaPct), senaException: senaWaived },
    )!
    // Seña requerida en USD (la que se guarda): la mostrada, pasada a dólares.
    const senaValue = senaManualActive ? num(data.senaManual) : displayRate ? r4(disp.senaValue / displayRate) : disp.senaValue

    return {
      nights, ...a, valorNoches, petsIncluded, autoBruto, importe, mascotasExtra,
      descuentoPct, descuentoAmount, totalBruto, totalNeto, totalPagar, senaValue, senaManualActive,
      recibidoIngresado, recibido, recibidoRate: recibidoConv === null ? null : recibidoRate, recibidoSinCotizacion, restante, disp,
      extrasMoneda, extrasIngresado, extrasValido, extras, extrasRate: extrasConv === null ? null : extrasRate, extrasBasis, extrasSinCotizacion,
      extrasKept: sameExtras && extrasMoneda === 'ARS' && extrasIngresado > 0,
    }
  }, [data, amounts, baseAmounts, customAmount, senaWaived, original, displayRate, receiptRate, receiptBasis])
  const disp = calc.disp
  const fmt = (v: number) => formatAmount(disp, v)
  // Marcador de la fila «Extras» del desglose (se dibuja con sus campos).
  const EXTRAS_ROW: [string, number, boolean] = ['Extras', disp.extras, false]

  // Importe manual: precarga el total automático; al volver, se recalcula según el calendario.
  const toggleManual = () => {
    setData(prev => (prev.importeManual
      ? { ...prev, importeManual: false, importe: null }
      : { ...prev, importeManual: true, importe: calc.autoBruto }))
    setImporteText(null)
    setErrors(prev => ({ ...prev, importe: '', channel: '' }))
  }
  // ¿Se ingresa, cambia o quita un importe manual? (sólo Admin; el servidor también lo valida)
  const manualChanged = original?.importeModo === 'MANUAL'
    ? importeModo !== 'MANUAL' || calc.importe === null || r4(calc.importe) !== r4(original.importeTotal ?? NaN)
    : importeModo === 'MANUAL'

  const money = (v: number) => v.toLocaleString('es-AR')
  const currencySymbol = disp.symbol
  /** Un importe en USD, en la moneda en que se muestra la reserva. */
  const shownOf = (usd: number) => (disp.rate ? Math.round(usd * disp.rate) : r2(usd))

  // Reservas CONFIRMADAS que chocan con las fechas elegidas (mismo alojamiento / misma
  // cochera): bloquean. Las pendientes no ocupan noches, sólo se avisan. Una reserva que
  // se guarda cancelada no se verifica.
  // ---------- Cambio de Depto (reubicación) ----------
  // «Sin reserva anterior»: la reserva de la que viene el huésped no está en el sistema (no se cancela nada).
  const withoutPrevious = data.channel === 'CAMBIO_DEPTO' && data.relocatedFrom === NO_PREVIOUS_BOOKING
  const relocatedFromId = data.channel === 'CAMBIO_DEPTO' && data.relocatedFrom && !withoutPrevious ? Number(data.relocatedFrom) : null
  const relocationOriginal = relocatedFromId ? allReservations.find(r => r.id === relocatedFromId) ?? null : null
  // Ya guardada como reubicación: la original no se cambia.
  const relocationLocked = !!editingId && !!original?.relocatedFrom
  // La original se cancela en el mismo guardado: no cuenta como ocupada.
  const withoutRelocated = (list: Reservation[]) => (relocatedFromId ? list.filter(r => r.id !== relocatedFromId) : list)
  // Reservas que se pueden reubicar: no canceladas, que no terminaron y no reubicadas antes.
  const relocationCandidates = allReservations
    .filter(r => r.id !== editingId && (r.id === relocatedFromId ||
      (r.status !== 'CANCELADA' && !r.relocatedTo && r.checkOutDate >= today)))
    .sort((a, b) => a.checkInDate.localeCompare(b.checkInDate) || a.id - b.id)
  const relocationLabel = (r: Reservation) =>
    `#${r.id} · ${`${r.firstName} ${r.lastName}`.trim() || 'Sin nombre'}${r.dni ? ` · DNI ${r.dni}` : ''} · ${r.propertyName} · ${shortDate(r.checkInDate)} al ${shortDate(r.checkOutDate)}`
  // Opciones del selector con buscador: «Sin reserva anterior» primero y después las reservas
  // (se buscan por número, nombre, apellido, DNI —con o sin puntos—, propiedad o fechas).
  const relocationGroups = [
    { label: 'Sin reserva en el sistema', options: [{ value: NO_PREVIOUS_BOOKING, label: 'Sin reserva anterior' }] },
    {
      label: 'Reservas',
      options: relocationCandidates.map(r => ({ value: String(r.id), label: relocationLabel(r), keywords: `${r.id} ${r.dni || ''} ${r.phone || ''}` })),
    },
  ]

  /** Elegir la reserva original: copia los datos del huésped, la estadía y lo recibido. */
  const chooseRelocation = (id: string) => {
    const o = allReservations.find(r => String(r.id) === id)
    setErrors(prev => ({ ...prev, relocatedFrom: '' }))
    // Pasar de una reserva original a «Sin reserva anterior»: se quita lo que se había copiado de ella.
    if (id === NO_PREVIOUS_BOOKING && relocationOriginal && !editingId) {
      setData(prev => ({
        ...prev, relocatedFrom: id, firstName: '', lastName: '', phone: '', dni: '',
        senaRecibida: '0', senaRecibidaMoneda: SENA_MONEDA_DEFAULT,
      }))
      setHasAttachment(false)
      setAttachmentName('')
      setHasPaymentProof(false)
      setPaymentProofName('')
      return
    }
    if (!o || editingId) {
      setData(prev => ({ ...prev, relocatedFrom: id }))
      return
    }
    setData(prev => ({
      ...prev,
      relocatedFrom: id,
      firstName: o.firstName,
      lastName: o.lastName,
      phone: o.phone,
      docType: o.docType || prev.docType,
      dni: o.dni,
      adults: String(o.adults ?? o.guests ?? prev.adults),
      minors: String(o.minors ?? 0),
      checkInDate: o.checkInDate > today ? o.checkInDate : today,
      checkOutDate: o.checkOutDate > today ? o.checkOutDate : nextDay(today),
      mascotasEnabled: o.mascotasEnabled,
      mascotasQty: String(o.mascotasQty || 1),
      currency: o.currency === 'PESOS' || o.currency === 'USD_BLUE' ? o.currency : 'USD_OFICIAL',
      senaManual: '',
      // Lo recibido pasa en dólares (la base), con la conversión que ya tenía la original.
      senaRecibida: String(r2(bookingUsd(o, liveRate)?.recibida ?? 0)),
      senaRecibidaMoneda: 'USD',
    }))
    setHasAttachment(o.hasAttachment)
    setAttachmentName(o.attachmentName)
    setHasPaymentProof(o.hasPaymentProof)
    setPaymentProofName(o.paymentProofName)
  }

  // Lo que impide guardar: reservas confirmadas y pendientes de DNI vigentes en esas fechas
  // (mismo alojamiento, o misma cochera si se pidió). Las de DNI sólo si la disponibilidad cambió.
  const overlapsFor = (all: Reservation[]) => {
    if (data.status === 'CANCELADA') return { property: [], cochera: [], dni: [], dniCochera: [] }
    const list = withoutRelocated(all)
    const range = { checkIn: data.checkInDate, checkOut: data.checkOutDate, excludeId: editingId }
    const withCochera = data.cocheraEnabled
    return {
      property: findOverlaps(list, { field: 'propertyId', id: data.propertyId, ...range }),
      cochera: withCochera ? findOverlaps(list, { field: 'cocheraId', id: data.cocheraId, ...range }) : [],
      dni: availabilityChanged ? findOverlaps(list, { field: 'propertyId', id: data.propertyId, ...range, status: 'PENDIENTE_DNI' }) : [],
      dniCochera: availabilityChanged && withCochera
        ? findOverlaps(list, { field: 'cocheraId', id: data.cocheraId, ...range, status: 'PENDIENTE_DNI' }) : [],
    }
  }
  const overlaps = overlapsFor(allReservations)
  // Pendientes de seña (o sin tipo, o vencidas) que se superponen (mismo alojamiento, o misma
  // cochera si se pidió). No ocupan noches: se avisan antes de guardar, y si esta reserva se
  // guarda CONFIRMADA se cancelan.
  const pendingOverlapsIn = (all: Reservation[]) => {
    if (data.status === 'CANCELADA') return []
    const list = withoutRelocated(all)
    const range = { checkIn: data.checkInDate, checkOut: data.checkOutDate, excludeId: editingId, status: 'PENDIENTE_AVISO' as const }
    const found = [
      ...findOverlaps(list, { field: 'propertyId', id: data.propertyId, ...range }),
      ...(data.cocheraEnabled ? findOverlaps(list, { field: 'cocheraId', id: data.cocheraId, ...range }) : []),
    ]
    return found.filter((r, i) => found.findIndex(o => o.id === r.id) === i)
  }
  const pendingOverlaps = pendingOverlapsIn(allReservations)

  const describeOverlap = (r: Reservation) =>
    `${`${r.firstName} ${r.lastName}`.trim() || 'Sin nombre'} (${shortDate(r.checkInDate)} al ${shortDate(r.checkOutDate)}, ${
      isPendingExpired(r) ? 'pendiente vencida' : statusLabel(r).toLowerCase()})`

  const validateForm = (reservationsList: Reservation[] = allReservations) => {
    const newErrors: { [key: string]: string } = {}
    const found = overlapsFor(reservationsList)
    if (found.property.length) {
      newErrors.checkInDate = `La propiedad ya está reservada en esas fechas: ${found.property.map(describeOverlap).join('; ')}`
    }
    if (found.cochera.length) {
      newErrors.cocheraId = `La cochera ya está reservada en esas fechas: ${found.cochera.map(describeOverlap).join('; ')}`
    }
    // Pendiente de DNI: ocupa las noches (la confirmada, si también hay, tiene prioridad en el mensaje).
    if (found.dni.length && !found.property.length) {
      newErrors.checkInDate = `${PENDING_DNI_BLOCKED} (${found.dni.map(describeOverlap).join('; ')})`
    }
    if (found.dniCochera.length && !found.cochera.length) {
      newErrors.cocheraId = `La cochera tiene una reserva pendiente de DNI en esas fechas: no es posible realizar una nueva reserva (${found.dniCochera.map(describeOverlap).join('; ')})`
    }
    if (!data.propertyId) newErrors.propertyId = 'Selecciona una propiedad'
    if (!data.checkInDate) newErrors.checkInDate = 'Fecha de check-in obligatoria'
    if (!data.checkOutDate) newErrors.checkOutDate = 'Fecha de check-out obligatoria'
    if (data.checkInDate && data.checkOutDate && calc.nights <= 0) {
      newErrors.checkOutDate = 'El check-out debe ser al menos un día después del check-in'
    }
    // No se puede reservar en el pasado (al editar, sólo si se cambió la fecha).
    if (data.checkInDate && data.checkInDate < today && data.checkInDate !== original?.checkInDate) {
      newErrors.checkInDate = 'El check-in no puede ser anterior a hoy'
    }
    if (minNightsError && !newErrors.checkOutDate) newErrors.checkOutDate = minNightsError
    // Importes: todas las noches con precio en el calendario y cotización del dólar si hace falta.
    if (priceIssue) newErrors.valorNoches = priceIssue
    // Importe manual / de la plataforma: obligatorio y que alcance para los cargos incluidos.
    if (customAmount && !priceIssue) {
      if (calc.importe !== null && calc.importe < 0) {
        newErrors.importe = 'El importe no puede ser negativo'
      } else if (calc.importe === null || calc.importe === 0) {
        newErrors.importe = importeModo === 'MANUAL' ? 'Ingresá el importe bruto total' : `Ingresá el importe informado por ${channelName}`
      } else if (calc.valorNoches < 0) {
        newErrors.importe = `El importe no alcanza a cubrir limpieza, servicio${calc.petsIncluded && calc.mascotasValue > 0 ? ' y mascotas' : ''} (${fmt(shownOf(calc.importe - calc.valorNoches))})`
      }
    }
    // Reservas importadas sin canal / moneda reconocidos: hay que elegirlos.
    if (!data.channel) newErrors.channel = 'Elegí el canal'
    if (!data.currency) newErrors.currency = 'Elegí la moneda'
    if (manualChanged && !adminUser) {
      if (importeModo === 'MANUAL') newErrors.importe = 'Sólo un Admin puede ingresar o cambiar el importe manual'
      else newErrors.channel = 'Esta reserva tiene un importe manual cargado por un Admin: sólo un Admin puede cambiar el canal'
    }
    // Mascotas: la propiedad las tiene que aceptar y no superar su máximo.
    if (data.mascotasEnabled) {
      const qty = parseInt(data.mascotasQty) || 0
      if (!acceptsPets) newErrors.mascotasQty = 'La propiedad no acepta mascotas'
      else if (qty < 1) newErrors.mascotasQty = 'Indicá cuántas mascotas'
      else if (maxPets && qty > maxPets) newErrors.mascotasQty = `La propiedad admite hasta ${maxPets} mascota${maxPets === 1 ? '' : 's'}`
    }
    if (!data.firstName.trim()) newErrors.firstName = 'Nombre obligatorio'
    if (!data.lastName.trim()) newErrors.lastName = 'Apellido obligatorio'
    if (!data.phone.trim()) newErrors.phone = 'Teléfono obligatorio'
    // El DNI es obligatorio salvo que un admin autorice la excepción.
    if (!data.dni.trim() && !dniWaived) {
      newErrors.dni = 'DNI obligatorio (requiere autorización de admin para omitirlo)'
    }
    // La seña es obligatoria salvo Airbnb (sin seña) o «Sin seña» autorizado por un Admin.
    if (!senaWaived && calc.senaValue <= 0 && calc.totalPagar > 0) {
      newErrors.senaPct = 'La seña es obligatoria (requiere autorización de admin para omitirla)'
    }
    if (calc.senaValue > calc.totalPagar && calc.totalPagar > 0) {
      newErrors.senaValue = 'La seña no puede superar el total a pagar'
    }
    if (data.senaRecibida.trim() !== '' && Number.isNaN(Number(data.senaRecibida))) newErrors.senaRecibida = 'Ingresá un importe válido'
    else if (calc.recibidoIngresado < 0) newErrors.senaRecibida = 'El importe recibido no puede ser negativo'
    else if (calc.recibidoSinCotizacion) newErrors.senaRecibida = 'Falta la cotización de la reserva para convertir la seña'
    else if (calc.recibido > calc.totalPagar + 0.005) {
      newErrors.senaRecibida = `La seña recibida supera el total a pagar${data.senaRecibidaMoneda !== monedaOf(data.currency) ? ` (equivale a ${fmt(disp.recibida)})` : ''}`
    }
    // Extras: importe válido y no negativo; con importe > 0 la descripción es obligatoria.
    if (!calc.extrasValido) {
      newErrors.extrasMonto = Number.isFinite(calc.extrasIngresado) ? 'El importe del extra no puede ser negativo' : 'Ingresá un importe válido'
    } else if (calc.extrasSinCotizacion) newErrors.extrasMonto = 'Falta la cotización para convertir el extra a dólares'
    if (calc.extrasValido && calc.extrasIngresado > 0 && !data.extrasDescripcion.trim()) {
      newErrors.extrasDescripcion = 'Ingresá la descripción del extra (es obligatoria con importe)'
    }
    if (data.channel === 'CAMBIO_DEPTO' && !data.relocatedFrom) {
      newErrors.relocatedFrom = 'Elegí la reserva original del huésped o «Sin reserva anterior»'
    }
    if (num(data.descuento) < 0 || num(data.descuento) > 100) newErrors.descuento = 'El descuento tiene que estar entre 0 y 100%'
    // Huéspedes: al menos un adulto y no más que el máximo configurado en la propiedad.
    if (adults < 1) newErrors.guests = 'Tiene que haber al menos un adulto'
    else if (minors < 0) newErrors.guests = 'La cantidad de menores no puede ser negativa'
    else if (selectedProperty?.maxGuests && guests > parseInt(selectedProperty.maxGuests)) {
      newErrors.guests = `La propiedad admite un máximo de ${selectedProperty.maxGuests} huésped${selectedProperty.maxGuests === '1' ? '' : 'es'}`
    }
    // Pendiente: elegir un vencimiento (posterior a ahora, si se cambió) o Sin vencimiento.
    if (data.status === 'PENDIENTE' && !data.pendingNoExpiry) {
      if (!data.pendingExpiresAt) newErrors.pendingExpiresAt = 'Elegí un vencimiento o marcá «Sin vencimiento»'
      else if (data.pendingExpiresAt !== original?.pendingExpiresAt && new Date(data.pendingExpiresAt) <= new Date()) {
        newErrors.pendingExpiresAt = 'El vencimiento tiene que ser posterior a este momento'
      }
    }
    // La reserva puede crearse sin archivo, pero NO puede ser CONFIRMADA sin él,
    // salvo que un admin autorice la excepción (solo canales Directa/Booking).
    if (data.status === 'CONFIRMADA' && !confirmAllowed) {
      newErrors.status = `No se puede confirmar: falta ${missingDocumentsText(docsMissing)}`
    }
    setErrors(newErrors)
    return Object.keys(newErrors).length === 0
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (videoProgress !== null) return // esperar a que termine de subir el video
    // Traer lo último del servidor (reservas hechas desde otra computadora) antes de validar.
    setLoading(true)
    await pullFromServer().catch(() => undefined)
    // Cotización vigente al momento de guardar (administración pudo cambiarla recién).
    const fresh = rateIsLive && currentRate ? await refreshExchangeRate().catch(() => null) : null
    setLoading(false)
    if (fresh?.rate && fresh.rate !== currentRate) {
      window.alert(
        `La cotización del dólar cambió: ahora es USD 1 = ARS ${fresh.rate.toLocaleString('es-AR', { maximumFractionDigits: 2 })} (${rateBasis(fresh)}).\n\n` +
        'Los importes se recalcularon con el valor nuevo. Revisalos y guardá de nuevo.',
      )
      return
    }
    const latest = loadReservations()
    setAllReservations(latest)
    if (!validateForm(latest)) {
      window.scrollTo({ top: 0, behavior: 'smooth' })
      return
    }
    // Al CONFIRMAR, las pendientes de seña superpuestas pierden esas fechas: se cancelan.
    const overlapping = pendingOverlapsIn(latest)
    const toCancel = data.status === 'CONFIRMADA' ? overlapping : []
    // Pendientes de seña vigentes en una estadía nueva o cambiada: advertencia antes de reservar
    // (salvo las que ya se aceptaron en Ver detalle con «Reservar igualmente»).
    const accepted = new Set(quoteApplies ? handoff?.pendingSenaAccepted ?? [] : [])
    const warn = availabilityChanged ? overlapping.filter(r => !isPendingExpired(r) && !accepted.has(r.id)) : []
    if (warn.length || toCancel.length) {
      setSaveDialog({ warn, toCancel })
      return
    }
    await save([])
  }

  // Segundo paso del guardado (después de la advertencia, si hubo). toCancel: pendientes que se cancelan.
  const save = async (toCancel: Reservation[]) => {
    // Cambio de Depto: la reserva original se cancela en este mismo guardado.
    const relocating = relocationOriginal && relocationOriginal.status !== 'CANCELADA' ? relocationOriginal : null
    if (relocating && !window.confirm(
      `Al guardar, la reserva original se cancela por la reubicación y libera sus fechas:\n\n• ${relocationLabel(relocating)}\n\n¿Continuar?`,
    )) return
    setLoading(true)
    try {
      const guestName = `${data.firstName.trim()} ${data.lastName.trim()}`.trim()
      const newId = editingId ?? Date.now()
      const relocationNote = relocating
        ? `Reubicada el ${new Date().toLocaleDateString('es-AR')} (Cambio de Depto): el huésped pasó a ${selectedProperty?.name || 'otro departamento'}, reserva #${newId}, del ${shortDate(data.checkInDate)} al ${shortDate(data.checkOutDate)}. Lo recibido en esta reserva pasa a la nueva.`
        : ''
      const cancelNote = `Cancelada automáticamente el ${new Date().toLocaleDateString('es-AR')}: se confirmó la reserva de ${guestName} (${shortDate(data.checkInDate)} al ${shortDate(data.checkOutDate)}).`
      const cancelIds = new Set(toCancel.map(r => r.id))
      const existing = loadReservations().map(r =>
        relocating && r.id === relocating.id
          ? { ...r, status: 'CANCELADA' as const, relocatedTo: newId, observaciones: [r.observaciones, relocationNote].filter(Boolean).join('\n') }
          : cancelIds.has(r.id)
            ? { ...r, status: 'CANCELADA' as const, observaciones: [r.observaciones, cancelNote].filter(Boolean).join('\n') }
            : r,
      )
      const newReservation: Reservation = {
        id: newId,
        status: data.status as Reservation['status'],
        propertyId: data.propertyId,
        propertyName: selectedProperty?.name || '',
        checkInDate: data.checkInDate,
        checkOutDate: data.checkOutDate,
        checkInTime: data.checkInTime,
        checkOutTime: data.checkOutTime,
        guests,
        adults,
        minors,
        firstName: data.firstName.trim(),
        lastName: data.lastName.trim(),
        phone: data.phone.trim(),
        docType: data.docType,
        dni: data.dni.trim(),
        hasAttachment,
        attachmentName,
        dniException: dniWaived,
        pendienteDe: data.status === 'PENDIENTE' ? data.pendienteDe : null,
        senaException: senaWaived,
        hasPaymentProof,
        paymentProofName,
        hasVideo,
        videoName,
        videoUrl,
        observaciones: data.observaciones.trim(),
        currency: data.currency,
        channel: data.channel,
        condition: data.channel === 'BOOKING' ? data.condition : '',
        relocatedFrom: relocatedFromId,
        importeModo,
        importeTotal: customAmount && calc.importe != null ? r4(calc.importe) : null,
        nights: calc.nights,
        valorNoches: calc.valorNoches,
        mascotasEnabled: data.mascotasEnabled,
        mascotasQty: parseInt(data.mascotasQty) || 0,
        mascotasValue: calc.mascotasValue,
        cocheraEnabled: data.cocheraEnabled,
        cocheraId: data.cocheraId,
        cocheraValue: calc.cocheraValue,
        descuento: num(data.descuento),
        totalNeto: calc.totalNeto,
        cargos: calc.cargos,
        limpiezaValue: calc.limpiezaValue ?? null,
        servicioValue: calc.servicioValue ?? null,
        totalBruto: calc.totalBruto,
        totalPagar: calc.totalPagar,
        senaPct: num(data.senaPct),
        senaValue: calc.senaValue,
        senaRecibida: calc.recibido,
        senaRecibidaMoneda: data.senaRecibidaMoneda,
        senaRecibidaMonto: calc.recibidoIngresado,
        senaRecibidaCotizacion: data.senaRecibidaMoneda === 'ARS' ? calc.recibidoRate : null,
        // Extras (USD, la base) y cómo se cargaron. Sin importe no se guarda descripción.
        extrasValue: calc.extras > 0 ? r4(calc.extras) : 0,
        extrasMonto: calc.extras > 0 ? calc.extrasIngresado : null,
        extrasMoneda: calc.extras > 0 ? calc.extrasMoneda : null,
        // Tipo de cambio aplicado: el de la conversión de los pesos; un extra en dólares en una
        // reserva en pesos registra la cotización con que se mostró su equivalente.
        extrasCotizacion: calc.extras > 0 ? (calc.extrasMoneda === 'ARS' ? calc.extrasRate : displayRate) : null,
        extrasCotizacionBasis: calc.extras > 0 ? (calc.extrasMoneda === 'ARS' ? calc.extrasBasis : displayRate ? receiptBasis : null) : null,
        extrasEquivalente: calc.extras > 0 ? disp.extras : null,
        extrasDescripcion: calc.extras > 0 ? data.extrasDescripcion.trim() : '',
        // Importes en USD (la base); en pesos se muestran con la cotización del día.
        montosEnUsd: true,
        restante: calc.restante,
        garantia: calc.garantia,
        exchangeRate,
        exchangeRateBasis,
        currencyRate: currencyRate?.rate ?? null,
        currencyRateBasis: currencyRate?.basis ?? null,
        pendingExpiresAt: data.status === 'PENDIENTE' && !data.pendingNoExpiry ? data.pendingExpiresAt : '',
        pendingNoExpiry: data.status === 'PENDIENTE' && data.pendingNoExpiry,
        createdAt: editingId ? editingCreatedAt : new Date().toISOString(),
      }
      if (editingId) {
        saveReservations(existing.map(r => (r.id === editingId ? newReservation : r)))
        setSuccessMessage('¡Reserva actualizada exitosamente!')
      } else {
        saveReservations([...existing, newReservation])
        setSuccessMessage('¡Reserva creada exitosamente!')
      }
      if (handoff) clearQuoteHandoff()
      setTimeout(() => router.push('/bookings'), 1500)
    } catch (error) {
      console.error('Error saving reservation:', error)
      setErrors({ general: 'Ocurrió un error al guardar la reserva. Intenta nuevamente.' })
    } finally {
      setLoading(false)
    }
  }

  const inputClass = (field?: string) =>
    `block w-full rounded-md border-gray-300 shadow-sm focus:border-indigo-500 focus:ring-indigo-500 sm:text-sm text-black ${
      field && errors[field] ? 'border-red-300' : ''
    }`

  const ReadonlyField = ({ label, value, hint }: { label: string; value: string; hint?: string }) => (
    <div>
      <label className="block text-sm font-medium text-gray-700">{label}</label>
      <div className="mt-1 block w-full rounded-md border border-gray-200 bg-gray-50 px-3 py-2 sm:text-sm text-gray-900">{value}</div>
      {hint && <p className="mt-1 text-xs text-gray-500">{hint}</p>}
    </div>
  )
  const rateText = (r: number) => `USD 1 = ARS ${r.toLocaleString('es-AR', { maximumFractionDigits: 2 })}`

  return (
    <div className="min-h-screen bg-gray-50">
      <Navbar title="Reservas - Check and Home" />
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="mb-8">
          <Link href={backHref} className="inline-flex items-center text-sm font-medium text-gray-500 hover:text-gray-700 mb-4">
            <ArrowLeft className="h-4 w-4 mr-2" />
            {fromSearch ? 'Volver a Disponibilidad' : 'Volver a Reservas'}
          </Link>
          <h1 className="text-3xl font-bold text-gray-900">
            {editingId ? 'Editar Reserva' : 'Formulario para crear Reservas'}
          </h1>
        </div>

        {handoff && (
          <div className="mb-6 flex items-start gap-3 rounded-md border border-indigo-200 bg-indigo-50 p-4 text-sm text-indigo-900">
            <FileText className="mt-0.5 h-5 w-5 shrink-0" />
            <div>
              <p className="font-medium">Datos traídos de la cotización del {quoteDate(handoff.quotedAt)}</p>
              <p className="mt-1">
                {quoteApplies
                  ? 'Estadía, huéspedes, mascotas, cochera, importes y seña precargados. Completá el titular, la documentación y el comprobante de pago.'
                  : 'Cambiaste la estadía o las condiciones de la cotización: los importes se recalcularon con los precios y la cotización del dólar actuales.'}
              </p>
              <p className="mt-1 text-xs text-indigo-700">Las fechas no quedan ocupadas hasta que guardes la reserva.</p>
            </div>
          </div>
        )}

        {successMessage && (
          <div className="mb-6 bg-green-50 border border-green-200 rounded-md p-4">
            <p className="text-sm font-medium text-green-800">{successMessage}</p>
          </div>
        )}
        {errors.general && (
          <div className="mb-6 bg-red-50 border border-red-200 rounded-md p-4">
            <p className="text-sm font-medium text-red-800">{errors.general}</p>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-8">
          {/* Propiedad y fechas */}
          <div className="bg-white shadow rounded-lg">
            <div className="px-4 py-5 sm:p-6">
              <h3 className="text-lg font-medium text-gray-900 mb-6 flex items-center">
                <Calendar className="h-5 w-5 mr-2" />
                Datos de la reserva
              </h3>

              <div className="mb-6 relative">
                <label htmlFor="propertyId" className="block text-sm font-medium text-gray-700">Seleccionar Propiedad *</label>
                <div className="relative mt-1">
                  <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                    <Search className="h-4 w-4 text-gray-400" />
                  </div>
                  <input
                    type="text"
                    id="propertyId"
                    autoComplete="off"
                    value={showPropertyDropdown ? propertySearch : (selectedProperty?.name || '')}
                    onChange={(e) => setPropertySearch(e.target.value)}
                    onFocus={() => { setPropertySearch(''); setShowPropertyDropdown(true) }}
                    onBlur={() => setShowPropertyDropdown(false)}
                    className={`pl-9 ${inputClass('propertyId')}`}
                    placeholder="Buscar propiedad..."
                  />
                </div>

                {showPropertyDropdown && (
                  <ul className="absolute z-10 mt-1 w-full max-h-56 overflow-y-auto bg-white border border-gray-200 rounded-md shadow-lg">
                    {filteredProperties.length === 0 ? (
                      <li className="px-3 py-2 text-sm text-gray-500">No se encontraron propiedades.</li>
                    ) : (
                      filteredProperties.map(p => (
                        <li key={p.id}>
                          <button
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => selectProperty(p)}
                            className={`block w-full text-left px-3 py-2 text-sm hover:bg-indigo-50 ${
                              String(p.id) === data.propertyId ? 'bg-indigo-50 text-indigo-700 font-medium' : 'text-gray-700'
                            }`}
                          >
                            {p.name}
                          </button>
                        </li>
                      ))
                    )}
                  </ul>
                )}

                {errors.propertyId && <p className="mt-2 text-sm text-red-600">{errors.propertyId}</p>}
                {properties.length === 0 && (
                  <p className="mt-2 text-sm text-amber-600">No hay propiedades cargadas. <Link href="/units/new?category=alojamiento" className="underline">Crear una</Link>.</p>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                <div>
                  <label htmlFor="checkInDate" className="block text-sm font-medium text-gray-700">Fecha check-in *</label>
                  <input
                    type="date"
                    id="checkInDate"
                    name="checkInDate"
                    value={data.checkInDate}
                    // Al editar una reserva ya pasada se deja su fecha original como mínimo.
                    min={original?.checkInDate && original.checkInDate < today ? original.checkInDate : today}
                    onChange={handleChange}
                    className={`mt-1 ${inputClass('checkInDate')}`}
                  />
                  {errors.checkInDate && <p className="mt-2 text-sm text-red-600">{errors.checkInDate}</p>}
                </div>
                <div>
                  <label htmlFor="checkOutDate" className="block text-sm font-medium text-gray-700">Fecha check-out *</label>
                  <input
                    type="date"
                    id="checkOutDate"
                    name="checkOutDate"
                    value={data.checkOutDate}
                    min={data.checkInDate ? nextDay(data.checkInDate) : nextDay(today)}
                    onChange={handleChange}
                    className={`mt-1 ${inputClass('checkOutDate')}`}
                  />
                  {errors.checkOutDate ? (
                    <p className="mt-2 text-sm text-red-600">{errors.checkOutDate}</p>
                  ) : minNightsError ? (
                    <p className="mt-2 text-sm text-amber-700">{minNightsError}</p>
                  ) : null}
                </div>
                <div>
                  <span className="block text-sm font-medium text-gray-700">Huéspedes: {guests}</span>
                  <div className="mt-1 grid grid-cols-2 gap-2">
                    <label className="block text-xs text-gray-500">
                      Adultos
                      <input type="number" min="1" id="adults" name="adults" value={data.adults} onChange={handleChange}
                        className={`mt-0.5 ${inputClass('guests')}`} />
                    </label>
                    <label className="block text-xs text-gray-500">
                      Menores
                      <input type="number" min="0" id="minors" name="minors" value={data.minors} onChange={handleChange}
                        className={`mt-0.5 ${inputClass('guests')}`} />
                    </label>
                  </div>
                  {selectedProperty?.maxGuests && !errors.guests && (
                    <p className="mt-1 text-xs text-gray-500">Máximo de la propiedad: {selectedProperty.maxGuests}</p>
                  )}
                  {errors.guests && <p className="mt-2 text-sm text-red-600">{errors.guests}</p>}
                </div>
                {/* Horarios previstos: los cargados en la propiedad (no se piden en la reserva). */}
                {([
                  ['Horario check-in previsto', selectedProperty?.checkInFrom, selectedProperty?.checkInTo],
                  ['Horario check-out previsto', selectedProperty?.checkOutFrom, selectedProperty?.checkOutTo],
                ] as const).map(([label, from, to]) => (
                  <div key={label}>
                    <p className="block text-sm font-medium text-gray-700">{label}</p>
                    <p className="mt-1 py-2 text-sm text-gray-900">
                      {!selectedProperty
                        ? <span className="text-gray-400">Elegí una propiedad</span>
                        : <span className={from || to ? '' : 'text-gray-400'}>{scheduleText(from, to)}</span>}
                    </p>
                  </div>
                ))}
              </div>
              {overlaps.property.length > 0 && !errors.checkInDate && (
                <div className="mt-4 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
                  <p className="font-medium">La propiedad ya está reservada en esas fechas:</p>
                  <ul className="mt-1 list-disc pl-5">
                    {overlaps.property.map(r => <li key={r.id}>{describeOverlap(r)}</li>)}
                  </ul>
                </div>
              )}
              {overlaps.dni.length > 0 && !overlaps.property.length && !errors.checkInDate && (
                <div id="pendingDniBlock" className="mt-4 rounded-md border border-orange-200 bg-orange-50 p-3 text-sm text-orange-900">
                  <p className="font-medium">{PENDING_DNI_BLOCKED}</p>
                  <ul className="mt-1 list-disc pl-5">
                    {overlaps.dni.map(r => <li key={r.id}>{describeOverlap(r)}</li>)}
                  </ul>
                </div>
              )}
              {pendingOverlaps.length > 0 && data.status !== 'CANCELADA' && (
                <div className="mt-4 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
                  <p className="font-medium">
                    Hay {pendingOverlaps.length} reserva{pendingOverlaps.length === 1 ? '' : 's'} pendiente{pendingOverlaps.length === 1 ? '' : 's'} en esas fechas{data.cocheraEnabled ? ' (alojamiento o cochera)' : ''}
                    (las de seña no ocupan las noches: se puede reservar, con aviso al guardar):
                  </p>
                  <ul className="mt-1 list-disc pl-5">
                    {pendingOverlaps.map(r => <li key={r.id}>{describeOverlap(r)}</li>)}
                  </ul>
                  {data.status === 'CONFIRMADA' && (
                    <p className="mt-2 font-medium">Al guardar esta reserva como Confirmada, {pendingOverlaps.length === 1 ? 'esa pendiente se cancela' : 'esas pendientes se cancelan'}.</p>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Información del huésped */}
          <div className="bg-white shadow rounded-lg">
            <div className="px-4 py-5 sm:p-6">
              <h3 className="text-lg font-medium text-gray-900 mb-6 flex items-center">
                <User className="h-5 w-5 mr-2" />
                Información del Huésped
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                <div>
                  <label htmlFor="firstName" className="block text-sm font-medium text-gray-700">Nombre *</label>
                  <input type="text" id="firstName" name="firstName" value={data.firstName} onChange={handleChange} className={`mt-1 ${inputClass('firstName')}`} />
                  {errors.firstName && <p className="mt-2 text-sm text-red-600">{errors.firstName}</p>}
                </div>
                <div>
                  <label htmlFor="lastName" className="block text-sm font-medium text-gray-700">Apellido *</label>
                  <input type="text" id="lastName" name="lastName" value={data.lastName} onChange={handleChange} className={`mt-1 ${inputClass('lastName')}`} />
                  {errors.lastName && <p className="mt-2 text-sm text-red-600">{errors.lastName}</p>}
                </div>
                <div>
                  <label htmlFor="phone" className="block text-sm font-medium text-gray-700">Teléfono *</label>
                  <input type="tel" id="phone" name="phone" value={data.phone} onChange={handleChange} className={`mt-1 ${inputClass('phone')}`} />
                  {errors.phone && <p className="mt-2 text-sm text-red-600">{errors.phone}</p>}
                </div>
                <div>
                  <label htmlFor="docType" className="block text-sm font-medium text-gray-700">Tipo de Documento</label>
                  <select id="docType" name="docType" value={data.docType} onChange={handleChange} className={`mt-1 ${inputClass()}`}>
                    {DOC_TYPES.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                </div>
                <div>
                  <label htmlFor="dni" className="block text-sm font-medium text-gray-700">
                    DNI {!dniWaived && '*'}
                  </label>
                  <input
                    type="text"
                    id="dni"
                    name="dni"
                    value={data.dni}
                    onChange={handleChange}
                    disabled={dniWaived}
                    className={`mt-1 ${inputClass('dni')} disabled:bg-gray-100 disabled:cursor-not-allowed`}
                    placeholder={dniWaived ? 'No requerido (autorizado por admin)' : ''}
                  />
                  {errors.dni && <p className="mt-2 text-sm text-red-600">{errors.dni}</p>}
                  {canWaiveDni && (
                    <label className="mt-2 flex items-start text-sm text-gray-700">
                      <input
                        type="checkbox"
                        checked={data.dniException}
                        onChange={(e) => {
                          setData(prev => ({ ...prev, dniException: e.target.checked }))
                          if (e.target.checked) setErrors(prev => ({ ...prev, dni: '' }))
                        }}
                        className="h-4 w-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500 mr-2 mt-0.5"
                      />
                      No pedir DNI (autorización de admin)
                    </label>
                  )}
                </div>
                <div className="flex items-end">
                  <label className="inline-flex items-center px-4 py-2 border border-transparent shadow-sm text-sm font-medium rounded-md text-white bg-indigo-600 hover:bg-indigo-700 cursor-pointer w-full justify-center">
                    <Paperclip className="h-4 w-4 mr-2" />
                    + Agregar archivo
                    <input type="file" className="hidden" onChange={handleFile} />
                  </label>
                </div>
              </div>
              {hasAttachment && (
                <p className="mt-3 text-sm text-green-600">Archivo adjunto: {attachmentName}</p>
              )}
              <p className="mt-2 text-xs text-gray-500">Se puede crear la reserva sin archivo, pero el estado NO puede ser CONFIRMADO.</p>
            </div>
          </div>

          {/* Cochera: se asigna aparte (puede ser de otro edificio que el alojamiento). No interviene
              en Valor Reserva ni suma al total; se gestiona en su propio módulo. */}
          <div className="bg-white shadow rounded-lg">
            <div className="px-4 py-5 sm:p-6">
              <h3 className="text-lg font-medium text-gray-900 mb-1">Cochera</h3>
              <p className="mb-4 text-xs text-gray-500">Puede ser una cochera de cualquier edificio. No suma al Valor Reserva.</p>
                <div className="flex items-end gap-3">
                  <div className="flex items-center pb-2">
                    <button type="button" onClick={() => setData(prev => ({ ...prev, cocheraEnabled: !prev.cocheraEnabled }))}
                      className={`relative inline-flex h-6 w-11 flex-shrink-0 rounded-full border-2 border-transparent transition-colors ${data.cocheraEnabled ? 'bg-indigo-600' : 'bg-gray-200'}`}>
                      <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${data.cocheraEnabled ? 'translate-x-5' : 'translate-x-0'}`} />
                    </button>
                    <span className="ml-3 text-sm text-gray-700">Cochera</span>
                  </div>
                  {data.cocheraEnabled && (
                    <div className="flex-1">
                      <label htmlFor="cocheraId" className="block text-xs text-gray-500">Cochera</label>
                      <select id="cocheraId" name="cocheraId" value={data.cocheraId} onChange={handleChange} className={`mt-1 ${inputClass()}`}>
                        <option value="">Cocheras</option>
                        {cocheras.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                      </select>
                      {(errors.cocheraId || overlaps.cochera.length > 0 || overlaps.dniCochera.length > 0) && (
                        <p className="mt-2 text-sm text-red-600">
                          {errors.cocheraId || (overlaps.cochera.length
                            ? `Ya está reservada en esas fechas: ${overlaps.cochera.map(describeOverlap).join('; ')}`
                            : `Tiene una reserva pendiente de DNI en esas fechas: ${overlaps.dniCochera.map(describeOverlap).join('; ')}`)}
                        </p>
                      )}
                    </div>
                  )}
                </div>

              {data.cocheraEnabled && calc.cocheraValue > 0 && (
                <p className="mt-2 text-xs text-gray-500">
                  Valor de la cochera para la estadía: {fmt(disp.cocheraValue)} · se cobra aparte, no suma al total de la reserva.
                </p>
              )}
            </div>
          </div>

          {/* Valor Reserva (diseño V11). Usa la propiedad, fechas, huéspedes y noches cargados arriba;
              los importes del calendario, limpieza, servicio, mascotas y garantía no se editan acá. */}
          <div className="bg-white shadow rounded-lg">
            <div className="px-4 py-5 sm:p-6">
              <h3 className="text-lg font-medium text-gray-900 mb-6">Valor Reserva</h3>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
                <div>
                  <label htmlFor="currency" className="block text-sm font-medium text-gray-700">Tipo de moneda</label>
                  <select id="currency" name="currency" value={data.currency} onChange={handleChange}
                    disabled={data.channel === 'AIRBNB'}
                    className={`mt-1 ${inputClass()} disabled:bg-gray-100 disabled:cursor-not-allowed`}>
                    {!data.currency && <option value="">Elegí la moneda</option>}
                    {CURRENCY_OPTIONS.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                  {errors.currency && <p className="mt-2 text-sm text-red-600">{errors.currency}</p>}
                  {data.channel === 'AIRBNB' && (
                    data.currency === AIRBNB_CURRENCY ? (
                      <p className="mt-1 text-xs text-gray-500">Airbnb: Dólar Blue (venta), fijo.</p>
                    ) : (
                      <p className="mt-1 text-xs text-amber-700">
                        Reserva guardada en {getCurrencyName(data.currency)}. Airbnb usa Dólar Blue (venta).{' '}
                        <button type="button" className="underline" onClick={() => setData(prev => ({ ...prev, currency: AIRBNB_CURRENCY, senaManual: '' }))}>
                          Pasar a Dólar Blue
                        </button>
                      </p>
                    )
                  )}
                </div>
                <div>
                  <label htmlFor="channel" className="block text-sm font-medium text-gray-700">Canal de Reserva</label>
                  <select id="channel" name="channel" value={data.channel} onChange={handleChange} className={`mt-1 ${inputClass()}`}>
                    {!data.channel && <option value="">Elegí el canal</option>}
                    {CHANNELS.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                  {errors.channel && <p className="mt-2 text-sm text-red-600">{errors.channel}</p>}
                </div>
                {data.channel === 'BOOKING' && (
                  <div>
                    <label htmlFor="condition" className="block text-sm font-medium text-gray-700">Condición</label>
                    <select id="condition" name="condition" value={data.condition} onChange={handleChange} className={`mt-1 ${inputClass()}`}>
                      <option value="">Tipo</option>
                      {BOOKING_CONDITIONS.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </div>
                )}
                <ReadonlyField label="Cantidad de noches" value={String(calc.nights)} />
              </div>

              {/* Cambio de Depto: reserva original del huésped (se cancela al guardar). */}
              {data.channel === 'CAMBIO_DEPTO' && (
                <div className="mt-4 rounded-md border border-indigo-100 bg-indigo-50/50 p-4">
                  <label htmlFor="relocatedFrom" className="block text-sm font-medium text-gray-700">Reserva original *</label>
                  <div className="mt-1">
                    <SearchSelect
                      value={data.relocatedFrom}
                      onChange={chooseRelocation}
                      groups={relocationGroups}
                      emptyLabel="Elegí la reserva de la que viene el huésped"
                      emptySelectable={false}
                      searchPlaceholder="Buscar por nombre, apellido, DNI o número de reserva…"
                      disabled={relocationLocked}
                      textClass="text-sm"
                      buttonProps={{ id: 'relocatedFrom' }}
                      className={`${inputClass('relocatedFrom')} border bg-white px-3 py-2 disabled:bg-gray-100 disabled:cursor-not-allowed`}
                    />
                  </div>
                  {errors.relocatedFrom ? (
                    <p className="mt-2 text-sm text-red-600">{errors.relocatedFrom}</p>
                  ) : withoutPrevious ? (
                    <p className="mt-1 text-xs text-gray-500">
                      Sin reserva anterior: la reserva de la que viene el huésped no está cargada en el sistema.
                      Completá los datos del huésped y lo recibido; no se cancela ninguna reserva. El precio se calcula como Directa.
                    </p>
                  ) : relocationLocked ? (
                    <p className="mt-1 text-xs text-gray-500">Reubicación ya registrada: la reserva original quedó cancelada.</p>
                  ) : relocationOriginal ? (
                    <p className="mt-1 text-xs text-gray-500">
                      Al guardar, la reserva original se cancela con una nota de reubicación y libera sus fechas.
                      Se copiaron los datos del huésped, la estadía y lo recibido
                      ({formatAmount(bookingDisplay(relocationOriginal, liveRate), bookingDisplay(relocationOriginal, liveRate).recibida)}). El precio se calcula como Directa.
                    </p>
                  ) : (
                    <p className="mt-1 text-xs text-gray-500">Reubicación de un huésped a otro departamento. El precio se calcula como Directa.</p>
                  )}
                </div>
              )}

              {/* Cotización de la moneda elegida (la que queda registrada en la reserva). */}
              <p className="mt-2 text-xs text-gray-500">
                {pesos
                  ? displayRate
                    ? <>Pesos con la cotización <b className="text-gray-700">USD 1 = ARS {formatRate(displayRate)}</b>
                        {useQuoted ? ` (${handoff!.rateBasis ?? 'cotización'} del ${quoteDate(handoff!.quotedAt)})`
                          : rateInfo && currentRate ? ` (${rateBasis(rateInfo)}, de hoy)` : ' (de la cotización)'}.
                        {' '}La reserva se guarda en dólares: si cambia el dólar, cambia el valor en pesos.</>
                    : 'Falta la cotización del dólar para mostrar los importes en pesos.'
                  : currencyRate
                    ? <>Cotización: <b className="text-gray-700">USD 1 = ARS {formatRate(currencyRate.rate)}</b>
                        {currencyRate.basis ? ` · ${currencyRate.basis}` : ''}
                        {original && original.currency === data.currency ? ' · registrada en la reserva' : ''}. Importes en dólares.</>
                    : original && original.currency === data.currency
                      ? 'Importes en dólares. La reserva no tiene cotización registrada.'
                      : 'Importes en dólares. Sin cotización disponible.'}
              </p>

              {/* Importe manual (sólo Admin, Directa y Cambio de Depto). */}
              {manualChannel && adminUser && (
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <button type="button" id="manualButton" onClick={toggleManual}
                    className="rounded-md border border-indigo-600 bg-white px-4 py-2 text-sm font-medium text-indigo-700 hover:bg-indigo-50">
                    {importeModo === 'MANUAL' ? 'Volver al cálculo automático' : 'Ingresar manualmente'}
                  </button>
                  <span className="text-xs text-gray-500">Disponible únicamente para Admin. Permite ingresar el importe bruto total, sin garantía.</span>
                </div>
              )}
              {/* Importe manual o informado por Booking / Airbnb: el valor noches sale de acá. */}
              {customAmount && (
                <div className="mt-4 rounded-md border border-indigo-100 bg-indigo-50/50 p-4 md:max-w-xl">
                  <label htmlFor="importe" className="block text-sm font-medium text-gray-700">
                    {importeModo === 'MANUAL' ? 'Importe bruto total manual' : `Importe total informado por ${channelName}`}
                    {' '}({disp.rate ? 'ARS' : 'US$'})
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    id="importe"
                    name="importe"
                    value={importeText ?? (calc.importe != null ? shownOf(calc.importe) : '')}
                    readOnly={!canEditImporte}
                    onChange={e => {
                      const value = e.target.value
                      // Se escribe en la moneda de la reserva; se guarda en USD (pesos ÷ cotización).
                      const typed = value.trim() === '' ? NaN : Number(value)
                      const usd = Number.isNaN(typed) ? NaN : disp.rate ? typed / disp.rate : typed
                      setImporteText(value)
                      setData(prev => ({ ...prev, importe: usd, senaManual: '' }))
                      setErrors(prev => ({ ...prev, importe: '' }))
                    }}
                    onBlur={() => setImporteText(null)}
                    className={`mt-1 ${inputClass('importe')} ${canEditImporte ? '' : 'bg-gray-100 cursor-not-allowed'}`}
                  />
                  {errors.importe ? (
                    <p className="mt-2 text-sm text-red-600">{errors.importe}</p>
                  ) : (
                    <p className="mt-1 text-xs text-gray-500">
                      {importeModo === 'MANUAL'
                        ? canEditImporte
                          ? 'Incluye limpieza, servicio y mascotas; excluye garantía.'
                          : 'Importe cargado por un Admin: sólo un Admin puede cambiarlo.'
                        : `Ingresar el importe bruto, sin garantía. ${calc.petsIncluded ? 'Las mascotas están incluidas.' : 'El extra de mascotas se suma al total a pagar.'}`}
                      {canEditImporte && data.importe === null && calc.autoBruto != null ? ' Precargado con el cálculo automático.' : ''}
                      {calc.extras > 0 ? ' Los extras del desglose se suman aparte.' : ''}
                    </p>
                  )}
                </div>
              )}

              {!customAmount && priceChanged && currentLines && (
                <fieldset className="mt-6 rounded-md border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                  <legend className="px-1 font-medium">El precio cambió desde la cotización. Elegí cuál aplicar:</legend>
                  <label className="mt-1 flex items-start gap-2">
                    <input type="radio" name="priceChoice" checked={priceChoice === 'quoted'} onChange={() => setPriceChoice('quoted')}
                      className="mt-0.5 h-4 w-4 border-gray-300 text-indigo-600 focus:ring-indigo-500" />
                    <span>
                      <b>Cotizado</b> ({quoteDate(handoff!.quotedAt)}): USD {money(handoff!.usd.total)}
                      {pesos && handoff!.usdArs ? ` · $${money(Math.round(handoff!.usd.total * handoff!.usdArs))} (${rateText(handoff!.usdArs)})` : ''}
                    </span>
                  </label>
                  <label className="mt-2 flex items-start gap-2">
                    <input type="radio" name="priceChoice" checked={priceChoice === 'current'} onChange={() => setPriceChoice('current')}
                      className="mt-0.5 h-4 w-4 border-gray-300 text-indigo-600 focus:ring-indigo-500" />
                    <span>
                      <b>Actual</b>: USD {money(currentLines.total)}
                      {pesos && liveRate ? ` · $${money(Math.round(currentLines.total * liveRate))} (${rateText(liveRate)})` : ''}
                    </span>
                  </label>
                </fieldset>
              )}

              <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mt-6 border-t border-gray-100 pt-6">
                <div>
                  <label htmlFor="valorNoches" className="block text-sm font-medium text-gray-700">
                    Valor noches{' '}
                    <span className="ml-1 rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700">
                      {importeModo === 'MANUAL' ? 'Manual · Admin' : importeModo === 'PLATAFORMA' ? channelName
                        : keepOriginal ? 'De la reserva' : useQuoted ? 'Cotización' : 'Automático'}
                    </span>
                  </label>
                  <input
                    type="text"
                    id="valorNoches"
                    readOnly
                    value={fmt(disp.valorNoches)}
                    className={`mt-1 ${inputClass('valorNoches')} bg-gray-50 cursor-default`}
                  />
                  {errors.valorNoches ? (
                    <p className="mt-2 text-sm text-red-600">{errors.valorNoches}</p>
                  ) : customAmount ? (
                    <p className="mt-1 text-xs text-gray-500">
                      Recalculado a partir del importe {importeModo === 'MANUAL' ? 'manual' : 'de la plataforma'}: importe − limpieza − servicio
                      {calc.petsIncluded && calc.mascotasValue > 0 ? ' − mascotas' : ''}.
                    </p>
                  ) : keepOriginal ? (
                    <p className="mt-1 text-xs text-gray-500">Importes con los que se hizo la reserva. En dólares; se recalculan si cambiás la propiedad, las fechas o las mascotas.</p>
                  ) : useQuoted ? (
                    <p className="mt-1 text-xs text-gray-500">Precio de la cotización (tarifas del calendario en USD, con los planes de tarifa).</p>
                  ) : (
                    <p className="mt-1 text-xs text-gray-500">
                      Suma automática del precio de cada noche en el calendario (USD)
                      {calc.nights > 0 && ` (${calc.nights} noche${calc.nights === 1 ? '' : 's'})`}, con los planes de tarifa aplicados.
                    </p>
                  )}
                  {!keepOriginal && !customAmount && currentQuote && currentQuote.planEffects.length > 0 && (
                    <p className="mt-1 text-xs text-indigo-700">Planes de tarifa: {currentQuote.planEffects.join(' · ')}</p>
                  )}
                  {!keepOriginal && priceIssue && !errors.valorNoches && (
                    <p className="mt-1 text-xs text-amber-600">
                      {priceIssue}.{' '}
                      {currentQuote?.missingRates.length ? <Link href="/rates/calendar" className="underline">Cargar precios</Link> : null}
                    </p>
                  )}
                  {!keepOriginal && closedNights.length > 0 && (
                    <p className="mt-1 text-xs text-amber-600">
                      Atención: el calendario tiene cerradas estas noches: {closedNights.map(d => shortDate(d)).join(', ')}.
                    </p>
                  )}
                </div>

                <div>
                  <label htmlFor="descuento" className="block text-sm font-medium text-gray-700">Descuento adicional (%)</label>
                  <input type="number" min="0" max="100" step="0.1" id="descuento" name="descuento" value={data.descuento} onChange={handleChange}
                    className={`mt-1 ${inputClass('descuento')}`} placeholder="0" />
                  {errors.descuento
                    ? <p className="mt-2 text-sm text-red-600">{errors.descuento}</p>
                    : <p className="mt-1 text-xs text-gray-500">Aplicado exclusivamente sobre el valor de las noches, sin limpieza, servicio, mascotas ni garantía.</p>}
                </div>

                {/* Mascotas: sólo si la propiedad las acepta, hasta su máximo (el valor sale de Categorías). */}
                <div>
                  <div className="flex items-center">
                    <button
                      type="button"
                      disabled={!!selectedProperty && !acceptsPets && !data.mascotasEnabled}
                      onClick={() => {
                        setData(prev => ({ ...prev, mascotasEnabled: !prev.mascotasEnabled }))
                        setErrors(prev => ({ ...prev, mascotasQty: '' }))
                      }}
                      className={`relative inline-flex h-6 w-11 flex-shrink-0 rounded-full border-2 border-transparent transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${data.mascotasEnabled ? 'bg-indigo-600' : 'bg-gray-200'}`}>
                      <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${data.mascotasEnabled ? 'translate-x-5' : 'translate-x-0'}`} />
                    </button>
                    <span className="ml-3 text-sm font-medium text-gray-700">Mascotas</span>
                  </div>
                  {data.mascotasEnabled && (
                    <div className="mt-2 grid grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="mascotasQty" className="block text-xs text-gray-500">Cantidad</label>
                        <input
                          type="number"
                          min="1"
                          max={maxPets || undefined}
                          id="mascotasQty"
                          name="mascotasQty"
                          value={data.mascotasQty}
                          onChange={handleChange}
                          className={`mt-1 ${inputClass('mascotasQty')}`}
                        />
                      </div>
                      <div>
                        <p className="block text-xs text-gray-500">Valor por mascota</p>
                        <div className="mt-1 block w-full rounded-md border border-gray-200 bg-gray-50 px-3 py-2 sm:text-sm text-gray-900">
                          {petsQty > 0 && baseAmounts ? fmt(disp.rate ? Math.round(disp.mascotasValue / petsQty) : r2(disp.mascotasValue / petsQty)) : '—'}
                        </div>
                      </div>
                    </div>
                  )}
                  {errors.mascotasQty ? (
                    <p className="mt-2 text-sm text-red-600">{errors.mascotasQty}</p>
                  ) : selectedProperty && !acceptsPets ? (
                    <p className="mt-1 text-xs text-gray-500">La propiedad no acepta mascotas.</p>
                  ) : data.mascotasEnabled ? (
                    <p className="mt-1 text-xs text-gray-500">
                      {maxPets > 0 ? `Máximo: ${maxPets} · ` : ''}
                      {!calc.petsIncluded ? `Se suma al total a pagar, fuera del importe de ${channelName}.`
                        : importeModo === 'PLATAFORMA' ? `Incluido en el importe de ${channelName}.` : 'Incluido en la reserva.'}
                    </p>
                  ) : maxPets > 0 ? (
                    <p className="mt-1 text-xs text-gray-500">Máximo de la propiedad: {maxPets}</p>
                  ) : null}
                </div>
              </div>

              {/* Desglose de la reserva */}
              <div className="mt-6 border-t border-gray-100 pt-6">
                <h4 className="text-base font-semibold text-gray-900">Desglose de la reserva</h4>
                <dl className="mt-2 max-w-3xl text-sm">
                  {([
                    [calc.descuentoAmount > 0 ? `Valor noches (descuento ${calc.descuentoPct.toLocaleString('es-AR')}%)` : 'Valor noches', disp.nochesNetas, false],
                    ...(disp.limpiezaValue != null && disp.servicioValue != null
                      ? [['Limpieza', disp.limpiezaValue, false], ['Servicio check-in/out', disp.servicioValue, false]]
                      : [['Limpieza y servicio', disp.cargos, false]]),
                    EXTRAS_ROW,
                    ...(disp.mascotasIncluidas > 0 ? [['Mascotas (incluidas)', disp.mascotasIncluidas, false]] : []),
                    [`Total BRUTO (antes del descuento)${importeModo === 'PLATAFORMA' ? ` · ${channelName}` : importeModo === 'MANUAL' ? ' · manual' : ''}`, disp.bruto, true],
                    [`Descuento ya aplicado a noches (${calc.descuentoPct.toLocaleString('es-AR')}%)`, -disp.descuento, false],
                    ['Total NETO (con descuento)', disp.neto, true],
                    ...(disp.mascotasExtra > 0 ? [[`Extra mascotas (${channelName})`, disp.mascotasExtra, false]] : []),
                    ['Total a pagar', disp.pagar, true],
                  ] as [string, number, boolean][]).map(([label, value, strong]) => label === EXTRAS_ROW[0] ? (
                    // Extras manuales: importe, moneda (ARS / USD) y descripción (obligatoria con
                    // importe); a la derecha, su equivalente en la moneda de la reserva.
                    <div key={label} id="extrasRow" className="flex flex-wrap items-start gap-x-4 gap-y-2 border-b border-gray-100 py-2 text-gray-700">
                      <dt className="pt-6">Extras</dt>
                      <dd className="flex min-w-0 flex-1 flex-wrap items-start gap-2">
                        <div className="w-28">
                          <label htmlFor="extrasMonto" className="block text-xs text-gray-500">Importe</label>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            id="extrasMonto"
                            name="extrasMonto"
                            value={data.extrasMonto}
                            onChange={(e) => {
                              const value = e.target.value
                              // Al cargar un importe, la moneda queda fija (no sigue a la de la reserva).
                              setData(prev => ({ ...prev, extrasMonto: value, extrasMoneda: prev.extrasMoneda ?? monedaOf(prev.currency) }))
                              setErrors(prev => ({ ...prev, extrasMonto: '', extrasDescripcion: '' }))
                            }}
                            onFocus={e => e.target.select()}
                            placeholder="0"
                            className={`mt-1 ${inputClass('extrasMonto')}`}
                          />
                        </div>
                        <div className="w-24">
                          <label htmlFor="extrasMoneda" className="block text-xs text-gray-500">Moneda</label>
                          <select
                            id="extrasMoneda"
                            value={calc.extrasMoneda}
                            onChange={(e) => {
                              const value = e.target.value as SenaMoneda
                              setData(prev => ({ ...prev, extrasMoneda: value }))
                              setErrors(prev => ({ ...prev, extrasMonto: '' }))
                            }}
                            className={`mt-1 ${inputClass()}`}
                          >
                            <option value="ARS">ARS</option>
                            <option value="USD">USD</option>
                          </select>
                        </div>
                        <div className="min-w-[12rem] flex-1">
                          <label htmlFor="extrasDescripcion" className="block text-xs text-gray-500">
                            Descripción{calc.extrasValido && calc.extrasIngresado > 0 ? ' *' : ''}
                          </label>
                          <input
                            type="text"
                            id="extrasDescripcion"
                            name="extrasDescripcion"
                            value={data.extrasDescripcion}
                            onChange={(e) => {
                              const value = e.target.value
                              setData(prev => ({ ...prev, extrasDescripcion: value }))
                              setErrors(prev => ({ ...prev, extrasDescripcion: '' }))
                            }}
                            maxLength={200}
                            placeholder="Ej.: Ingreso fuera de horario"
                            className={`mt-1 ${inputClass('extrasDescripcion')}`}
                          />
                        </div>
                        {(errors.extrasMonto || errors.extrasDescripcion || !calc.extrasValido) && (
                          <p id="extrasError" className="basis-full text-sm text-red-600">
                            {errors.extrasMonto || errors.extrasDescripcion ||
                              (Number.isFinite(calc.extrasIngresado) ? 'El importe del extra no puede ser negativo' : 'Ingresá un importe válido')}
                          </p>
                        )}
                        {!errors.extrasMonto && calc.extrasSinCotizacion && calc.extrasIngresado > 0 && (
                          <p className="basis-full text-xs text-amber-700">Falta la cotización para convertir el extra a dólares.</p>
                        )}
                        {calc.extras > 0 && !calc.extrasSinCotizacion && (calc.extrasMoneda === 'ARS' || disp.rate) && (
                          <p id="extrasCotizacion" className="basis-full text-xs text-gray-500">
                            {calc.extrasMoneda === 'ARS'
                              ? <>Equivale a US${money(r2(calc.extras))} · cotización USD 1 = ARS {formatRate(calc.extrasRate ?? 0)}{calc.extrasBasis ? ` (${calc.extrasBasis})` : ''}
                                  {calc.extrasKept ? ', registrada al cargar el extra' : ''}.
                                  {disp.rate ? ` En pesos se muestra con la cotización de hoy.` : ''}</>
                              : <>Equivale a {fmt(disp.extras)} con la cotización de hoy (USD 1 = ARS {formatRate(disp.rate ?? 0)}).</>}
                          </p>
                        )}
                      </dd>
                      <dd id="extrasEquivalente" className="ml-auto whitespace-nowrap pt-6">{fmt(disp.extras)}</dd>
                    </div>
                  ) : (
                    <div key={label} className={`flex justify-between gap-4 border-b border-gray-100 py-2 ${strong ? 'font-semibold text-gray-900' : 'text-gray-700'}`}>
                      <dt>{label}</dt>
                      <dd className="whitespace-nowrap">{fmt(value)}</dd>
                    </div>
                  ))}
                </dl>
              </div>

              {/* Total a pagar y garantía */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mt-6 border-t border-gray-100 pt-6">
                <div className="rounded-lg border border-indigo-100 bg-indigo-50 p-4">
                  <p className="text-sm text-gray-600">Total a pagar por el huésped</p>
                  <p id="totalPagarShown" className="mt-1 text-3xl font-bold text-indigo-700">{fmt(disp.pagar)}</p>
                  {disp.rate ? (
                    calc.totalPagar > 0 && (
                      <p className="mt-1 text-sm text-gray-600">
                        Base US${money(r2(calc.totalPagar))} · en pesos con la cotización de hoy (${formatRate(disp.rate)}): cambia con el dólar.
                      </p>
                    )
                  ) : currencyRate && calc.totalPagar > 0 && (
                    <p className="mt-1 text-sm text-gray-600">Equivalente ARS ${Math.round(calc.totalPagar * currencyRate.rate).toLocaleString('es-AR')}</p>
                  )}
                </div>
                <ReadonlyField
                  label="Garantía reembolsable"
                  value={fmt(disp.garantia)}
                  hint="Aparte: no suma al total."
                />
              </div>

              {/* Seña (Airbnb no lleva seña: el cobro lo gestiona Airbnb). */}
              {isAirbnb ? (
                <div id="airbnbSinSena" className="mt-6 border-t border-gray-100 pt-6 text-sm text-gray-700">
                  <p className="font-medium text-gray-900">Seña</p>
                  <p className="mt-1">Airbnb: sin seña. El cobro lo gestiona Airbnb; no se pide seña ni comprobante de pago para confirmar.</p>
                  {calc.recibido > 0 && (
                    <p className="mt-1 text-xs text-gray-500">Seña recibida registrada antes: {fmt(disp.recibida)} (se conserva).</p>
                  )}
                  {errors.senaRecibida && <p className="mt-2 text-sm text-red-600">{errors.senaRecibida}</p>}
                </div>
              ) : (
              <div className="grid grid-cols-1 md:grid-cols-4 gap-6 mt-6 border-t border-gray-100 pt-6">
                <div>
                  <label htmlFor="senaPct" className="block text-sm font-medium text-gray-700">
                    Seña {!senaWaived && '*'}
                  </label>
                  <select
                    id="senaPct"
                    name="senaPct"
                    value={data.senaPct}
                    onChange={handleChange}
                    disabled={senaWaived}
                    className={`mt-1 ${inputClass('senaPct')} disabled:bg-gray-100 disabled:cursor-not-allowed`}
                  >
                    {!SENA_OPTIONS.map(String).includes(String(data.senaPct)) && <option value={data.senaPct}>Elegí el %</option>}
                    {SENA_OPTIONS.map(s => <option key={s} value={s}>{s}%</option>)}
                  </select>
                  {errors.senaPct && <p className="mt-2 text-sm text-red-600">{errors.senaPct}</p>}
                  <label className={`mt-2 flex items-start text-sm ${senaWaiverAllowed ? 'text-gray-700' : 'text-gray-400'}`}
                    title={senaWaiverAllowed ? undefined : 'Sólo un Admin puede autorizar una reserva sin seña (salvo Airbnb).'}>
                    <input
                      type="checkbox"
                      id="senaException"
                      checked={senaWaived}
                      disabled={!senaWaiverAllowed}
                      onChange={(e) => {
                        const checked = e.target.checked
                        setData(prev => ({ ...prev, senaException: checked, senaManual: '' }))
                        if (checked) setErrors(prev => ({ ...prev, senaPct: '', senaValue: '' }))
                      }}
                      className="h-4 w-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500 mr-2 mt-0.5 disabled:cursor-not-allowed"
                    />
                    Sin seña (requiere autorización de admin)
                  </label>
                  {senaWaived && !senaWaiverAllowed && (
                    <p className="mt-1 text-xs text-gray-500">Autorizado por un Admin: sólo un Admin puede cambiarlo.</p>
                  )}
                </div>
                <div>
                  <ReadonlyField
                    label={`Valor de la seña (${currencySymbol})`}
                    value={fmt(disp.senaValue)}
                    hint={senaWaived ? 'Sin seña: no se exige seña. Lo ya recibido se conserva.'
                      : calc.senaManualActive ? 'Importe registrado en la reserva. Cambiando el % se vuelve a calcular.'
                        : 'Redondeado hacia arriba.'}
                  />
                  {errors.senaValue && <p className="mt-2 text-sm text-red-600">{errors.senaValue}</p>}
                </div>
                <div>
                  <label htmlFor="senaRecibida" className="block text-sm font-medium text-gray-700">
                    Seña recibida ({data.senaRecibidaMoneda === 'ARS' ? '$' : 'US$'})
                  </label>
                  <div className="mt-1 flex items-stretch gap-2">
                    {/* La seña casi siempre se recibe en pesos (por defecto); a veces en dólares. */}
                    <div id="senaRecibidaMoneda" role="group" aria-label="Moneda de la seña recibida"
                      className="inline-flex shrink-0 overflow-hidden rounded-md border border-gray-300 text-sm font-medium">
                      {([['ARS', '$', 'Pesos'], ['USD', 'US$', 'Dólares']] as const).map(([m, label, title]) => (
                        <button
                          key={m}
                          type="button"
                          data-moneda={m}
                          title={`Seña recibida en ${title.toLowerCase()}`}
                          aria-pressed={data.senaRecibidaMoneda === m}
                          onClick={() => {
                            setData(prev => ({ ...prev, senaRecibidaMoneda: m }))
                            setErrors(prev => ({ ...prev, senaRecibida: '' }))
                          }}
                          className={`px-2.5 ${data.senaRecibidaMoneda === m ? 'bg-indigo-600 text-white' : 'bg-white text-gray-700 hover:bg-gray-50'}`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      id="senaRecibida"
                      name="senaRecibida"
                      value={data.senaRecibida}
                      onChange={handleChange}
                      onFocus={e => e.target.select()}
                      onBlur={() => { if (data.senaRecibida.trim() === '') setData(prev => ({ ...prev, senaRecibida: '0' })) }}
                      placeholder="0"
                      className={`min-w-0 flex-1 ${inputClass('senaRecibida')}`}
                    />
                  </div>
                  {errors.senaRecibida
                    ? <p className="mt-2 text-sm text-red-600">{errors.senaRecibida}</p>
                    : calc.recibidoSinCotizacion && calc.recibidoIngresado > 0
                      ? <p className="mt-1 text-xs text-amber-700">Falta la cotización de la reserva para convertir la seña.</p>
                    : data.senaRecibidaMoneda !== monedaOf(data.currency) && calc.recibidoIngresado > 0
                      ? (
                        <p id="senaRecibidaEquivalente" className="mt-1 text-xs text-gray-500">
                          Equivale a US${money(r2(calc.recibido))}{calc.recibidoRate && calc.recibidoRate !== 1 ? ` (cotización $${formatRate(calc.recibidoRate)})` : ''}
                          {disp.rate ? ` = ${fmt(disp.recibida)} hoy` : ''}.
                        </p>
                      )
                      : <p className="mt-1 text-xs text-gray-500">Dinero efectivamente recibido.</p>}
                </div>
                <ReadonlyField label="Restante" value={fmt(disp.restante)} hint="Total a pagar − seña recibida." />
              </div>
              )}

              {/* Estado de la reserva */}
              <div className="mt-6 border-t border-gray-100 pt-6">
                <h4 className="mb-4 text-base font-semibold text-gray-900">Estado de la reserva</h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div>
                  <label htmlFor="status" className="block text-sm font-medium text-gray-700">Estado de la reserva</label>
                  <select
                    id="status"
                    name="status"
                    value={data.status === 'PENDIENTE' ? `PENDIENTE_${data.pendienteDe}` : data.status}
                    onChange={e => {
                      const v = e.target.value
                      setData(prev => ({
                        ...prev,
                        status: v.startsWith('PENDIENTE') ? 'PENDIENTE' : v,
                        pendienteDe: v === 'PENDIENTE_DNI' ? 'DNI' : v === 'PENDIENTE_SENA' ? 'SENA' : prev.pendienteDe,
                      }))
                      setErrors(prev => ({ ...prev, status: '' }))
                    }}
                    className={`mt-1 ${inputClass('status')}`}
                  >
                    {BOOKING_STATUS_OPTIONS.map(s => (
                      <option key={s.id} value={s.id} disabled={s.id === 'CONFIRMADA' && !confirmAllowed}>
                        {s.name}{s.id === 'CONFIRMADA' && !confirmAllowed ? ` (falta ${docsMissing.length === 2 ? 'DNI y comprobante' : docsMissing[0] === 'DNI' ? 'DNI' : 'comprobante'})` : ''}
                      </option>
                    ))}
                  </select>
                  {errors.status && <p className="mt-2 text-sm text-red-600">{errors.status}</p>}
                  {/* Requisitos: nunca se confirma sola; Reservas elige Confirmada cuando están los dos. */}
                  {!errors.status && data.status !== 'CONFIRMADA' && data.status !== 'CANCELADA' && (
                    <p id="statusHint" className="mt-1 text-xs text-gray-500">
                      {docsMissing.length
                        ? <>Para confirmar falta {missingDocumentsText(docsMissing)}.
                            {data.status === 'PENDIENTE' && data.pendienteDe !== suggestedPending && (
                              <> Corresponde{' '}
                                <button type="button" className="underline text-indigo-700"
                                  onClick={() => setData(prev => ({ ...prev, pendienteDe: suggestedPending }))}>
                                  {suggestedPending === 'SENA' ? 'Pendiente de seña' : 'Pendiente de DNI'}
                                </button>.
                              </>
                            )}</>
                        : isAirbnb ? 'Ya está el DNI (Airbnb no pide comprobante de pago): podés elegir Confirmada (no se confirma sola).'
                          : 'Ya están el DNI y el comprobante: podés elegir Confirmada (no se confirma sola).'}
                    </p>
                  )}
                  {data.status === 'PENDIENTE' && (
                    <div className="mt-3">
                      <label htmlFor="pendingExpiresAt" className="block text-xs text-gray-500">Vence</label>
                      <input
                        type="datetime-local"
                        id="pendingExpiresAt"
                        name="pendingExpiresAt"
                        step={900}
                        min={localDateTime(new Date())}
                        value={data.pendingExpiresAt}
                        onChange={handleChange}
                        disabled={data.pendingNoExpiry}
                        className={`mt-0.5 ${inputClass('pendingExpiresAt')} disabled:bg-gray-100 disabled:cursor-not-allowed`}
                      />
                      <label className="mt-2 flex items-center text-sm text-gray-700">
                        <input
                          type="checkbox"
                          checked={data.pendingNoExpiry}
                          onChange={e => {
                            setData(prev => ({ ...prev, pendingNoExpiry: e.target.checked }))
                            setErrors(prev => ({ ...prev, pendingExpiresAt: '' }))
                          }}
                          className="h-4 w-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500 mr-2"
                        />
                        Sin vencimiento
                      </label>
                      {errors.pendingExpiresAt && <p className="mt-2 text-sm text-red-600">{errors.pendingExpiresAt}</p>}
                      {!errors.pendingExpiresAt && data.pendingExpiresAt && !data.pendingNoExpiry && (
                        <p className="mt-1 text-xs text-gray-500">La pendiente vence el {formatExpiry(data.pendingExpiresAt)} hs.</p>
                      )}
                    </div>
                  )}
                  {data.status === 'CONFIRMADA' && (
                    <p className="mt-2 text-xs text-gray-500">Al guardar se vuelve a verificar la disponibilidad.</p>
                  )}
                  {!hasAttachment && canWaiveDni && !dniWaived && (
                    <p className="mt-2 text-xs text-gray-500">
                      Para confirmar sin archivo, marcá &quot;No pedir DNI&quot; en Información del Huésped.
                    </p>
                  )}
                </div>
                  <div>
                    <p className="block text-sm font-medium text-gray-700">Documentación requerida</p>
                    <dl className="mt-1 text-sm">
                      {([
                        ['DNI del titular', dniWaived ? 'No se pide (autorizado)' : hasAttachment ? 'Cargado' : 'Pendiente', dniWaived || hasAttachment],
                        ['Comprobante de pago', hasPaymentProof ? 'Cargado' : isAirbnb ? 'No se pide (Airbnb)' : 'Pendiente', hasPaymentProof || isAirbnb],
                      ] as const).map(([label, value, ok]) => (
                        <div key={label} className="flex justify-between gap-4 border-b border-gray-100 py-2">
                          <dt className="text-gray-700">{label}</dt>
                          <dd className={`font-semibold ${ok ? 'text-green-700' : 'text-amber-700'}`}>{value}</dd>
                        </div>
                      ))}
                    </dl>
                    <p className="mt-1 text-xs text-gray-500">
                      Los archivos se cargan en la documentación de esta misma reserva: el DNI en Información del huésped y el comprobante en Comprobante de pago.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Comprobante de pago / Observaciones */}
          <div className="bg-white shadow rounded-lg">
            <div className="px-4 py-5 sm:p-6">
              <div className="flex items-center justify-between">
                <label className="block text-sm font-medium text-gray-700">
                  Comprobante de pago{isAirbnb && <span className="ml-1 font-normal text-gray-500">(opcional en Airbnb)</span>}
                </label>
                <label className="inline-flex items-center px-4 py-2 border border-transparent shadow-sm text-sm font-medium rounded-md text-white bg-indigo-600 hover:bg-indigo-700 cursor-pointer">
                  <Paperclip className="h-4 w-4 mr-2" />
                  + Agregar archivo
                  <input type="file" className="hidden" onChange={handlePaymentProofFile} />
                </label>
              </div>
              {hasPaymentProof && (
                <p className="mt-3 text-sm text-green-600">Archivo adjunto: {paymentProofName}</p>
              )}

              <div className="flex items-center justify-between mt-6">
                <label className="block text-sm font-medium text-gray-700">Video</label>
                <label
                  className={`inline-flex items-center px-4 py-2 border border-transparent shadow-sm text-sm font-medium rounded-md text-white bg-indigo-600 hover:bg-indigo-700 ${
                    videoProgress !== null ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
                  }`}
                >
                  <VideoIcon className="h-4 w-4 mr-2" />
                  {hasVideo ? 'Cambiar video' : '+ Agregar video'}
                  <input
                    type="file"
                    accept="video/*"
                    className="hidden"
                    disabled={videoProgress !== null}
                    onChange={handleVideoFile}
                  />
                </label>
              </div>
              {videoProgress !== null && (
                <div className="mt-3">
                  <div className="flex justify-between text-xs text-gray-600 mb-1">
                    <span>Subiendo video...</span>
                    <span>{videoProgress}%</span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-gray-200 overflow-hidden">
                    <div className="h-full bg-indigo-600 transition-all" style={{ width: `${videoProgress}%` }} />
                  </div>
                </div>
              )}
              {hasVideo && videoProgress === null && (
                <div className="mt-3">
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-sm text-green-600 truncate">Video adjunto: {videoName}</p>
                    <button type="button" onClick={removeVideo} className="inline-flex items-center text-sm text-red-600 hover:text-red-800 shrink-0">
                      <Trash2 className="h-4 w-4 mr-1" /> Quitar
                    </button>
                  </div>
                  {videoUrl ? (
                    <video src={videoUrl} controls preload="metadata" className="mt-2 w-full max-h-80 rounded-md bg-black" />
                  ) : (
                    <p className="mt-1 text-xs text-amber-600">
                      Este video se cargó antes de que el sistema guardara videos: solo quedó el nombre. Volvé a subirlo para guardarlo.
                    </p>
                  )}
                </div>
              )}
              <p className="mt-1 text-xs text-gray-500">El video se guarda en el sistema (máximo {MAX_VIDEO_MB} MB).</p>

              <div className="mt-6">
                <label htmlFor="observaciones" className="block text-sm font-medium text-gray-700">Observaciones / Notas</label>
                <textarea id="observaciones" name="observaciones" rows={4} value={data.observaciones} onChange={handleChange} className={`mt-1 ${inputClass()}`} />
              </div>
            </div>
          </div>

          {/* Botones */}
          <div className="flex justify-end space-x-3">
            <Link href={backHref} className="inline-flex items-center px-6 py-3 border border-transparent text-base font-medium rounded-md shadow-sm text-white bg-red-600 hover:bg-red-700">
              Cancelar
            </Link>
            <button type="submit" disabled={loading || videoProgress !== null} className="inline-flex items-center px-6 py-3 border border-transparent text-base font-medium rounded-md shadow-sm text-white bg-green-600 hover:bg-green-700 disabled:opacity-50 disabled:cursor-not-allowed">
              {loading ? <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-white mr-2" /> : <Save className="h-5 w-5 mr-2" />}
              {loading ? 'Guardando...' : editingId ? 'Guardar cambios' : 'Guardar'}
            </button>
          </div>
        </form>
        {saveDialog && (
          <ConfirmDialog
            title={saveDialog.warn.length ? PENDING_SENA_WARNING
              : `Al confirmar esta reserva se ${saveDialog.toCancel.length === 1 ? 'cancela 1 reserva pendiente que se superpone' : `cancelan ${saveDialog.toCancel.length} reservas pendientes que se superponen`}. ¿Desea continuar?`}
            confirmLabel={saveDialog.warn.length ? 'Reservar igualmente' : 'Continuar'}
            onCancel={() => setSaveDialog(null)}
            onConfirm={() => { const { toCancel } = saveDialog; setSaveDialog(null); void save(toCancel) }}
          >
            {saveDialog.warn.length > 0 && (
              <ul className="list-disc pl-5">{saveDialog.warn.map(r => <li key={r.id}>{describeOverlap(r)}</li>)}</ul>
            )}
            {saveDialog.toCancel.length > 0 && (
              <>
                {saveDialog.warn.length > 0 && (
                  <p className="mt-2 font-medium">
                    Al guardarla como Confirmada, {saveDialog.toCancel.length === 1 ? 'se cancela esta pendiente' : 'se cancelan estas pendientes'}:
                  </p>
                )}
                <ul className="mt-1 list-disc pl-5">{saveDialog.toCancel.map(r => <li key={r.id}>{describeOverlap(r)}</li>)}</ul>
              </>
            )}
          </ConfirmDialog>
        )}
      </div>
    </div>
  )
}

export default function NewBookingPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-gray-50" />}>
      <BookingForm />
    </Suspense>
  )
}
