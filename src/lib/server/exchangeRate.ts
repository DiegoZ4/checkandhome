import { prisma } from '@/lib/prisma'
import { getSetting, setSetting } from './repositories'

/**
 * Cotización vigente del sistema (pesos por dólar) para toda la web.
 * Configuración → Cotización del dólar (/settings/dolar). Sólo administración la cambia.
 * - Fuente: dolarapi.com, dólar oficial y dólar blue (compra / venta). Se consulta al arrancar
 *   el servidor y después cada 30 minutos, también sin visitas (startExchangeRateRefresher,
 *   desde src/instrumentation.ts), o con «Actualizar ahora». Si una consulta falla se conserva
 *   la última lectura correcta ("_exchangeRateQuotes").
 * - Origen aplicado: oficial o blue con un criterio (promedio, compra o venta), o un valor
 *   manual. Config en app_settings "exchangeRate" = { mode, rule, manual }.
 * - Cada lectura, consulta fallida, cambio de criterio y carga manual queda en la tabla
 *   exchange_rate_history (historial de la página, descargable en CSV).
 */

export type ExchangeRateMode = 'oficial' | 'blue' | 'manual'
export type ExchangeRateRule = 'avg' | 'buy' | 'sell'
export type ExchangeRateConfig = { mode: ExchangeRateMode; rule: ExchangeRateRule; manual: number | null }
type Pair = {
  compra: number
  venta: number
  at?: string // última lectura correcta de este par (ISO)
  publishedAt?: string | null // fechaActualizacion informada por dolarapi.com
}
type Source = 'oficial' | 'blue'
type Quotes = {
  oficial: Pair | null
  blue: Pair | null
  sourceAt: string | null // última lectura correcta de la fuente (ISO; al menos un par)
  fetchedAt: number // último intento de consulta (ms)
  failedAt: number | null // último intento fallido del todo (ms), null si el último trajo algo
  failed?: Source[] // pares que fallaron en el último intento (se conserva su último valor)
}

export type ExchangeRate = {
  rate: number | null // pesos por dólar
  source: ExchangeRateMode
  mode: ExchangeRateMode
  rule: ExchangeRateRule
  manual: number | null
  /** updatedAt = última lectura correcta de ese par; publishedAt = fecha que informa la fuente. */
  oficial: { compra: number; venta: number; promedio: number; updatedAt: string; publishedAt: string | null } | null
  blue: { compra: number; venta: number; promedio: number; updatedAt: string; publishedAt: string | null } | null
  /** Última lectura correcta de la fuente, último intento y próximo (ISO). */
  sourceAt: string | null
  checkedAt: string | null
  nextCheckAt: string | null
  /** El último intento de consulta falló del todo (se usa la última lectura correcta). */
  lastFailed: boolean
  /** Pares que no se pudieron leer en el último intento (se muestran con su último valor válido). */
  failedSources: Source[]
  refreshMinutes: number
}

export type HistoryKind = 'lectura' | 'actualizacion' | 'fallida' | 'parcial-oficial' | 'parcial-blue' | 'criterio' | 'manual'

const URLS = { oficial: 'https://dolarapi.com/v1/dolares/oficial', blue: 'https://dolarapi.com/v1/dolares/blue' }
export const REFRESH_MS = 30 * 60 * 1000 // 30 minutos
const MIN_MANUAL_REFRESH_MS = 30 * 1000 // «Actualizar ahora»: no más de una consulta cada 30 s

let cache: Quotes | null = null

const round2 = (v: number) => Math.round(v * 100) / 100

/** Valor de un par según el criterio: promedio, compra o venta. */
export function applyRule(pair: Pair | null, rule: ExchangeRateRule): number | null {
  if (!pair) return null
  if (rule === 'buy') return pair.compra
  if (rule === 'sell') return pair.venta
  return round2((pair.compra + pair.venta) / 2)
}

export async function getExchangeRateConfig(): Promise<ExchangeRateConfig> {
  const v = (await getSetting('exchangeRate')) as Partial<ExchangeRateConfig> | null
  const manual = typeof v?.manual === 'number' && v.manual > 0 ? v.manual : null
  const rule: ExchangeRateRule = v?.rule === 'buy' || v?.rule === 'sell' ? v.rule : 'avg'
  const mode: ExchangeRateMode = v?.mode === 'manual' && manual ? 'manual' : v?.mode === 'blue' ? 'blue' : 'oficial'
  return { mode, rule, manual }
}

/** Cotizaciones guardadas (y las del formato anterior, sólo oficial). */
async function storedQuotes(): Promise<Quotes | null> {
  const q = (await getSetting('_exchangeRateQuotes')) as Quotes | null
  if (q && (q.oficial || q.blue)) return q
  const old = (await getSetting('_exchangeRateOficial')) as (Pair & { updatedAt?: string; fetchedAt?: number }) | null
  if (old && old.compra > 0 && old.venta > 0) {
    return {
      oficial: { compra: old.compra, venta: old.venta },
      blue: null,
      sourceAt: old.fetchedAt ? new Date(old.fetchedAt).toISOString() : null,
      fetchedAt: old.fetchedAt || 0,
      failedAt: null,
    }
  }
  return null
}

async function currentQuotes(): Promise<Quotes | null> {
  if (!cache) cache = await storedQuotes()
  return cache
}

async function fetchPair(url: string): Promise<Pair> {
  const res = await fetch(url, { signal: AbortSignal.timeout(6000), cache: 'no-store' })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const j = await res.json()
  const compra = Number(j.compra)
  const venta = Number(j.venta)
  if (!(compra > 0 && venta > 0)) throw new Error('respuesta sin compra/venta')
  const published = typeof j.fechaActualizacion === 'string' && !isNaN(Date.parse(j.fechaActualizacion)) ? j.fechaActualizacion : null
  return { compra, venta, at: new Date().toISOString(), publishedAt: published }
}

async function addHistory(kind: HistoryKind, q: Quotes | null, config: ExchangeRateConfig, userEmail?: string) {
  const rate = rateFor(config, q)
  await prisma.exchangeRateHistory.create({
    data: {
      kind,
      sourceAt: q?.sourceAt ? new Date(q.sourceAt) : null,
      oficialBuy: q?.oficial?.compra ?? null,
      oficialSell: q?.oficial?.venta ?? null,
      blueBuy: q?.blue?.compra ?? null,
      blueSell: q?.blue?.venta ?? null,
      mode: config.mode,
      rule: config.rule,
      rate,
      userEmail: userEmail ?? null,
    },
  })
}

/**
 * Consulta dolarapi.com (oficial y blue) y registra la lectura en el historial. Si falla
 * todo, registra «Consulta fallida» y conserva la última lectura correcta. Si sólo falla
 * uno, se conserva el último valor de ese.
 */
async function refreshQuotes(kind: 'lectura' | 'actualizacion', userEmail?: string): Promise<Quotes | null> {
  const prev = await currentQuotes()
  const [oficial, blue] = await Promise.allSettled([fetchPair(URLS.oficial), fetchPair(URLS.blue)])
  const now = Date.now()
  const ok = oficial.status === 'fulfilled' || blue.status === 'fulfilled'
  const failed = (['oficial', 'blue'] as const).filter(n => (n === 'oficial' ? oficial : blue).status === 'rejected')
  // El par que falla conserva su último valor válido (y su hora de lectura).
  const keep = (p: Pair | null | undefined) => (p ? { ...p, at: p.at || prev?.sourceAt || undefined } : null)
  const next: Quotes = {
    oficial: oficial.status === 'fulfilled' ? oficial.value : keep(prev?.oficial),
    blue: blue.status === 'fulfilled' ? blue.value : keep(prev?.blue),
    sourceAt: ok ? new Date(now).toISOString() : prev?.sourceAt ?? null,
    fetchedAt: now,
    failedAt: ok ? null : now,
    failed,
  }
  for (const [name, r] of [['oficial', oficial], ['blue', blue]] as const) {
    if (r.status === 'rejected') console.warn(`[exchangeRate] No se pudo consultar el dólar ${name}:`, (r.reason as Error).message)
  }
  cache = next
  await setSetting('_exchangeRateQuotes', next)
  // Si falló sólo un par, el movimiento lo indica (parcial-oficial / parcial-blue).
  await addHistory(!ok ? 'fallida' : failed.length ? `parcial-${failed[0]}` : kind, next, await getExchangeRateConfig(), userEmail)
  return next
}

let refreshing: Promise<Quotes | null> | null = null
function refreshOnce(kind: 'lectura' | 'actualizacion', userEmail?: string) {
  if (!refreshing) refreshing = refreshQuotes(kind, userEmail).finally(() => (refreshing = null))
  return refreshing
}

function rateFor(config: ExchangeRateConfig, q: Quotes | null): number | null {
  if (config.mode === 'manual') return config.manual
  return applyRule(q?.[config.mode] ?? null, config.rule)
}

function build(config: ExchangeRateConfig, q: Quotes | null): ExchangeRate {
  const pair = (p: Pair | null | undefined) =>
    p
      ? { compra: p.compra, venta: p.venta, promedio: applyRule(p, 'avg')!, updatedAt: p.at || q?.sourceAt || '', publishedAt: p.publishedAt ?? null }
      : null
  return {
    rate: rateFor(config, q),
    source: config.mode,
    mode: config.mode,
    rule: config.rule,
    manual: config.manual,
    oficial: pair(q?.oficial),
    blue: pair(q?.blue),
    sourceAt: q?.sourceAt ?? null,
    checkedAt: q?.fetchedAt ? new Date(q.fetchedAt).toISOString() : null,
    nextCheckAt: q?.fetchedAt ? new Date(q.fetchedAt + REFRESH_MS).toISOString() : null,
    lastFailed: !!q?.failedAt,
    failedSources: q?.failed ?? (q?.failedAt ? ['oficial', 'blue'] : []),
    refreshMinutes: REFRESH_MS / 60_000,
  }
}

/** Cotización vigente. Si la última consulta tiene más de 30 minutos, vuelve a consultar. */
export async function getExchangeRate(): Promise<ExchangeRate> {
  const config = await getExchangeRateConfig()
  let q = await currentQuotes()
  // Con el refresco automático andando esto no consulta: sólo si quedó atrasado (+2 min).
  if (!q || Date.now() - q.fetchedAt >= REFRESH_MS + 2 * 60_000) q = await refreshOnce('lectura')
  return build(config, q)
}

/** «Actualizar ahora»: consulta la fuente en el momento (como mucho una vez cada 30 s). */
export async function refreshExchangeRateNow(userEmail?: string): Promise<ExchangeRate> {
  const config = await getExchangeRateConfig()
  let q = await currentQuotes()
  if (!q || Date.now() - q.fetchedAt >= MIN_MANUAL_REFRESH_MS) q = await refreshOnce('actualizacion', userEmail)
  return build(config, q)
}

/** Cambio de origen / criterio o carga manual (administración). Queda en el historial. */
export async function setExchangeRateConfig(config: ExchangeRateConfig, userEmail?: string): Promise<ExchangeRate> {
  await setSetting('exchangeRate', config)
  const q = await currentQuotes()
  await addHistory(config.mode === 'manual' ? 'manual' : 'criterio', q, config, userEmail)
  return build(config, q)
}

export type HistoryRow = {
  id: number
  at: string
  kind: HistoryKind
  sourceAt: string | null
  oficialBuy: number | null
  oficialSell: number | null
  blueBuy: number | null
  blueSell: number | null
  mode: ExchangeRateMode
  rule: ExchangeRateRule
  rate: number | null
  userEmail: string | null
}

/** Historial, del más nuevo al más viejo. */
export async function listExchangeRateHistory(limit?: number): Promise<{ total: number; rows: HistoryRow[] }> {
  const [total, rows] = await Promise.all([
    prisma.exchangeRateHistory.count(),
    prisma.exchangeRateHistory.findMany({ orderBy: [{ at: 'desc' }, { id: 'desc' }], ...(limit ? { take: limit } : {}) }),
  ])
  return {
    total,
    rows: rows.map(r => ({
      ...r,
      at: r.at.toISOString(),
      sourceAt: r.sourceAt ? r.sourceAt.toISOString() : null,
      kind: r.kind as HistoryKind,
      mode: r.mode as ExchangeRateMode,
      rule: r.rule as ExchangeRateRule,
    })),
  }
}

/**
 * Consulta la fuente al arrancar el servidor y después cada 30 minutos, aunque nadie esté
 * usando la app.
 */
export function startExchangeRateRefresher() {
  const g = globalThis as { __exchangeRateTimer?: ReturnType<typeof setInterval> }
  if (g.__exchangeRateTimer) return // ya arrancado (recargas en desarrollo)
  const tick = () => void refreshOnce('lectura').catch(err => console.warn('[exchangeRate]', (err as Error).message))
  tick()
  g.__exchangeRateTimer = setInterval(tick, REFRESH_MS)
  g.__exchangeRateTimer.unref?.()
}
