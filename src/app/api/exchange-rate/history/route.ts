import { NextResponse } from 'next/server'
import { requirePermission } from '@/lib/server/auth'
import { listExchangeRateHistory } from '@/lib/server/exchangeRate'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** GET ?limit=500 (o ?all=1 para la planilla CSV) -> { total, rows } (sólo administración). */
export async function GET(req: Request) {
  const auth = await requirePermission(req, 'admin.manage')
  if (auth.error) return auth.error
  const url = new URL(req.url)
  const all = url.searchParams.get('all') === '1'
  const limit = Math.min(5000, Math.max(1, parseInt(url.searchParams.get('limit') || '500', 10) || 500))
  return NextResponse.json(await listExchangeRateHistory(all ? undefined : limit), { headers: { 'Cache-Control': 'no-store' } })
}
