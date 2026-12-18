// Ficha pública de un alojamiento (/ficha/<id>): una única plantilla que lee la propiedad del
// módulo de Propiedades. Sólo campos públicos: nada de cargos, precios, reservas, wifi, llaves,
// cuenta bancaria, unidad (depto), descripción interna ni IDs de canales.
// Sin dependencias del servidor: lo usan la página pública y el módulo interno (enlace).

import { AMENITIES, CITY } from '@/lib/properties'

export interface PublicProperty {
  id: string
  name: string
  /** Calle y número (sin piso ni unidad). '' si no está cargada. */
  address: string
  /** Localidad real: Chapadmalal o Mar del Plata, según la zona. '' sin zona. */
  locality: string
  /** 'departamento' | 'casa' | '' (sin cargar). */
  propertyType: string
  /** Piso: sólo en departamentos ('' en casas o sin tipo). Nunca la unidad. */
  floor: string
  maxGuests: number | null
  bedrooms: number | null
  bathrooms: number | null
  /** Comodidades marcadas en ESA propiedad, en el orden del sistema. */
  amenities: { id: string; name: string }[]
  /** Fotos cargadas en la propiedad, en su orden (la primera es la portada). */
  photos: string[]
}

/** Ruta pública estable de la ficha (no cambia al editar la propiedad). */
export const publicPropertyPath = (id: number | string) => `/ficha/${id}`

/** Páginas públicas (sin sesión ni sincronización): las fichas. */
export const isPublicPath = (pathname: string | null | undefined) => !!pathname && pathname.startsWith('/ficha/')

/** Zonas que son una localidad propia (el resto son barrios de Mar del Plata). */
const LOCALITY_ZONES = ['Chapadmalal']

/** Localidad real de una zona: Chapadmalal → Chapadmalal; barrios → Mar del Plata; sin zona → ''. */
export function localityOf(zona: string): string {
  const z = zona.trim()
  if (!z) return ''
  return LOCALITY_ZONES.find(l => l.toLowerCase() === z.toLowerCase()) ?? CITY
}

const LOWER_WORDS = new Set(['de', 'del', 'la', 'las', 'los', 'el', 'y', 'e'])

/**
 * Nombre para mostrar: los de la planilla vienen en mayúsculas («CHAPA HORNERO II» →
 * «Chapa Hornero II», «9 DE JULIO» → «9 de Julio»). Un nombre ya escrito en mayúsculas y
 * minúsculas se deja como está.
 */
export function displayName(name: string): string {
  const n = name.trim().replace(/\s+/g, ' ')
  if (n !== n.toUpperCase()) return n
  return n.toLowerCase().split(' ').map((w, i) => {
    if (/^[ivx]+$/.test(w) && w.length <= 4) return w.toUpperCase()
    if (i > 0 && LOWER_WORDS.has(w)) return w
    return w.charAt(0).toUpperCase() + w.slice(1)
  }).join(' ')
}

/** «1498.0» (número de Excel importado) → «1498». */
const cleanNumber = (v: string) => v.trim().replace(/^(\d+)\.0+$/, '$1')

/** Número entero positivo cargado, o null (vacío / no numérico). */
const count = (v: string) => {
  const n = parseInt(cleanNumber(v), 10)
  return Number.isFinite(n) && n > 0 ? n : null
}

/** Nombre público de una comodidad (las que son condiciones se leen mejor así). */
const PUBLIC_AMENITY_NAMES: Record<string, string> = {
  mascotas: 'Acepta mascotas',
  jovenes: 'Acepta jóvenes',
  wifi: 'Wifi',
  aireAcondicionado: 'Aire acondicionado',
}

/** Datos crudos de la propiedad (columnas de la tabla) → ficha pública. */
export function toPublicProperty(p: {
  id: bigint | number | string
  name: string
  zona: string
  address: string
  number: string
  floor: string
  propertyType: string
  maxGuests: string
  bedrooms: string
  bathrooms: string
  amenities: unknown
  photos: unknown
}): PublicProperty {
  const selected = (p.amenities && typeof p.amenities === 'object' ? p.amenities : {}) as Record<string, unknown>
  const type = p.propertyType.trim()
  return {
    id: String(p.id),
    name: displayName(p.name),
    address: [p.address.trim(), cleanNumber(p.number)].filter(Boolean).join(' '),
    locality: localityOf(p.zona),
    propertyType: type,
    floor: type === 'departamento' ? cleanNumber(p.floor) : '',
    maxGuests: count(p.maxGuests),
    bedrooms: count(p.bedrooms),
    bathrooms: count(p.bathrooms),
    amenities: AMENITIES.filter(a => selected[a.id] === true).map(a => ({ id: a.id, name: PUBLIC_AMENITY_NAMES[a.id] ?? a.name })),
    photos: Array.isArray(p.photos) ? p.photos.filter((u): u is string => typeof u === 'string' && u.startsWith('/api/photos/')) : [],
  }
}

/** «Piso 9» / «PB» (planta baja). */
export function floorText(floor: string): string {
  const f = floor.trim()
  if (/^(pb|0|planta baja)$/i.test(f)) return 'Planta baja'
  return `Piso ${f}`
}

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/**
 * Mensaje para WhatsApp con el enlace a la ficha pública («Copiar información de la
 * propiedad»). Asteriscos = negrita de WhatsApp. Sólo nombre, dirección (calle y número, sin
 * piso ni unidad), capacidad y enlace: nada de dormitorios, baños, comodidades, precios ni
 * disponibilidad. Una línea sin dato cargado se omite (no se inventa).
 */
export function propertyShareText(
  p: { name: string; address: string; number: string; maxGuests: string },
  url: string,
): string {
  const address = [p.address.trim(), cleanNumber(p.number)].filter(Boolean).join(' ')
  const guests = count(p.maxGuests)
  return [
    `🏠 *${displayName(p.name)}*`,
    address ? `📍 *Dirección:* ${address}` : null,
    guests ? `👥 *Capacidad máxima:* ${plural(guests, 'huésped', 'huéspedes')}` : null,
    '',
    '📸 *Ver fotos y características de la propiedad:*',
    url,
  ].filter((line): line is string => line !== null).join('\n')
}
