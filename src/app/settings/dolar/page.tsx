'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { DollarSign, Download, ExternalLink, RefreshCw } from 'lucide-react'
import Navbar from '@/components/Navbar'
import { canCurrent } from '@/lib/permissions'
import {
  MODE_NAMES,
  RULE_NAMES,
  fetchExchangeRateHistory,
  rateBasis,
  saveExchangeRate,
  setSharedExchangeRate,
  updateExchangeRateNow,
  useExchangeRate,
  type ExchangeRateHistoryRow,
  type ExchangeRateMode,
  type ExchangeRateRule,
  type QuotePair,
} from '@/lib/exchangeRate'

// Configuración → Cotización del dólar (prototipo «Cotizacion_Check_and_Point_V3»).
// Configuración centralizada del tipo de cambio para toda la web. Sólo administración
// (admin.manage) entra (PermissionGate) y elige el origen / criterio o carga un valor manual.

const nf = new Intl.NumberFormat('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const num = (v: number | null | undefined) => (v == null ? '—' : nf.format(v))
/** Fecha y hora de Argentina: "03/12/2026 10:30". */
const clock = (iso: string | null | undefined) =>
  iso
    ? new Date(iso).toLocaleString('es-AR', {
        timeZone: 'America/Argentina/Buenos_Aires',
        day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      })
    : '—'
const avg = (c: number | null, v: number | null) => (c != null && v != null ? Math.round((c + v) * 50) / 100 : null)
const ruleValue = (p: QuotePair | null | undefined, rule: ExchangeRateRule) =>
  !p ? null : rule === 'buy' ? p.compra : rule === 'sell' ? p.venta : avg(p.compra, p.venta)

const KIND_NAMES: Record<ExchangeRateHistoryRow['kind'], string> = {
  lectura: 'Lectura automática',
  actualizacion: 'Actualización manual',
  fallida: 'Consulta fallida',
  'parcial-oficial': 'Lectura parcial (falló el oficial)',
  'parcial-blue': 'Lectura parcial (falló el blue)',
  criterio: 'Cambio de criterio',
  manual: 'Carga manual',
}
const HEADERS = [
  'Registro (Argentina)', 'Movimiento', 'Usuario', 'Lectura de la fuente',
  'Oficial compra', 'Oficial venta', 'Oficial promedio',
  'Blue compra', 'Blue venta', 'Blue promedio',
  'Origen aplicado', 'Criterio', 'ARS por USD',
]
const fields = (r: ExchangeRateHistoryRow) => [
  clock(r.at), KIND_NAMES[r.kind] || r.kind, r.userEmail || (r.kind === 'criterio' || r.kind === 'manual' || r.kind === 'actualizacion' ? '—' : 'Sistema'), clock(r.sourceAt),
  num(r.oficialBuy), num(r.oficialSell), num(avg(r.oficialBuy, r.oficialSell)),
  num(r.blueBuy), num(r.blueSell), num(avg(r.blueBuy, r.blueSell)),
  MODE_NAMES[r.mode] || r.mode, r.mode === 'manual' ? 'Manual' : RULE_NAMES[r.rule] || r.rule, num(r.rate),
]

function QuoteCard({ title, pair, failed }: { title: string; pair: QuotePair | null | undefined; failed?: boolean }) {
  return (
    <section className={`rounded-lg border bg-white p-5 shadow-sm ${failed ? 'border-amber-300' : 'border-gray-200'}`}>
      <h2 className="text-lg font-semibold text-gray-900">{title}</h2>
      <div className="mt-3 grid grid-cols-3 gap-3">
        {([['Compra', pair?.compra], ['Venta', pair?.venta], ['Promedio', avg(pair?.compra ?? null, pair?.venta ?? null)]] as const).map(([label, v]) => (
          <div key={label}>
            <span className="block text-xs text-gray-500">{label}</span>
            <b className="text-lg text-gray-900 sm:text-2xl">{num(v)}</b>
          </div>
        ))}
      </div>
      {pair && (
        <p className="mt-3 text-xs text-gray-500">
          Leído {clock(pair.updatedAt)}
          {pair.publishedAt && <> · Publicado por la fuente {clock(pair.publishedAt)}</>}
        </p>
      )}
      {failed && (
        <p className="mt-1 text-xs text-amber-700">No se pudo leer en la última consulta: se muestra el último valor válido.</p>
      )}
    </section>
  )
}

export default function ExchangeRatePage() {
  const { info, loaded } = useExchangeRate()
  const [canEdit] = useState(() => canCurrent('admin.manage'))
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  // Formulario: mientras no se toque, muestra la configuración vigente.
  const [draft, setDraft] = useState<null | { mode: ExchangeRateMode; rule: ExchangeRateRule; manual: string }>(null)
  const form = draft ?? { mode: info?.mode ?? 'oficial', rule: info?.rule ?? 'avg', manual: info?.manual ? String(info.manual) : '' }
  const patch = (p: Partial<typeof form>) => setDraft({ ...form, ...p })
  const manualValue = parseFloat(form.manual)
  const previewRate = form.mode === 'manual' ? (manualValue > 0 ? manualValue : null) : ruleValue(info?.[form.mode], form.rule)
  const manualInvalid = form.mode === 'manual' && form.manual.trim() !== '' && !(manualValue > 0)
  // Sin cambios respecto de la configuración guardada: no hay nada que guardar.
  const unchanged =
    !!info &&
    form.mode === info.mode &&
    (form.mode === 'manual' ? manualValue === info.manual : form.rule === info.rule)

  // Historial (se vuelve a pedir cuando hay una lectura nueva).
  const [history, setHistory] = useState<{ total: number; rows: ExchangeRateHistoryRow[] } | null>(null)
  const [historyError, setHistoryError] = useState('')
  const reloadHistory = () =>
    fetchExchangeRateHistory()
      .then(h => { setHistory(h); setHistoryError('') })
      .catch(err => setHistoryError((err as Error).message))
  useEffect(() => {
    void reloadHistory()
  }, [info?.checkedAt, info?.mode, info?.rule, info?.rate])

  const updateNow = async () => {
    if (busy) return
    setBusy(true)
    setNotice('')
    try {
      const before = info?.checkedAt
      const r = await updateExchangeRateNow()
      setSharedExchangeRate(r) // barra superior, buscador y reservas
      setNotice(
        before && r.checkedAt === before
          ? 'La fuente se consultó hace menos de 30 segundos; se muestra esa lectura.'
          : r.lastFailed
            ? 'Falló la consulta a la fuente. Se conserva la última cotización válida.'
            : r.failedSources?.length
              ? `Lectura registrada, pero no se pudo leer el dólar ${r.failedSources.join(' ni el ')}: se conserva su último valor válido.`
              : 'Lectura registrada.',
      )
      await reloadHistory()
    } catch (err) {
      setNotice((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const apply = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!previewRate) return
    setBusy(true)
    setNotice('')
    try {
      const r = await saveExchangeRate(form.mode, form.rule, form.mode === 'manual' ? manualValue : null)
      setSharedExchangeRate(r)
      setDraft(null)
      setNotice('Configuración guardada y registrada en el historial.')
      await reloadHistory()
    } catch (err) {
      setNotice((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const exportCsv = async () => {
    try {
      const { rows } = await fetchExchangeRateHistory(true)
      const csv = [HEADERS, ...rows.map(fields)]
        .map(row => row.map(v => `"${String(v).replaceAll('"', '""')}"`).join(';'))
        .join('\r\n')
      const url = URL.createObjectURL(new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8' }))
      const a = document.createElement('a')
      a.href = url
      a.download = 'Historial_cotizaciones.csv'
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 5000)
    } catch (err) {
      setNotice((err as Error).message)
    }
  }

  const inputClass = 'block w-full rounded-md border-gray-300 shadow-sm focus:border-indigo-500 focus:ring-indigo-500 sm:text-sm text-black'

  return (
    <div className="min-h-screen bg-gray-50">
      <Navbar title="Cotización del dólar - Check and Home" />
      <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
        <nav className="mb-4 text-sm text-gray-500" aria-label="Ubicación">
          <Link href="/dashboard" className="hover:text-gray-700">Inicio</Link> / Configuración / <span className="text-gray-700">Cotización del dólar</span>
        </nav>
        <div className="mb-6 flex items-center">
          <DollarSign className="mr-3 h-8 w-8 text-indigo-600" />
          <div>
            <h1 className="text-3xl font-bold text-gray-900">Cotización del dólar</h1>
            <p className="text-sm text-gray-500">Configuración centralizada del tipo de cambio para toda la web.</p>
          </div>
        </div>

        {/* Cotización vigente */}
        <section className="rounded-lg border border-indigo-200 bg-indigo-50 p-5">
          <h2 className="text-lg font-semibold text-gray-900">Cotización vigente</h2>
          <p className="mt-1 text-3xl font-bold tracking-tight text-indigo-700 sm:text-4xl">
            {!loaded ? 'Consultando…' : info?.rate ? `USD 1 = ARS ${num(info.rate)}` : 'Sin cotización vigente'}
          </p>
          {info && <p className="mt-1 text-sm text-gray-600">{rateBasis(info)}</p>}
        </section>

        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          <QuoteCard title="Dólar oficial" pair={info?.oficial} failed={info?.failedSources?.includes('oficial')} />
          <QuoteCard title="Dólar blue" pair={info?.blue} failed={info?.failedSources?.includes('blue')} />
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <small className="text-gray-500">
            Fuente: dolarapi.com · Última lectura correcta {clock(info?.sourceAt)} · Cada {info?.refreshMinutes ?? 30} minutos
          </small>
          <button
            type="button"
            onClick={updateNow}
            disabled={busy}
            className="inline-flex items-center gap-2 rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} /> Actualizar ahora
          </button>
        </div>
        {!notice && (info?.lastFailed || !!info?.failedSources?.length) && (
          <p className="mt-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
            {info.lastFailed
              ? `Falló la última consulta (${clock(info.checkedAt)}). Se conserva la última cotización válida.`
              : `En la última consulta (${clock(info.checkedAt)}) no se pudo leer el dólar ${info.failedSources!.join(' ni el ')}. Se conserva su último valor válido.`}
          </p>
        )}
        <p className="mt-2 min-h-[1.25rem] text-sm text-gray-600" role="status">{notice}</p>

        {/* Elegir cotización (sólo administración) */}
        {canEdit ? (
          <form onSubmit={apply} onInput={() => setNotice('')} className="mt-2 rounded-lg border border-gray-200 bg-white p-5 shadow-sm">
            <h2 className="text-lg font-semibold text-gray-900">Elegir cotización</h2>
            <div className="mt-3 flex flex-wrap items-end gap-4">
              <label className="min-w-[150px] flex-1 text-sm font-medium text-gray-700">
                Origen
                <select value={form.mode} onChange={e => patch({ mode: e.target.value as ExchangeRateMode })} className={`mt-1 ${inputClass}`}>
                  <option value="oficial">Dólar oficial</option>
                  <option value="blue">Dólar blue</option>
                  <option value="manual">Ingreso manual</option>
                </select>
              </label>
              {form.mode === 'manual' ? (
                <label className="min-w-[150px] flex-1 text-sm font-medium text-gray-700">
                  Pesos por USD 1
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    value={form.manual}
                    onChange={e => patch({ manual: e.target.value })}
                    className={`mt-1 ${inputClass}`}
                  />
                </label>
              ) : (
                <label className="min-w-[150px] flex-1 text-sm font-medium text-gray-700">
                  Valor a usar
                  <select value={form.rule} onChange={e => patch({ rule: e.target.value as ExchangeRateRule })} className={`mt-1 ${inputClass}`}>
                    <option value="avg">Promedio</option>
                    <option value="buy">Compra</option>
                    <option value="sell">Venta</option>
                  </select>
                </label>
              )}
              <button
                type="submit"
                disabled={busy || !previewRate || unchanged}
                className="rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                Guardar configuración
              </button>
            </div>
            <p className="mt-3 text-sm text-gray-600">
              {manualInvalid ? (
                <span className="text-red-600">Ingresá un número mayor a cero.</span>
              ) : !previewRate ? (
                form.mode === 'manual' ? 'Ingresá los pesos por USD 1.' : 'Todavía no hay lectura de esa cotización.'
              ) : unchanged ? (
                `Es la configuración vigente · USD 1 = ARS ${num(previewRate)}`
              ) : (
                `Al guardar · USD 1 = ARS ${num(previewRate)}`
              )}
            </p>
          </form>
        ) : (
          <p className="mt-2 rounded-md border border-gray-200 bg-white px-4 py-3 text-sm text-gray-500">
            Sólo administración puede cambiar el origen de la cotización.
          </p>
        )}

        {/* Historial */}
        <section className="mt-4 rounded-lg border border-gray-200 bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-semibold text-gray-900">Historial de cotizaciones</h2>
            <button
              type="button"
              onClick={exportCsv}
              disabled={!history?.total}
              className="inline-flex items-center gap-2 rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
            >
              <Download className="h-4 w-4" /> Descargar planilla CSV
            </button>
          </div>
          <p className="mt-1 text-sm text-gray-500">
            {historyError
              ? `No se pudo cargar el historial: ${historyError}`
              : history
                ? `${history.total} registro${history.total === 1 ? '' : 's'}${history.total > history.rows.length ? ` (se muestran los últimos ${history.rows.length}; la planilla los tiene todos)` : ''} · Horarios de Argentina · Importes en ARS por USD`
                : 'Cargando…'}
          </p>
          <div className="mt-3 max-h-[340px] overflow-auto">
            <table className="min-w-full text-left text-sm">
              <thead className="sticky top-0 bg-gray-50">
                <tr>
                  {HEADERS.map(h => (
                    <th key={h} className="whitespace-nowrap border-b border-gray-200 px-3 py-2 text-xs font-medium text-gray-500">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {history?.rows.map(r => (
                  <tr key={r.id} className={r.kind === 'fallida' ? 'bg-amber-50/60' : ''}>
                    {fields(r).map((v, i) => (
                      <td key={i} className="whitespace-nowrap border-b border-gray-100 px-3 py-2 text-gray-700">{v}</td>
                    ))}
                  </tr>
                ))}
                {history && !history.rows.length && (
                  <tr><td colSpan={HEADERS.length} className="px-3 py-6 text-center text-gray-500">Todavía no hay registros.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        <p className="mt-4 text-sm">
          <a href="https://dolarhoy.com/" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-indigo-600 hover:text-indigo-800">
            Consultar Dólar Hoy <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </p>
      </div>
    </div>
  )
}
