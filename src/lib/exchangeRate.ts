'use client'

import { useEffect, useState } from 'react'
import { TOKEN_KEY } from './cloudSync'
import { loadRatePlans, loadRates } from './rates'
import { loadReservations } from './reservations'
import { loadChargeCategories, loadPetCharge } from './chargeCategories'
import type { AvailabilityData } from './availability'

export type ExchangeRateMode = 'oficial' | 'blue' | 'manual'
export type ExchangeRateRule = 'avg' | 'buy' | 'sell'
/** updatedAt = última lectura correcta del par; publishedAt = fecha que informa dolarapi.com. */
export type QuotePair = { compra: number; venta: number; promedio?: number; updatedAt: string; publishedAt?: string | null }

export type ExchangeRateInfo = {
  rate: number | null
  source: ExchangeRateMode
  mode: ExchangeRateMode
  rule?: ExchangeRateRule // criterio para oficial / blue (promedio por defecto)
  manual: number | null
  oficial: QuotePair | null
  blue?: QuotePair | null
  sourceAt?: string | null // última lectura correcta de dolarapi.com (ISO)
  checkedAt?: string | null // último intento de consulta (ISO)
  nextCheckAt?: string | null // próxima consulta (cada 30 minutos)
  lastFailed?: boolean // la última consulta falló del todo (se usa la última lectura correcta)
  failedSources?: ('oficial' | 'blue')[] // pares que no se pudieron leer en la última consulta
  refreshMinutes?: number
}

export const MODE_NAMES: Record<ExchangeRateMode, string> = { oficial: 'Oficial', blue: 'Blue', manual: 'Manual' }
export const RULE_NAMES: Record<ExchangeRateRule, string> = { avg: 'Promedio', buy: 'Compra', sell: 'Venta' }

/** "Dólar oficial · Promedio" / "Dólar blue · Venta" / "Valor manual" */
export function rateBasis(r: Pick<ExchangeRateInfo, 'mode' | 'rule'>): string {
  return r.mode === 'manual' ? 'Valor manual' : `Dólar ${r.mode} · ${RULE_NAMES[r.rule || 'avg']}`
}

/**
 * Cotización del dólar de la moneda de una reserva (Valor Reserva V11): Dólar oficial =
 * promedio de compra y venta; Dólar Blue = venta; de este momento. null para pesos.
 */
export function currencyQuote(currency: string, info: ExchangeRateInfo | null): { rate: number; basis: string } | null {
  const mode = currency === 'USD_OFICIAL' ? 'oficial' : currency === 'USD_BLUE' ? 'blue' : null
  const pair = mode && info ? info[mode] : null
  if (!mode || !pair) return null
  const rule: ExchangeRateRule = mode === 'blue' ? 'sell' : 'avg'
  const value = rule === 'sell' ? pair.venta : pair.promedio ?? Math.round((pair.compra + pair.venta) * 50) / 100
  return value > 0 ? { rate: value, basis: `Dólar ${mode} · ${RULE_NAMES[rule]}` } : null
}

/** Cotización vigente del sistema (ver /api/exchange-rate). */
export async function fetchExchangeRate(): Promise<ExchangeRateInfo | null> {
  const token = localStorage.getItem(TOKEN_KEY)
  if (!token) return null
  try {
    const res = await fetch('/api/exchange-rate', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' })
    return res.ok ? await res.json() : null
  } catch {
    return null
  }
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const token = localStorage.getItem(TOKEN_KEY)
  const res = await fetch(path, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    cache: 'no-store',
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error || `Error ${res.status}`)
  return json as T
}

/** Guarda la cotización (sólo administración): oficial / blue con un criterio, o valor manual. */
export function saveExchangeRate(mode: ExchangeRateMode, rule: ExchangeRateRule, manual: number | null): Promise<ExchangeRateInfo> {
  return api('/api/exchange-rate', { method: 'PUT', body: JSON.stringify({ mode, rule, manual }) })
}

/** «Actualizar ahora»: el servidor consulta la fuente en el momento. */
export function updateExchangeRateNow(): Promise<ExchangeRateInfo> {
  return api('/api/exchange-rate/update', { method: 'POST' })
}

export type ExchangeRateHistoryRow = {
  id: number
  at: string
  kind: 'lectura' | 'actualizacion' | 'fallida' | 'parcial-oficial' | 'parcial-blue' | 'criterio' | 'manual'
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

/** Historial de cotizaciones (del más nuevo al más viejo). `all` = todo, para la planilla CSV. */
export function fetchExchangeRateHistory(all = false): Promise<{ total: number; rows: ExchangeRateHistoryRow[] }> {
  return api(`/api/exchange-rate/history${all ? '?all=1' : '?limit=500'}`)
}

// ---------- Cotización compartida por toda la app (barra superior, buscador, reservas) ----------

// La fuente se consulta cada 30 minutos en el servidor, pero administración puede cambiar la
// configuración en cualquier momento: cada pantalla vuelve a pedir el valor vigente cada 2
// minutos (el servidor responde de su caché, sin consultar la fuente), al volver a la pestaña
// y al entrar a otra pantalla, para que todos los usuarios usen el mismo valor.
const SYNC_MS = 2 * 60 * 1000
const FRESH_MS = 30 * 1000 // al entrar a una pantalla: si se pidió hace menos de esto, no se repite
let shared: ExchangeRateInfo | null = null
let sharedLoaded = false
let lastFetch = 0
let inflight: Promise<ExchangeRateInfo | null> | null = null
let timer: ReturnType<typeof setTimeout> | null = null
const listeners = new Set<() => void>()

const notify = () => listeners.forEach(l => l())

/** Próxima sincronización: en 2 minutos, o antes si el servidor lee la fuente antes. */
function schedule() {
  if (timer) clearTimeout(timer)
  if (!listeners.size) return
  const next = shared?.nextCheckAt ? new Date(shared.nextCheckAt).getTime() - Date.now() + 5000 : SYNC_MS
  timer = setTimeout(() => void refreshExchangeRate(), Math.min(SYNC_MS, Math.max(15_000, next)))
}

/** Vuelve a pedir la cotización al servidor y avisa a todas las pantallas que la muestran. */
export function refreshExchangeRate(): Promise<ExchangeRateInfo | null> {
  if (!inflight) {
    inflight = fetchExchangeRate()
      .then(r => {
        lastFetch = Date.now()
        if (r || !shared) shared = r // si falla, se sigue mostrando la última
        return shared
      })
      .finally(() => {
        sharedLoaded = true
        inflight = null
        notify()
        schedule()
      })
  }
  return inflight
}

/** Después de que administración la cambia o de «Actualizar ahora». */
export function setSharedExchangeRate(r: ExchangeRateInfo) {
  shared = r
  sharedLoaded = true
  lastFetch = Date.now()
  notify()
  schedule()
}

/**
 * Cotización vigente (la de Configuración → Cotización del dólar): un solo valor para toda
 * la app, sincronizado con el servidor cada 2 minutos, al volver a la pestaña y al entrar a
 * una pantalla. Ninguna pantalla consulta otra fuente.
 */
export function useExchangeRate(): { info: ExchangeRateInfo | null; loaded: boolean } {
  const [, setTick] = useState(0)
  useEffect(() => {
    const l = () => setTick(t => t + 1)
    listeners.add(l)
    const stale = () => !sharedLoaded || Date.now() - lastFetch > FRESH_MS
    if (stale()) void refreshExchangeRate()
    else schedule()
    const onVisible = () => { if (document.visibilityState === 'visible' && stale()) void refreshExchangeRate() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      listeners.delete(l)
      document.removeEventListener('visibilitychange', onVisible)
      if (!listeners.size && timer) clearTimeout(timer)
    }
  }, [])
  return { info: shared, loaded: sharedLoaded }
}

/** Datos para quoteStay (availability.ts), leídos una vez para todas las vistas. */
export function loadAvailabilityData(usdArs: number | null): AvailabilityData {
  return {
    rates: loadRates(),
    reservations: loadReservations(),
    categories: loadChargeCategories(),
    petCharge: loadPetCharge(),
    plans: loadRatePlans(),
    usdArs,
  }
}
