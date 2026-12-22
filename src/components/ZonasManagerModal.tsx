'use client'

import { useEffect, useMemo, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import Modal from '@/components/Modal'
import { pullFromServer } from '@/lib/cloudSync'
import { getZonaList, loadProperties, saveZonaList, ZONA_MAX_LENGTH, zonaKey } from '@/lib/properties'
import { loadChargeCategories } from '@/lib/chargeCategories'

interface Usage { properties: number; categories: number }

/** Cuántos alojamientos / cocheras activos y categorías de servicio usan cada zona. */
function usageByZona(): Map<string, Usage> {
  const map = new Map<string, Usage>()
  const get = (z: string) => {
    const k = zonaKey(z)
    if (!map.has(k)) map.set(k, { properties: 0, categories: 0 })
    return map.get(k)!
  }
  for (const p of loadProperties()) if (!p.eliminado && p.zona?.trim()) get(p.zona).properties++
  for (const c of loadChargeCategories()) if (c.type === 'servicio' && c.zona?.trim()) get(c.zona).categories++
  return map
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

function usageText(u: Usage | undefined): string {
  if (!u) return ''
  return [
    u.properties ? plural(u.properties, 'propiedad', 'propiedades') : '',
    u.categories ? plural(u.categories, 'categoría de servicio', 'categorías de servicio') : '',
  ].filter(Boolean).join(' y ')
}

/**
 * Agregar y eliminar zonas de la lista (configuración `zonas`, compartida por todos).
 * Los cambios se guardan al instante. Una zona que usa alguna propiedad o categoría de
 * servicio no se puede eliminar (nunca se cambian los datos de las propiedades).
 */
export default function ZonasManagerModal({ onClose, onChange }: {
  onClose: () => void
  onChange: (zonas: string[]) => void
}) {
  const [zonas, setZonas] = useState<string[]>(() => getZonaList())
  const [usage, setUsage] = useState<Map<string, Usage>>(() => usageByZona())
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [confirming, setConfirming] = useState<string | null>(null)
  const [blocked, setBlocked] = useState<{ zona: string; text: string } | null>(null)

  // Trae la lista y las propiedades más recientes (otro usuario pudo cambiarlas).
  useEffect(() => {
    let alive = true
    pullFromServer().catch(() => null).then(() => {
      if (!alive) return
      const fresh = getZonaList()
      setZonas(fresh)
      setUsage(usageByZona())
      onChange(fresh)
    })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const keys = useMemo(() => new Set(zonas.map(zonaKey)), [zonas])

  const commit = (list: string[]) => {
    saveZonaList(list)
    const saved = getZonaList()
    setZonas(saved)
    onChange(saved)
  }

  const add = () => {
    const z = name.replace(/\s+/g, ' ').trim()
    if (!z) return setError('Escribí el nombre de la zona.')
    if (z.length > ZONA_MAX_LENGTH) return setError(`Hasta ${ZONA_MAX_LENGTH} caracteres.`)
    if (keys.has(zonaKey(z))) {
      const existing = zonas.find(x => zonaKey(x) === zonaKey(z))
      return setError(`«${existing}» ya está en la lista.`)
    }
    commit([...zonas, z])
    setName('')
    setError('')
    setBlocked(null)
  }

  const askDelete = (z: string) => {
    const u = usage.get(zonaKey(z))
    if (u && (u.properties || u.categories)) {
      setConfirming(null)
      setBlocked({ zona: z, text: `No se puede eliminar «${z}»: la usan ${usageText(u)}. Cambiales la zona y volvé a intentarlo.` })
      return
    }
    setBlocked(null)
    setConfirming(z)
  }

  const remove = (z: string) => {
    commit(zonas.filter(x => x !== z))
    setConfirming(null)
  }

  return (
    <Modal title="Zonas" description="Agregá zonas nuevas o eliminá las que no se usan. Los cambios se guardan al instante para todos." onClose={onClose}>
      {/* Sin <form>: el modal se abre dentro del formulario de la propiedad y no debe enviarlo. */}
      <div className="flex items-start gap-2">
        <div className="flex-1">
          <label htmlFor="newZona" className="sr-only">Nueva zona</label>
          <input id="newZona" type="text" value={name} maxLength={ZONA_MAX_LENGTH + 10} autoFocus
            onChange={e => { setName(e.target.value); setError('') }}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); add() } }}
            placeholder="Nueva zona (ej: Punta Mogotes)"
            aria-invalid={!!error} aria-describedby={error ? 'newZonaError' : undefined}
            className={`block w-full rounded-md border px-3 py-2 text-sm text-gray-900 shadow-sm focus:outline-none focus:ring-1 ${error ? 'border-red-400 focus:border-red-500 focus:ring-red-500' : 'border-gray-300 focus:border-indigo-500 focus:ring-indigo-500'}`} />
          {error && <p id="newZonaError" className="mt-1 text-sm text-red-600">{error}</p>}
        </div>
        <button type="button" id="addZona" onClick={add}
          className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700">
          <Plus className="h-4 w-4" /> Agregar
        </button>
      </div>

      {blocked && <p id="zonaBlocked" role="alert" className="mt-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">{blocked.text}</p>}

      {zonas.length === 0
        ? <p className="mt-4 text-sm text-gray-500">No hay zonas cargadas.</p>
        : (
          <ul id="zonasList" className="mt-4 divide-y divide-gray-100 rounded-md border border-gray-200">
            {zonas.map(z => {
              const used = usageText(usage.get(zonaKey(z)))
              return (
                <li key={z} data-zona={z} className="flex items-center justify-between gap-3 px-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-gray-900">{z}</p>
                    <p className="text-xs text-gray-500">{used ? `En uso: ${used}` : 'Sin uso'}</p>
                  </div>
                  {confirming === z ? (
                    <div className="flex shrink-0 items-center gap-2">
                      <span className="text-sm text-gray-700">¿Eliminar?</span>
                      <button type="button" data-confirm-delete onClick={() => remove(z)}
                        className="rounded-md bg-red-600 px-2 py-1 text-xs font-medium text-white hover:bg-red-700">Eliminar</button>
                      <button type="button" onClick={() => setConfirming(null)}
                        className="rounded-md border border-gray-300 px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50">Cancelar</button>
                    </div>
                  ) : (
                    <button type="button" data-delete onClick={() => askDelete(z)} aria-label={`Eliminar zona ${z}`} title="Eliminar zona"
                      className="shrink-0 rounded-md p-1.5 text-gray-400 hover:bg-red-50 hover:text-red-600">
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </li>
              )
            })}
          </ul>
        )}

      <div className="mt-4 flex justify-end">
        <button type="button" onClick={onClose}
          className="rounded-md border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50">Listo</button>
      </div>
    </Modal>
  )
}
