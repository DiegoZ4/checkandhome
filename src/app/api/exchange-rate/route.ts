import { NextResponse } from 'next/server'
import { requirePermission } from '@/lib/server/auth'
import { getExchangeRate, setExchangeRateConfig, type ExchangeRateMode, type ExchangeRateRule } from '@/lib/server/exchangeRate'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** GET -> cotización vigente (cualquier usuario con sesión). */
export async function GET(req: Request) {
  const auth = await requirePermission(req, null)
  if (auth.error) return auth.error
  return NextResponse.json(await getExchangeRate(), { headers: { 'Cache-Control': 'no-store' } })
}

/**
 * PUT { mode: 'oficial' | 'blue' | 'manual', rule?: 'avg' | 'buy' | 'sell', manual?: number }
 * -> sólo administración. Queda registrado en el historial.
 */
export async function PUT(req: Request) {
  const auth = await requirePermission(req, 'admin.manage')
  if (auth.error) return auth.error
  let body: { mode?: string; rule?: string; manual?: unknown }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'JSON inválido' }, { status: 400 })
  }
  const mode: ExchangeRateMode = body.mode === 'manual' ? 'manual' : body.mode === 'blue' ? 'blue' : 'oficial'
  const rule: ExchangeRateRule = body.rule === 'buy' || body.rule === 'sell' ? body.rule : 'avg'
  const manual = Number(body.manual)
  const hasManual = Number.isFinite(manual) && manual > 0
  if (mode === 'manual' && !hasManual) {
    return NextResponse.json({ error: 'Ingresá un valor manual mayor a cero' }, { status: 400 })
  }
  const current = await getExchangeRate()
  if (mode !== 'manual' && !current[mode]) {
    return NextResponse.json(
      { error: `Todavía no hay una lectura del dólar ${mode}. Probá «Actualizar ahora» o cargá un valor manual.` },
      { status: 400 },
    )
  }
  const result = await setExchangeRateConfig(
    { mode, rule, manual: mode === 'manual' ? manual : current.manual },
    auth.user.email,
  )
  return NextResponse.json(result)
}
