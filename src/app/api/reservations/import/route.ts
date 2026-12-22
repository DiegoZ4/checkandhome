import { NextResponse } from 'next/server'
import { requirePermission } from '@/lib/server/auth'
import { handleError } from '@/lib/server/http'
import type { Item } from '@/lib/server/mapping'
import { importReservations, type ImportBlockInput } from '@/lib/server/repositories'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** POST { items, cocheras?, blocks? } -> importa reservas de la planilla (sólo Admin, ver importReservations). */
export async function POST(req: Request) {
  const auth = await requirePermission(req, 'bookings.edit')
  if (auth.error) return auth.error
  let body: { items?: unknown; cocheras?: unknown; blocks?: unknown }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'JSON inválido' }, { status: 400 })
  }
  const objects = (v: unknown) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : [])
  const items = objects(body.items) as Item[]
  const cocheras = objects(body.cocheras) as Item[]
  const blocks = objects(body.blocks) as ImportBlockInput[]
  try {
    await importReservations(items, { userType: auth.user.type, userEmail: auth.user.email }, { cocheras, blocks })
    return NextResponse.json({ ok: true, count: items.length, cocheras: cocheras.length, blocks: blocks.length })
  } catch (err) {
    return handleError(err)
  }
}
