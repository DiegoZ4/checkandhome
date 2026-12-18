import { Home } from 'lucide-react'

// Ficha que no existe, eliminada, deshabilitada o de una cochera.
export default function PublicPropertyNotFound() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-white px-4 text-center text-gray-900">
      <span className="flex h-11 w-11 items-center justify-center rounded-lg bg-indigo-600 text-white">
        <Home className="h-6 w-6" aria-hidden />
      </span>
      <p className="mt-3 text-base font-semibold">Check and Home</p>
      <p className="text-[10px] font-medium uppercase tracking-[0.2em] text-gray-500">Alquileres temporarios</p>
      <h1 className="mt-8 text-xl font-semibold">Esta ficha no está disponible</h1>
      <p className="mt-2 max-w-sm text-sm text-gray-600">El alojamiento no existe o ya no se ofrece. Consultá con quien te compartió el enlace.</p>
    </div>
  )
}
