'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { DollarSign } from 'lucide-react'
import { canCurrent } from '@/lib/permissions'
import { rateBasis, useExchangeRate } from '@/lib/exchangeRate'

const fmt = (v: number) => v.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const time = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : ''

/**
 * Cotización vigente del sistema (USD -> ARS) que usa el buscador para mostrar pesos. Es la
 * misma de la barra superior; se configura en Configuración → Cotización del dólar
 * (/settings/dolar, sólo administración: el enlace sólo lo ven ellos). Avisa al padre la cotización con onRate.
 */
export default function ExchangeRatePanel({ onRate }: { onRate?: (rate: number | null) => void }) {
  const { info, loaded } = useExchangeRate()
  const [canEdit] = useState(() => canCurrent('admin.manage'))

  const rate = info?.rate ?? null
  useEffect(() => {
    if (loaded) onRate?.(rate)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, rate])

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-gray-200 bg-white px-4 py-3 text-sm">
      <DollarSign className="h-4 w-4 text-indigo-600" />
      {!loaded ? (
        <span className="text-gray-500">Consultando cotización…</span>
      ) : info?.rate ? (
        <span className="text-gray-700">
          Cotización: <b>USD 1 = $ {fmt(info.rate)}</b>{' '}
          <span className="text-gray-500">
            ({rateBasis(info)}
            {info.mode !== 'manual' && info.sourceAt && ` · actualizado ${time(info.sourceAt)} hs, se actualiza cada ${info.refreshMinutes ?? 30} minutos`})
          </span>
        </span>
      ) : (
        <span className="text-amber-700">No se pudo obtener la cotización del dólar: los importes en pesos no están disponibles.</span>
      )}
      {canEdit && (
        <Link href="/settings/dolar" className="font-medium text-indigo-600 hover:text-indigo-800">
          Configurar
        </Link>
      )}
    </div>
  )
}
