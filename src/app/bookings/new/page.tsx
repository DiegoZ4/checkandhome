'use client'

import { Suspense, useState, useEffect, useMemo } from 'react'
import { Calendar, ArrowLeft, Save, Paperclip, User, Search, Video as VideoIcon, Trash2, FileText } from 'lucide-react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import Navbar from '@/components/Navbar'
import { loadProperties, Property, scheduleText } from '@/lib/properties'
import {
  loadReservations,
  saveReservations,
  calcNights,
  roundUp,
  senaRoundingBase,
  receivedOf,
  isPendingExpired,
  formatExpiry,
  toBookingAmounts,
  type BookingAmounts,
  type UsdLines,
  CURRENCIES,
  CHANNELS,
  BOOKING_CONDITIONS,
  DOC_TYPES,
  SENA_OPTIONS,
  RESERVATION_STATUSES,
  Reservation,
  findOverlaps,
} from '@/lib/reservations'
import { pullFromServer } from '@/lib/cloudSync'
import { dateKey, addDays } from '@/lib/rates'
import { quoteStay, type StayQuote } from '@/lib/availability'
import { loadAvailabilityData, rateBasis, refreshExchangeRate, useExchangeRate } from '@/lib/exchangeRate'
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
const sumOf = (a: BookingAmounts) => a.valorNoches + a.cargos + a.mascotasValue + a.cocheraValue
const r2 = (v: number) => Math.round(v * 100) / 100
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
    propertyId: string; checkInDate: string; checkOutDate: string
    mascotasEnabled: boolean; mascotasQty: number; cocheraEnabled: boolean; currency: string
    amounts: BookingAmounts; exchangeRate: number | null; exchangeRateBasis: string | null; pendingExpiresAt: string
  } | null>(null)

  // Excepción de DNI: solo un admin puede confirmar una reserva Directa/Booking sin el archivo.
  const [isAdmin, setIsAdmin] = useState(false)

  useEffect(() => {
    try {
      const storedUser = JSON.parse(localStorage.getItem('checkAndPointUser') || 'null')
      setIsAdmin(!!storedUser?.role && storedUser.role.toLowerCase().includes('admin'))
    } catch {
      setIsAdmin(false)
    }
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
    condition: '',
    valorNoches: '',
    mascotasEnabled: false,
    mascotasQty: '1',
    cocheraEnabled: false,
    cocheraId: '',
    descuento: '',
    senaPct: '20',
    // Seña editada a mano ('' = calculada: % del Total BRUTO, redondeada hacia arriba).
    senaManual: '',
    // Dinero efectivamente recibido (el Restante descuenta sólo esto).
    senaRecibida: '',
    status: 'PENDIENTE',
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
      senaManual: String(handoff.senaAmount),
    }
  })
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

  useEffect(() => {
    if (!editIdParam) return
    const found = loadReservations().find(r => r.id === Number(editIdParam))
    if (!found) return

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
      condition: found.condition,
      valorNoches: String(found.valorNoches),
      mascotasEnabled: found.mascotasEnabled,
      mascotasQty: String(found.mascotasQty),
      cocheraEnabled: found.cocheraEnabled,
      cocheraId: found.cocheraId,
      descuento: String(found.descuento),
      senaPct: String(found.senaPct),
      // Se mantiene a mano sólo si no era la calculada.
      senaManual: found.senaValue !== roundUp((found.totalBruto * found.senaPct) / 100, senaRoundingBase(found.currency))
        ? String(found.senaValue) : '',
      senaRecibida: String(receivedOf(found)),
      status: found.status,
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
      propertyId: found.propertyId,
      checkInDate: found.checkInDate,
      checkOutDate: found.checkOutDate,
      mascotasEnabled: found.mascotasEnabled,
      mascotasQty: found.mascotasQty,
      cocheraEnabled: found.cocheraEnabled,
      currency: found.currency,
      amounts: {
        valorNoches: found.valorNoches,
        cargos: found.cargos,
        mascotasValue: found.mascotasEnabled ? found.mascotasValue : 0,
        cocheraValue: found.cocheraEnabled ? found.cocheraValue : 0,
        garantia: found.garantia ?? 0,
      },
      exchangeRate: found.exchangeRate ?? null,
      exchangeRateBasis: found.exchangeRateBasis ?? null,
      pendingExpiresAt: found.pendingExpiresAt || '',
    })
  }, [editIdParam])

  const selectedProperty = properties.find(p => String(p.id) === data.propertyId)

  // Canales en los que rigen las excepciones (Airbnb queda fuera).
  const isDirectOrBooking = data.channel === 'DIRECTA' || data.channel === 'BOOKING'

  // Solo un admin puede autorizar una reserva sin DNI, y solo en canales Directa/Booking.
  const canWaiveDni = isAdmin && isDirectOrBooking
  const dniWaived = canWaiveDni && data.dniException

  // La seña se pide en Directa/Booking; Airbnb no la pide. Un admin puede eximirla.
  const senaRequired = isDirectOrBooking
  const canWaiveSena = isAdmin && senaRequired
  const senaWaived = canWaiveSena && data.senaException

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

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target
    setData(prev => ({
      ...prev,
      [name]: value,
      ...(name === 'channel' && value !== 'BOOKING' ? { condition: '' } : {}),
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
  const keepOriginal = !!original &&
    original.propertyId === data.propertyId &&
    original.checkInDate === data.checkInDate &&
    original.checkOutDate === data.checkOutDate &&
    original.mascotasEnabled === data.mascotasEnabled &&
    (!data.mascotasEnabled || original.mascotasQty === petsQty) &&
    original.cocheraEnabled === data.cocheraEnabled &&
    original.currency === data.currency

  const amounts: BookingAmounts | null = keepOriginal
    ? original!.amounts
    : useQuoted
      ? toBookingAmounts(handoff!.usd, data.currency, rate)
      : currentLines ? toBookingAmounts(currentLines, data.currency, rate) : null

  // Por qué no se pueden calcular los importes ('' = se pudieron, o falta elegir propiedad/fechas).
  const priceIssue = keepOriginal || amounts || !currentQuote ? ''
    : currentQuote.missingRates.length
      ? `Faltan precios en el calendario para: ${currentQuote.missingRates.map(d => shortDate(d)).join(', ')}`
      : !rateLoaded ? 'Cargando la cotización del dólar...'
        : 'Falta la cotización del dólar para pasar a pesos los precios en USD.'
  // Planes de tarifa: mínimo de noches (sólo si la estadía es nueva o se cambió la propiedad
  // o las fechas; las reservas ya guardadas no se bloquean por un plan cargado después).
  const staySame = !!original && original.propertyId === data.propertyId &&
    original.checkInDate === data.checkInDate && original.checkOutDate === data.checkOutDate
  const minNightsError = !staySame && data.status !== 'CANCELADA' && currentQuote && !currentQuote.meetsMinNights
    ? currentQuote.minNightsIssue : ''
  const closedNights = currentQuote?.occupied.filter(o => o.reason === 'bloqueada').map(o => o.date) ?? []

  // Precio cotizado vs. actual (misma estadía): si cambió, Reservas elige cuál aplicar.
  const quotedAmounts = quoteApplies ? toBookingAmounts(handoff!.usd, data.currency, handoff!.usdArs ?? currentRate) : null
  const nowAmounts = quoteApplies && currentLines ? toBookingAmounts(currentLines, data.currency, liveRate) : null
  const priceChanged = !!quotedAmounts && !!nowAmounts && !!currentLines &&
    (Math.abs(currentLines.total - handoff!.usd.total) > 0.005 || sumOf(quotedAmounts) !== sumOf(nowAmounts))
  // Cotización que queda registrada en la reserva (en cualquier moneda): la de la reserva si no
  // cambió lo que define el precio, la de la propuesta si se aplica su precio, o la vigente.
  const rateIsLive = !keepOriginal && !useQuoted
  const exchangeRate = keepOriginal ? original!.exchangeRate : rate
  const exchangeRateBasis = keepOriginal
    ? original!.exchangeRateBasis
    : useQuoted ? handoff!.rateBasis ?? null
      : rateInfo && currentRate ? rateBasis(rateInfo) : handoff?.rateBasis ?? null

  const calc = useMemo(() => {
    const nights = calcNights(data.checkInDate, data.checkOutDate)
    const a = amounts ?? { valorNoches: 0, cargos: 0, mascotasValue: 0, cocheraValue: 0, garantia: 0 }
    const descuentoAmount = (a.valorNoches * num(data.descuento)) / 100

    // Total NETO = valor noches + extras (mascotas, cochera) - descuentos
    const totalNeto = r2(Math.max(0, a.valorNoches + a.mascotasValue + a.cocheraValue - descuentoAmount))
    // Total BRUTO = total NETO + cargos (limpieza + servicio): el total a pagar
    const totalBruto = r2(totalNeto + a.cargos)

    // Seña: porcentaje del total, redondeado hacia arriba ($1.000 en pesos, US$10 en dólares),
    // salvo que se haya escrito a mano.
    const senaAuto = roundUp((totalBruto * num(data.senaPct)) / 100, senaRoundingBase(data.currency))
    const senaValue = data.senaManual !== '' ? num(data.senaManual) : senaAuto
    // Restante: se descuenta sólo el dinero efectivamente recibido.
    const recibido = num(data.senaRecibida)
    const restante = r2(Math.max(0, totalBruto - recibido))

    return { nights, ...a, totalNeto, totalBruto, senaAuto, senaValue, recibido, restante }
  }, [data, amounts])

  const money = (v: number) => v.toLocaleString('es-AR')
  const currencySymbol = data.currency === 'PESOS' ? '$' : 'US$'

  // Reservas CONFIRMADAS que chocan con las fechas elegidas (mismo alojamiento / misma
  // cochera): bloquean. Las pendientes no ocupan noches, sólo se avisan. Una reserva que
  // se guarda cancelada no se verifica.
  const overlapsFor = (list: Reservation[]) => {
    if (data.status === 'CANCELADA') return { property: [], cochera: [] }
    return {
      property: findOverlaps(list, {
        field: 'propertyId', id: data.propertyId, checkIn: data.checkInDate, checkOut: data.checkOutDate, excludeId: editingId,
      }),
      cochera: data.cocheraEnabled
        ? findOverlaps(list, {
            field: 'cocheraId', id: data.cocheraId, checkIn: data.checkInDate, checkOut: data.checkOutDate, excludeId: editingId,
          })
        : [],
    }
  }
  const overlaps = overlapsFor(allReservations)
  // Pendientes que se superponen (mismo alojamiento, o misma cochera si se pidió). No ocupan
  // noches: se avisan, y si esta reserva se guarda CONFIRMADA se cancelan.
  const pendingOverlapsIn = (list: Reservation[]) => {
    if (data.status === 'CANCELADA') return []
    const range = { checkIn: data.checkInDate, checkOut: data.checkOutDate, excludeId: editingId, status: 'PENDIENTE' as const }
    const found = [
      ...findOverlaps(list, { field: 'propertyId', id: data.propertyId, ...range }),
      ...(data.cocheraEnabled ? findOverlaps(list, { field: 'cocheraId', id: data.cocheraId, ...range }) : []),
    ]
    return found.filter((r, i) => found.findIndex(o => o.id === r.id) === i)
  }
  const pendingOverlaps = pendingOverlapsIn(allReservations)

  const describeOverlap = (r: Reservation) =>
    `${`${r.firstName} ${r.lastName}`.trim() || 'Sin nombre'} (${shortDate(r.checkInDate)} al ${shortDate(r.checkOutDate)}, ${
      isPendingExpired(r) ? 'pendiente vencida' : r.status.toLowerCase()})`

  const validateForm = (reservationsList: Reservation[] = allReservations) => {
    const newErrors: { [key: string]: string } = {}
    const found = overlapsFor(reservationsList)
    if (found.property.length) {
      newErrors.checkInDate = `La propiedad ya está reservada en esas fechas: ${found.property.map(describeOverlap).join('; ')}`
    }
    if (found.cochera.length) {
      newErrors.cocheraId = `La cochera ya está reservada en esas fechas: ${found.cochera.map(describeOverlap).join('; ')}`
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
    // La seña es obligatoria en Directa/Booking salvo autorización de un admin.
    // En Airbnb no se pide, así que no se valida.
    if (senaRequired && !senaWaived && calc.senaValue <= 0) {
      newErrors.senaPct = 'La seña es obligatoria (requiere autorización de admin para omitirla)'
    }
    if (calc.senaValue > calc.totalBruto && calc.totalBruto > 0) {
      newErrors.senaValue = 'La seña no puede superar el Total BRUTO'
    }
    if (calc.recibido < 0) newErrors.senaRecibida = 'El importe recibido no puede ser negativo'
    else if (calc.recibido > calc.totalBruto) newErrors.senaRecibida = 'Lo recibido no puede superar el Total BRUTO'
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
    if (data.status === 'CONFIRMADA' && !hasAttachment && !dniWaived) {
      newErrors.status = 'No se puede CONFIRMAR sin un archivo adjunto (o autorización de admin)'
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
    // Al CONFIRMAR, las pendientes superpuestas pierden esas fechas: se cancelan (se avisa antes).
    const toCancel = data.status === 'CONFIRMADA' ? pendingOverlapsIn(latest) : []
    if (toCancel.length && !window.confirm(
      `Al confirmar esta reserva se ${toCancel.length === 1 ? 'cancela 1 reserva pendiente que se superpone' : `cancelan ${toCancel.length} reservas pendientes que se superponen`}:\n\n` +
      toCancel.map(r => `• ${describeOverlap(r)}`).join('\n') + '\n\n¿Continuar?',
    )) return
    setLoading(true)
    try {
      const guestName = `${data.firstName.trim()} ${data.lastName.trim()}`.trim()
      const cancelNote = `Cancelada automáticamente el ${new Date().toLocaleDateString('es-AR')}: se confirmó la reserva de ${guestName} (${shortDate(data.checkInDate)} al ${shortDate(data.checkOutDate)}).`
      const cancelIds = new Set(toCancel.map(r => r.id))
      const existing = loadReservations().map(r =>
        cancelIds.has(r.id)
          ? { ...r, status: 'CANCELADA' as const, observaciones: [r.observaciones, cancelNote].filter(Boolean).join('\n') }
          : r,
      )
      const newReservation: Reservation = {
        id: editingId ?? Date.now(),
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
        totalBruto: calc.totalBruto,
        senaPct: num(data.senaPct),
        senaValue: calc.senaValue,
        senaRecibida: calc.recibido,
        restante: calc.restante,
        garantia: calc.garantia,
        exchangeRate,
        exchangeRateBasis,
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
  const amountsText = (a: BookingAmounts) => `${currencySymbol}${money(sumOf(a))}`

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
              {pendingOverlaps.length > 0 && data.status !== 'CANCELADA' && (
                <div className="mt-4 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
                  <p className="font-medium">
                    Hay {pendingOverlaps.length} reserva{pendingOverlaps.length === 1 ? '' : 's'} pendiente{pendingOverlaps.length === 1 ? '' : 's'} en esas fechas{data.cocheraEnabled ? ' (alojamiento o cochera)' : ''}
                    (no ocupan las noches hasta confirmarse):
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

          {/* Valor de la reserva */}
          <div className="bg-white shadow rounded-lg">
            <div className="px-4 py-5 sm:p-6">
              <h3 className="text-lg font-medium text-gray-900 mb-6">Valor Reserva</h3>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-6 mb-6">
                <div>
                  <label htmlFor="currency" className="block text-sm font-medium text-gray-700">Tipo de Moneda</label>
                  <select id="currency" name="currency" value={data.currency} onChange={handleChange} className={`mt-1 ${inputClass()}`}>
                    {CURRENCIES.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
                <div>
                  <label htmlFor="channel" className="block text-sm font-medium text-gray-700">Canal de Reserva</label>
                  <select id="channel" name="channel" value={data.channel} onChange={handleChange} className={`mt-1 ${inputClass()}`}>
                    {CHANNELS.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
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

              {/* Precio base en USD; en pesos, con la cotización de la propuesta o la vigente. */}
              {data.currency === 'PESOS' && exchangeRate ? (
                <p className="-mt-3 mb-6 text-xs text-gray-500">
                  Precios base en USD pasados a pesos con {rateText(exchangeRate)}
                  {exchangeRateBasis ? ` · ${exchangeRateBasis}` : ''}
                  {keepOriginal ? ' (la de la reserva)'
                    : useQuoted ? ` (cotización del ${quoteDate(handoff!.quotedAt)})`
                      : currentRate ? ' (cotización vigente)' : ' (no se pudo obtener la vigente: se usa la de la cotización)'}.
                </p>
              ) : data.currency !== 'PESOS' ? (
                <p className="-mt-3 mb-6 text-xs text-gray-500">
                  Importes en dólares (precio base en USD).
                  {exchangeRate ? ` Cotización registrada: ${rateText(exchangeRate)}${exchangeRateBasis ? ` · ${exchangeRateBasis}` : ''}.` : ''}
                </p>
              ) : null}

              {priceChanged && quotedAmounts && nowAmounts && currentLines && (
                <fieldset className="mb-6 rounded-md border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                  <legend className="px-1 font-medium">El precio cambió desde la cotización. Elegí cuál aplicar:</legend>
                  <label className="mt-1 flex items-start gap-2">
                    <input type="radio" name="priceChoice" checked={priceChoice === 'quoted'} onChange={() => setPriceChoice('quoted')}
                      className="mt-0.5 h-4 w-4 border-gray-300 text-indigo-600 focus:ring-indigo-500" />
                    <span>
                      <b>Cotizado</b> ({quoteDate(handoff!.quotedAt)}): USD {money(handoff!.usd.total)}
                      {data.currency === 'PESOS' && handoff!.usdArs ? ` · ${amountsText(quotedAmounts)} (${rateText(handoff!.usdArs)})` : ''}
                    </span>
                  </label>
                  <label className="mt-2 flex items-start gap-2">
                    <input type="radio" name="priceChoice" checked={priceChoice === 'current'} onChange={() => setPriceChoice('current')}
                      className="mt-0.5 h-4 w-4 border-gray-300 text-indigo-600 focus:ring-indigo-500" />
                    <span>
                      <b>Actual</b>: USD {money(currentLines.total)}
                      {data.currency === 'PESOS' && liveRate ? ` · ${amountsText(nowAmounts)} (${rateText(liveRate)})` : ''}
                    </span>
                  </label>
                </fieldset>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div>
                  <label htmlFor="valorNoches" className="block text-sm font-medium text-gray-700">Valor noches</label>
                  <input
                    type="text"
                    id="valorNoches"
                    readOnly
                    value={`${currencySymbol}${money(calc.valorNoches)}`}
                    className={`mt-1 ${inputClass('valorNoches')} bg-gray-50 cursor-default`}
                  />
                  {errors.valorNoches ? (
                    <p className="mt-2 text-sm text-red-600">{errors.valorNoches}</p>
                  ) : keepOriginal ? (
                    <p className="mt-1 text-xs text-gray-500">Importes con los que se hizo la reserva. Se recalculan si cambiás la propiedad, las fechas, mascotas, cochera o moneda.</p>
                  ) : useQuoted ? (
                    <p className="mt-1 text-xs text-gray-500">Precio de la cotización (tarifas del calendario en USD, con los planes de tarifa).</p>
                  ) : (
                    <p className="mt-1 text-xs text-gray-500">
                      Suma automática del precio de cada noche en el calendario (USD)
                      {calc.nights > 0 && ` (${calc.nights} noche${calc.nights === 1 ? '' : 's'})`}, con los planes de tarifa aplicados.
                    </p>
                  )}
                  {!keepOriginal && currentQuote && currentQuote.planEffects.length > 0 && (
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

                {/* Mascotas: sólo si la propiedad las acepta, hasta su máximo */}
                <div>
                  <div className="flex items-end gap-3">
                    <div className="flex items-center pb-2">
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
                      <span className="ml-3 text-sm text-gray-700">Mascotas</span>
                    </div>
                    {data.mascotasEnabled && (
                      <div className="flex-1">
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
                    )}
                  </div>
                  {errors.mascotasQty ? (
                    <p className="mt-2 text-sm text-red-600">{errors.mascotasQty}</p>
                  ) : selectedProperty && !acceptsPets ? (
                    <p className="mt-1 text-xs text-gray-500">La propiedad no acepta mascotas.</p>
                  ) : maxPets > 0 ? (
                    <p className="mt-1 text-xs text-gray-500">Máximo de la propiedad: {maxPets}</p>
                  ) : null}
                </div>

                {/* Cochera */}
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
                      {(errors.cocheraId || overlaps.cochera.length > 0) && (
                        <p className="mt-2 text-sm text-red-600">
                          {errors.cocheraId || `Ya está reservada en esas fechas: ${overlaps.cochera.map(describeOverlap).join('; ')}`}
                        </p>
                      )}
                    </div>
                  )}
                </div>

                <div>
                  <label htmlFor="descuento" className="block text-sm font-medium text-gray-700">Descuentos (%)</label>
                  <input type="number" min="0" max="100" id="descuento" name="descuento" value={data.descuento} onChange={handleChange} className={`mt-1 ${inputClass()}`} placeholder="porcentaje" />
                </div>
              </div>

              {/* Totales calculados */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mt-6 border-t border-gray-100 pt-6">
                <ReadonlyField label="Total NETO" value={`${currencySymbol}${money(calc.totalNeto)}`} />
                <ReadonlyField label="Cargos (limpieza + servicio)" value={`${currencySymbol}${money(calc.cargos)}`} />
                <ReadonlyField label="Total BRUTO" value={`${currencySymbol}${money(calc.totalBruto)}`} hint="Total a pagar." />
                <ReadonlyField
                  label="Garantía reembolsable"
                  value={`${currencySymbol}${money(calc.garantia)}`}
                  hint="Aparte: no suma al total."
                />
                <div>
                  <label htmlFor="senaPct" className="block text-sm font-medium text-gray-700">
                    Seña {senaRequired && !senaWaived && '*'}
                  </label>
                  <select
                    id="senaPct"
                    name="senaPct"
                    value={data.senaPct}
                    onChange={handleChange}
                    disabled={senaWaived}
                    className={`mt-1 ${inputClass('senaPct')} disabled:bg-gray-100 disabled:cursor-not-allowed`}
                  >
                    {SENA_OPTIONS.map(s => <option key={s} value={s}>{s}%</option>)}
                  </select>
                  {!senaRequired && (
                    <p className="mt-1 text-xs text-gray-500">Airbnb no requiere seña.</p>
                  )}
                  {errors.senaPct && <p className="mt-2 text-sm text-red-600">{errors.senaPct}</p>}
                  {canWaiveSena && (
                    <label className="mt-2 flex items-start text-sm text-gray-700">
                      <input
                        type="checkbox"
                        checked={data.senaException}
                        onChange={(e) => {
                          setData(prev => ({ ...prev, senaException: e.target.checked }))
                          if (e.target.checked) setErrors(prev => ({ ...prev, senaPct: '' }))
                        }}
                        className="h-4 w-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500 mr-2 mt-0.5"
                      />
                      Sin seña (autorización de admin)
                    </label>
                  )}
                </div>
                <div>
                  <label htmlFor="senaManual" className="block text-sm font-medium text-gray-700">Valor de la seña ({currencySymbol})</label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    id="senaManual"
                    name="senaManual"
                    value={data.senaManual !== '' ? data.senaManual : String(calc.senaAuto)}
                    onChange={handleChange}
                    disabled={senaWaived}
                    className={`mt-1 ${inputClass('senaValue')} disabled:bg-gray-100 disabled:cursor-not-allowed`}
                  />
                  {errors.senaValue ? (
                    <p className="mt-2 text-sm text-red-600">{errors.senaValue}</p>
                  ) : data.senaManual === '' ? (
                    <p className="mt-1 text-xs text-gray-500">{data.senaPct}% del Total BRUTO, redondeado hacia arriba. Se puede editar.</p>
                  ) : (
                    <p className="mt-1 text-xs text-gray-500">
                      {handoff && quoteApplies && data.senaManual === String(handoff.senaAmount) ? 'Importe informado al huésped en la cotización.' : 'Importe editado a mano.'}
                      {num(data.senaManual) !== calc.senaAuto && (
                        <>
                          {' '}
                          <button type="button" onClick={() => setData(prev => ({ ...prev, senaManual: '' }))} className="text-indigo-600 underline">
                            Usar el calculado ({currencySymbol}{money(calc.senaAuto)})
                          </button>
                        </>
                      )}
                    </p>
                  )}
                </div>
                <div>
                  <label htmlFor="senaRecibida" className="block text-sm font-medium text-gray-700">Seña recibida ({currencySymbol})</label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    id="senaRecibida"
                    name="senaRecibida"
                    value={data.senaRecibida}
                    onChange={handleChange}
                    placeholder="0"
                    className={`mt-1 ${inputClass('senaRecibida')}`}
                  />
                  {errors.senaRecibida
                    ? <p className="mt-2 text-sm text-red-600">{errors.senaRecibida}</p>
                    : <p className="mt-1 text-xs text-gray-500">Dinero efectivamente recibido.</p>}
                </div>
                <ReadonlyField label="Restante" value={`${currencySymbol}${money(calc.restante)}`} hint="Total BRUTO menos lo recibido." />
                <div>
                  <label htmlFor="status" className="block text-sm font-medium text-gray-700">Estado de la reserva</label>
                  <select id="status" name="status" value={data.status} onChange={handleChange} className={`mt-1 ${inputClass('status')}`}>
                    {RESERVATION_STATUSES.map(s => (
                      <option key={s.id} value={s.id} disabled={s.id === 'CONFIRMADA' && !hasAttachment && !dniWaived}>
                        {s.name}{s.id === 'CONFIRMADA' && !hasAttachment && !dniWaived ? ' (requiere archivo)' : ''}
                      </option>
                    ))}
                  </select>
                  {errors.status && <p className="mt-2 text-sm text-red-600">{errors.status}</p>}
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
              </div>
            </div>
          </div>

          {/* Comprobante de pago / Observaciones */}
          <div className="bg-white shadow rounded-lg">
            <div className="px-4 py-5 sm:p-6">
              <div className="flex items-center justify-between">
                <label className="block text-sm font-medium text-gray-700">Comprobante de pago</label>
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
