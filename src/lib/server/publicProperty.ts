import { prisma } from '@/lib/prisma'
import { toPublicProperty, type PublicProperty } from '@/lib/publicProperty'

/**
 * Ficha pública de un alojamiento, leída de la tabla de propiedades en cada pedido (refleja
 * las ediciones al instante). Sólo se leen las columnas públicas: cargos, wifi, llaves, cuenta
 * bancaria, unidad, descripción e IDs de canales ni siquiera salen de la base.
 * null = no existe, está eliminada, deshabilitada o es una cochera.
 */
export async function getPublicProperty(id: string): Promise<PublicProperty | null> {
  if (!/^\d{1,18}$/.test(id)) return null
  const row = await prisma.property.findUnique({
    where: { id: BigInt(id) },
    select: {
      id: true, category: true, enabled: true, eliminado: true,
      name: true, zona: true, address: true, number: true, floor: true, propertyType: true,
      maxGuests: true, bedrooms: true, bathrooms: true, amenities: true, photos: true,
    },
  })
  if (!row || row.eliminado || !row.enabled || row.category !== 'alojamiento') return null
  return toPublicProperty(row)
}

/** Tamaño de la portada (para og:image: WhatsApp arma mejor la vista previa con él). */
export async function coverSize(url: string | undefined): Promise<{ width: number; height: number } | null> {
  const id = url?.startsWith('/api/photos/') ? url.slice('/api/photos/'.length) : null
  if (!id || !/^[0-9a-f]{32}$/.test(id)) return null
  const photo = await prisma.photo.findUnique({ where: { id }, select: { width: true, height: true } })
  return photo?.width && photo.height ? { width: photo.width, height: photo.height } : null
}
