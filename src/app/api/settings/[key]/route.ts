import { NextResponse } from 'next/server'
import { getSessionUser, requirePermission } from '@/lib/server/auth'
import { getSetting, setSetting, SETTING_KEYS } from '@/lib/server/repositories'
import { cleanZonas, ZONA_MAX_LENGTH } from '@/lib/properties'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

type Ctx = { params: Promise<{ key: string }> }

async function resolveKey(ctx: Ctx) {
  const { key } = await ctx.params
  return (SETTING_KEYS as readonly string[]).includes(key) ? key : null
}

/** GET -> { value } (null si nunca se guardó) */
export async function GET(req: Request, ctx: Ctx) {
  if (!(await getSessionUser(req))) return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
  const key = await resolveKey(ctx)
  if (!key) return NextResponse.json({ error: 'Configuración inexistente' }, { status: 404 })
  return NextResponse.json({ value: await getSetting(key) }, { headers: { 'Cache-Control': 'no-store' } })
}

/** Permiso para guardar cada configuración (por defecto, admin). */
const PUT_PERMISSION: Record<string, Parameters<typeof requirePermission>[1]> = {
  petCharges: 'categories.edit', // precio de mascotas: quien gestiona categorías
  zonas: 'properties.edit', // lista de zonas: quien carga propiedades
}

/** Lista de zonas: textos no vacíos, sin repetir (sin acentos ni mayúsculas), de hasta 40 caracteres. */
function zonasError(value: unknown): string | null {
  if (!Array.isArray(value)) return 'La lista de zonas no es válida'
  if (value.length > 200) return 'Demasiadas zonas'
  if (value.some(z => typeof z !== 'string' || !z.trim())) return 'Hay una zona vacía'
  if (value.some(z => z.trim().length > ZONA_MAX_LENGTH)) return `Cada zona puede tener hasta ${ZONA_MAX_LENGTH} caracteres`
  if (cleanZonas(value).length !== value.length) return 'Hay zonas repetidas'
  return null
}

/** PUT body { value } */
export async function PUT(req: Request, ctx: Ctx) {
  const key = await resolveKey(ctx)
  const auth = await requirePermission(req, (key && PUT_PERMISSION[key]) || 'admin.manage')
  if (auth.error) return auth.error
  if (!key) return NextResponse.json({ error: 'Configuración inexistente' }, { status: 404 })
  let body: { value?: unknown }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'JSON inválido' }, { status: 400 })
  }
  if (body.value === undefined || body.value === null) {
    return NextResponse.json({ error: 'Falta value' }, { status: 400 })
  }
  if (key === 'zonas') {
    const error = zonasError(body.value)
    if (error) return NextResponse.json({ error }, { status: 400 })
    body.value = cleanZonas(body.value)
  }
  await setSetting(key, body.value)
  return NextResponse.json({ ok: true })
}
