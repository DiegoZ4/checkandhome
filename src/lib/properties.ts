// Modelo de datos, constantes y helpers para Propiedades (Alojamientos y Cocheras)
// Persistencia en localStorage (demo), siguiendo el patrón del resto de la app.

export const PROPERTIES_STORAGE_KEY = 'checkAndPointUnits'

export type PropertyCategory = 'alojamiento' | 'cochera'

// Ciudad de todas las propiedades (las zonas son barrios de Mar del Plata). Se usa en
// las cotizaciones que se copian para el huésped ("Centro · Mar del Plata").
export const CITY = 'Mar del Plata'

export const ZONAS = [
  'Centro',
  'Güemes',
  'La Perla',
  'Playa Grande',
  'Faro',
  'Chapadmalal',
  'Aldrey',
] as const

export const PROPERTY_TYPES = [
  { id: 'departamento', name: 'Departamento' },
  { id: 'casa', name: 'Casa' },
] as const

// Tipo de moneda para los cargos de la propiedad
export const CURRENCIES = [
  { id: 'USD', name: 'USD' },
  { id: 'ARS', name: 'ARS' },
] as const

// Comodidades disponibles. `chargeKey` indica qué cargo se vuelve obligatorio
// cuando la comodidad está seleccionada (ver wireframe de Cargos).
export const AMENITIES = [
  { id: 'terrazaBalcon', name: 'Terraza/Balcón' },
  { id: 'calefaccion', name: 'Calefacción' },
  { id: 'parrilla', name: 'Parrilla' },
  { id: 'wifi', name: 'WIFI' },
  { id: 'vistaAlMar', name: 'Vista al mar' },
  { id: 'lavarropas', name: 'Lavarropas' },
  { id: 'cochera', name: 'Cochera', chargeKey: 'cochera' },
  { id: 'tv', name: 'TV' },
  { id: 'ascensores', name: 'Ascensores' },
  { id: 'aireAcondicionado', name: 'Aire Acondicionado' },
  { id: 'jovenes', name: 'Jóvenes', chargeKey: 'depositoJoven' },
  { id: 'cocina', name: 'Cocina' },
  { id: 'mascotas', name: 'Mascotas', chargeKey: 'mascotas' },
] as const

export const BED_TYPES = [
  { id: 'camaDoble', name: 'Cama doble' },
  { id: 'camaSimple', name: 'Cama simple' },
  { id: 'sillonCamaDoble', name: 'Sillón cama doble' },
  { id: 'sillonCamaSimple', name: 'Sillón cama simple' },
] as const

export interface BedConfig {
  enabled: boolean
  quantity: number
}

export interface Property {
  id: number
  category: PropertyCategory
  name: string
  zona: string
  address: string
  number: string
  floor: string
  apartment: string
  description: string

  // Detalles
  bedrooms: string
  bathrooms: string
  maxGuests: string
  propertyType: string
  ambientes: string

  // Horarios
  checkInFrom: string
  checkInTo: string
  checkOutFrom: string
  checkOutTo: string

  // Camas
  beds: Record<string, BedConfig>

  // Comodidades (id -> seleccionado)
  amenities: Record<string, boolean>
  mtsDelMar: string
  mascotasCantidad: string

  // Cargos
  chargesCurrency: string
  charges: {
    // limpieza / servicio / mascotas: importe al momento de guardar (referencia). El precio
    // vigente sale de la categoría elegida: ver resolvePropertyCharges (chargeCategories.ts).
    limpieza: string
    servicio: string
    limpiezaCategoryId?: string
    servicioCategoryId?: string
    // Moneda de esos importes de referencia (la de la categoría; sin dato = chargesCurrency).
    limpiezaCurrency?: string
    servicioCurrency?: string
    mascotas: string
    // Cochera y depósitos: siempre en USD.
    cochera: string
    deposito: string
    depositoJoven: string
  }

  // WIFI
  wifiNetwork: string
  wifiPassword: string

  // Llaves
  keysCount: string
  electronicKey: boolean
  keyCode: string

  // IDs externos
  bookingId: string
  airbnbId: string

  // Cuenta bancaria del propietario
  bank: {
    entidad: string
    numeroCuenta: string
    cbu: string
    alias: string
    titular: string
    cuitDni: string
  }

  photos: string[]
  enabled: boolean
  eliminado: boolean
  createdAt: string
  deletedAt: string | null
}

export function loadProperties(): Property[] {
  if (typeof window === 'undefined') return []
  try {
    return JSON.parse(localStorage.getItem(PROPERTIES_STORAGE_KEY) || '[]')
  } catch (error) {
    console.error('Error loading properties:', error)
    return []
  }
}

export function saveProperties(properties: Property[]) {
  localStorage.setItem(PROPERTIES_STORAGE_KEY, JSON.stringify(properties))
}

// Lista de zonas editable (botón junto al desplegable de Zona): se guarda en la
// configuración `zonas` (app_settings, sincronizada por cloudSync). Mientras nunca se
// editó, vale la lista de siempre (ZONAS).
export const ZONAS_STORAGE_KEY = 'checkAndPointZonas'
export const ZONA_MAX_LENGTH = 40

/** Para comparar zonas: sin acentos, minúsculas y espacios simples. */
export const zonaKey = (z: string) =>
  z.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()

/** Zonas válidas, sin vacías ni repetidas (la primera gana). */
export function cleanZonas(list: unknown): string[] {
  if (!Array.isArray(list)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of list) {
    if (typeof raw !== 'string') continue
    const z = raw.replace(/\s+/g, ' ').trim()
    const k = zonaKey(z)
    if (!k || seen.has(k)) continue
    seen.add(k)
    out.push(z)
  }
  return out
}

export function getZonaList(): string[] {
  if (typeof window === 'undefined') return [...ZONAS]
  try {
    const raw = localStorage.getItem(ZONAS_STORAGE_KEY)
    if (raw === null) return [...ZONAS]
    return cleanZonas(JSON.parse(raw))
  } catch {
    return [...ZONAS]
  }
}

export function saveZonaList(list: string[]) {
  localStorage.setItem(ZONAS_STORAGE_KEY, JSON.stringify(cleanZonas(list)))
}

/** "14:00" -> "14", "14:30" -> "14:30" */
const hourText = (t: string) => (t.endsWith(':00') ? String(Number(t.slice(0, 2))) : t)

/**
 * Horario previsto de check-in / check-out cargado en la propiedad: "14:30 a 16:30 hs".
 * Las reservas no piden la hora: muestran ésta.
 */
export function scheduleText(from?: string, to?: string): string {
  if (from && to) return `${hourText(from)} a ${hourText(to)} hs`
  if (from || to) return `${hourText((from || to)!)} hs`
  return 'Sin horario cargado en la propiedad'
}
