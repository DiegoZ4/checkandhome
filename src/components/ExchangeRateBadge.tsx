'use client'

import { useState, type ReactNode } from 'react'
import Link from 'next/link'
import { DollarSign } from 'lucide-react'
import { canCurrent } from '@/lib/permissions'
import { RULE_NAMES, useExchangeRate } from '@/lib/exchangeRate'

const fmt = (v: number) => v.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const time = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : ''

/**
 * Cotización del dólar en la barra superior (todas las pantallas con sesión): la vigente
 * de Configuración → Cotización del dólar (oficial / blue de dolarapi.com o valor manual).
 * Se actualiza sola cada 30 minutos. Para administración es un enlace a esa página.
 */
export default function ExchangeRateBadge({ className = '' }: { className?: string }) {
  const { info, loaded } = useExchangeRate()
  const [canConfig] = useState(() => canCurrent('admin.manage'))
  if (!loaded) return null

  const wrap = (cls: string, children: ReactNode, title?: string) =>
    canConfig ? (
      <Link href="/settings/dolar" title={title} className={`${cls} ${className}`}>{children}</Link>
    ) : (
      <span title={title} className={`${cls} ${className}`}>{children}</span>
    )

  if (!info?.rate) {
    return wrap(
      'items-center gap-1 rounded-full bg-amber-50 px-3 py-1 text-xs text-amber-700',
      <><DollarSign className="h-3.5 w-3.5" /> Sin cotización</>,
    )
  }
  const manual = info.mode === 'manual'
  const pair = info.mode === 'blue' ? info.blue : info.oficial
  const label = manual ? 'Dólar (manual)' : `Dólar ${info.mode}`
  const title = manual
    ? 'Valor manual cargado por administración'
    : `Dólar ${info.mode} (dolarapi.com) · ${RULE_NAMES[info.rule || 'avg']}` +
      (pair ? `: compra $ ${fmt(pair.compra)} · venta $ ${fmt(pair.venta)}` : '') +
      (pair?.updatedAt ? `\nActualizado ${time(pair.updatedAt)} hs · próxima actualización ${time(info.nextCheckAt)} hs` : '') +
      (info.lastFailed
        ? '\nLa última consulta falló: se usa la última lectura correcta.'
        : info.failedSources?.includes(info.mode as 'oficial' | 'blue')
          ? `\nNo se pudo leer el dólar ${info.mode} en la última consulta: se usa su último valor válido.`
          : '')
  return wrap(
    `items-center gap-1.5 rounded-full bg-green-50 px-3 py-1 text-xs text-green-800 ${canConfig ? 'hover:bg-green-100' : ''}`,
    <>
      <DollarSign className="h-3.5 w-3.5" />
      <span>
        {label} <b className="text-sm">$ {fmt(info.rate)}</b>
      </span>
      {!manual && pair?.updatedAt && <span className="text-green-700/70">· {time(pair.updatedAt)} hs</span>}
    </>,
    title,
  )
}
