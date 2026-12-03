import { NextResponse } from 'next/server'
import { requirePermission } from '@/lib/server/auth'
import { refreshExchangeRateNow } from '@/lib/server/exchangeRate'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** POST -> «Actualizar ahora»: consulta la fuente en el momento (sólo administración). */
export async function POST(req: Request) {
  const auth = await requirePermission(req, 'admin.manage')
  if (auth.error) return auth.error
  return NextResponse.json(await refreshExchangeRateNow(auth.user.email), { headers: { 'Cache-Control': 'no-store' } })
}
