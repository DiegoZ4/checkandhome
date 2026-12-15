import { NextResponse } from 'next/server'
import { requirePermission } from '@/lib/server/auth'
import { handleError } from '@/lib/server/http'
import { importRates, type RateImportInput } from '@/lib/server/repositories'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** POST { items: [{ propertyId, date, price }] } -> importa precios del calendario (ver importRates). */
export async function POST(req: Request) {
  const auth = await requirePermission(req, 'rates.edit')
  if (auth.error) return auth.error
  let body: { items?: unknown }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'JSON inválido' }, { status: 400 })
  }
  const items = (Array.isArray(body.items) ? body.items.filter((x) => x && typeof x === 'object') : []) as RateImportInput[]
  try {
    const count = await importRates(items)
    return NextResponse.json({ ok: true, count })
  } catch (err) {
    return handleError(err)
  }
}
