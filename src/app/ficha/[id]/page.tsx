import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { notFound } from 'next/navigation'
import type { LucideIcon } from 'lucide-react'
import {
  AirVent, ArrowUpDown, Bath, BedDouble, Building2, Car, CookingPot, Fence, Flame, Heater, Home,
  MapPin, PawPrint, Sparkles, Tv, Users, UsersRound, WashingMachine, Waves, Wifi,
} from 'lucide-react'
import PhotoGallery from '@/components/public/PhotoGallery'
import { floorText, plural, publicPropertyPath, type PublicProperty } from '@/lib/publicProperty'
import { coverSize, getPublicProperty } from '@/lib/server/publicProperty'

// Ficha pública de un alojamiento: una sola plantilla para todas las propiedades, sin sesión.
// Se lee de la base en cada pedido, así que muestra la propiedad tal como está cargada ahora
// (la URL /ficha/<id> no cambia al editarla).
export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

type Props = { params: Promise<{ id: string }> }

const BRAND = 'Check and Home'
const TAGLINE = 'Alquileres temporarios'

const AMENITY_ICONS: Record<string, LucideIcon> = {
  terrazaBalcon: Fence,
  calefaccion: Heater,
  parrilla: Flame,
  wifi: Wifi,
  vistaAlMar: Waves,
  lavarropas: WashingMachine,
  cochera: Car,
  tv: Tv,
  ascensores: ArrowUpDown,
  aireAcondicionado: AirVent,
  jovenes: UsersRound,
  cocina: CookingPot,
  mascotas: PawPrint,
}

/** Franja de datos: piso (sólo departamentos), huéspedes, dormitorios y baños cargados. */
function features(p: PublicProperty): { icon: LucideIcon; text: string; key: string }[] {
  return [
    p.floor ? { key: 'piso', icon: Building2, text: floorText(p.floor) } : null,
    p.maxGuests ? { key: 'huespedes', icon: Users, text: plural(p.maxGuests, 'huésped', 'huéspedes') } : null,
    p.bedrooms ? { key: 'dormitorios', icon: BedDouble, text: plural(p.bedrooms, 'dormitorio', 'dormitorios') } : null,
    p.bathrooms ? { key: 'banos', icon: Bath, text: plural(p.bathrooms, 'baño', 'baños') } : null,
  ].filter((f): f is { icon: LucideIcon; text: string; key: string } => f !== null)
}

const addressLine = (p: PublicProperty) => [p.address, p.locality].filter(Boolean).join(' · ')

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params
  const p = await getPublicProperty(id)
  if (!p) return { title: `Ficha no disponible | ${BRAND}`, robots: { index: false } }
  const h = await headers()
  const host = h.get('x-forwarded-host') ?? h.get('host')
  const proto = h.get('x-forwarded-proto') ?? (host?.startsWith('localhost') ? 'http' : 'https')
  const title = `${p.name} | ${BRAND}`
  const description = [TAGLINE, ...features(p).filter(f => f.key !== 'piso').map(f => f.text)].join(' · ')
  // Portada real de la propiedad (la primera foto) para la vista previa al compartir el
  // enlace (WhatsApp, etc.); URL absoluta con el dominio del pedido. Sin fotos, sin imagen.
  const size = await coverSize(p.photos[0])
  const images = p.photos[0] ? [{ url: p.photos[0], alt: p.name, ...(size ?? {}) }] : undefined
  return {
    title,
    description,
    metadataBase: host ? new URL(`${proto}://${host}`) : undefined,
    alternates: { canonical: publicPropertyPath(p.id) },
    openGraph: {
      title,
      description,
      url: publicPropertyPath(p.id),
      siteName: BRAND,
      type: 'website',
      locale: 'es_AR',
      ...(images ? { images } : {}),
    },
    twitter: { card: images ? 'summary_large_image' : 'summary', title, description, ...(images ? { images } : {}) },
  }
}

export default async function PublicPropertyPage({ params }: Props) {
  const { id } = await params
  const p = await getPublicProperty(id)
  if (!p) notFound()

  const strip = features(p)
  const address = addressLine(p)

  return (
    <div className="flex min-h-screen flex-col bg-white text-gray-900">
      <header className="border-b border-gray-100">
        <div className="mx-auto flex max-w-5xl items-center gap-2.5 px-4 py-3 sm:px-6">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-600 text-white">
            <Home className="h-5 w-5" aria-hidden />
          </span>
          <div className="leading-tight">
            <p className="text-base font-semibold">{BRAND}</p>
            <p className="text-[10px] font-medium uppercase tracking-[0.2em] text-gray-500">{TAGLINE}</p>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-5xl flex-1 px-4 pb-14 sm:px-6">
        <section className="pb-4 pt-5 sm:pt-7">
          <h1 id="propertyName" className="text-2xl font-semibold tracking-tight sm:text-3xl">{p.name}</h1>
          {address && (
            <p id="propertyAddress" className="mt-1.5 flex items-start gap-1.5 text-sm text-gray-600 sm:text-base">
              <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600 sm:mt-1" aria-hidden />
              <span>{address}</span>
            </p>
          )}
        </section>

        <PhotoGallery photos={p.photos} name={p.name} />

        {strip.length > 0 && (
          <ul id="propertyFeatures"
            className="mt-5 grid divide-x divide-gray-100 rounded-xl border border-gray-200 bg-gray-50/60"
            style={{ gridTemplateColumns: `repeat(${strip.length}, minmax(0, 1fr))` }}>
            {strip.map(({ key, icon: Icon, text }) => (
              <li key={key} data-feature={key} className="flex flex-col items-center gap-1 px-1 py-3 text-center sm:flex-row sm:justify-center sm:gap-2 sm:py-4">
                <Icon className="h-5 w-5 text-indigo-600" aria-hidden />
                <span className="text-xs font-medium text-gray-800 sm:text-sm">{text}</span>
              </li>
            ))}
          </ul>
        )}

        {/* Sólo las comodidades cargadas en esta propiedad; sin comodidades no hay sección. */}
        {p.amenities.length > 0 && (
          <section id="propertyAmenities" className="mt-8">
            <h2 className="text-lg font-semibold">Comodidades</h2>
            <ul className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
              {p.amenities.map(a => {
                const Icon = AMENITY_ICONS[a.id] ?? Sparkles
                return (
                  <li key={a.id} data-amenity={a.id} className="flex items-center gap-2.5 text-sm text-gray-700">
                    <Icon className="h-5 w-5 shrink-0 text-gray-500" aria-hidden />
                    {a.name}
                  </li>
                )
              })}
            </ul>
          </section>
        )}
      </main>

      <footer className="border-t border-gray-100">
        <div className="mx-auto max-w-5xl px-4 py-6 text-center text-xs text-gray-500 sm:px-6">
          {BRAND} · {TAGLINE}
        </div>
      </footer>
    </div>
  )
}
