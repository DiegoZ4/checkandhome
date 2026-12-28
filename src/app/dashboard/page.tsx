'use client'

import { useState, useEffect } from 'react'
import { Building2, Users, Calendar, DollarSign, Package, TrendingUp, LogOut, Receipt, Home, Building, BarChart } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import ChannelStatusWidget from '@/components/ChannelStatusWidget'
import Navbar from '@/components/Navbar'
import { decodeTokenPayload } from '@/lib/cloudSync'
import { loginUrl } from '@/lib/access'

export default function DashboardPage() {
  const router = useRouter()
  // CloudSyncGate monta las páginas sólo en el navegador: se puede leer localStorage acá.
  const [isLoggedIn] = useState(() => {
    const storedToken = localStorage.getItem('checkAndPointToken')
    const tokenData = storedToken && localStorage.getItem('checkAndPointUser') ? decodeTokenPayload(storedToken) : null
    return !!tokenData?.exp && tokenData.exp > Date.now() / 1000
  })

  // Cargar estadísticas reales
  useEffect(() => {
    if (isLoggedIn) {
      // Este efecto se ejecuta cuando el usuario está logueado
      // Los datos se cargan dinámicamente desde localStorage
    }
  }, [isLoggedIn])

  // Obtener estadísticas reales
  const getStats = () => {
    try {
      const units = JSON.parse(localStorage.getItem('checkAndPointUnits') || '[]')
      const bookings = JSON.parse(localStorage.getItem('checkAndPointBookings') || '[]')
      const expenses = JSON.parse(localStorage.getItem('checkAndPointExpenses') || '[]')
      const inventory = JSON.parse(localStorage.getItem('checkAndPointInventory') || '[]')
      
      const confirmedBookings = bookings.filter((b: any) => b.status === 'CONFIRMED')
      const currentDate = new Date()
      const currentMonth = currentDate.getMonth()
      const currentYear = currentDate.getFullYear()
      
      const monthlyExpenses = expenses
        .filter((e: any) => {
          const expenseDate = new Date(e.date)
          return expenseDate.getMonth() === currentMonth && expenseDate.getFullYear() === currentYear
        })
        .reduce((sum: number, e: any) => sum + e.amount, 0)
      
      const lowStockItems = inventory.filter((i: any) => i.currentStock <= i.minStock)
      
      return {
        totalUnits: units.length,
        activeBookings: confirmedBookings.length,
        monthlyExpenses: monthlyExpenses,
        lowStockItems: lowStockItems.length
      }
    } catch (error) {
      return {
        totalUnits: 0,
        activeBookings: 0,
        monthlyExpenses: 0,
        lowStockItems: 0
      }
    }
  }

  const stats = isLoggedIn ? getStats() : { totalUnits: 0, activeBookings: 0, monthlyExpenses: 0, lowStockItems: 0 }
  // Sin sesión vigente (vencida o inválida): a la página de acceso, volviendo al panel.
  useEffect(() => {
    if (isLoggedIn) return
    localStorage.removeItem('checkAndPointToken')
    localStorage.removeItem('checkAndPointUser')
    router.replace(loginUrl('/dashboard'))
  }, [isLoggedIn, router])

  // Mostrar spinner mientras verifica autenticación
  if (!isLoggedIn) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="text-center">
          <Building2 className="h-12 w-12 text-indigo-600 mx-auto animate-pulse" />
          <p className="mt-2 text-gray-600">Verificando sesión...</p>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <Navbar title="Panel de Control Check and Home" />

      {/* Dashboard Content */}
      <main className="max-w-7xl mx-auto py-6 sm:px-6 lg:px-8">
        {/* Stats Overview */}
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4 mb-8">
          <div className="bg-white overflow-hidden shadow rounded-lg">
            <div className="p-5">
              <div className="flex items-center">
                <div className="flex-shrink-0">
                  <Building2 className="h-6 w-6 text-gray-400" />
                </div>
                <div className="ml-5 w-0 flex-1">
                  <dl>
                    <dt className="text-sm font-medium text-gray-500 truncate">Total Propiedades</dt>
                    <dd className="text-lg font-medium text-gray-900">{stats.totalUnits}</dd>
                  </dl>
                </div>
              </div>
            </div>
          </div>

          <div className="bg-white overflow-hidden shadow rounded-lg">
            <div className="p-5">
              <div className="flex items-center">
                <div className="flex-shrink-0">
                  <Calendar className="h-6 w-6 text-gray-400" />
                </div>
                <div className="ml-5 w-0 flex-1">
                  <dl>
                    <dt className="text-sm font-medium text-gray-500 truncate">Reservas Confirmadas</dt>
                    <dd className="text-lg font-medium text-gray-900">{stats.activeBookings}</dd>
                  </dl>
                </div>
              </div>
            </div>
          </div>

          <div className="bg-white overflow-hidden shadow rounded-lg">
            <div className="p-5">
              <div className="flex items-center">
                <div className="flex-shrink-0">
                  <Receipt className="h-6 w-6 text-gray-400" />
                </div>
                <div className="ml-5 w-0 flex-1">
                  <dl>
                    <dt className="text-sm font-medium text-gray-500 truncate">Gastos del Mes</dt>
                    <dd className="text-lg font-medium text-gray-900">${stats.monthlyExpenses.toFixed(2)}</dd>
                  </dl>
                </div>
              </div>
            </div>
          </div>

          <div className="bg-white overflow-hidden shadow rounded-lg">
            <div className="p-5">
              <div className="flex items-center">
                <div className="flex-shrink-0">
                  <Package className={`h-6 w-6 ${stats.lowStockItems > 0 ? 'text-red-500' : 'text-gray-400'}`} />
                </div>
                <div className="ml-5 w-0 flex-1">
                  <dl>
                    <dt className="text-sm font-medium text-gray-500 truncate">Productos Stock Bajo</dt>
                    <dd className={`text-lg font-medium ${stats.lowStockItems > 0 ? 'text-red-600' : 'text-gray-900'}`}>{stats.lowStockItems}</dd>
                  </dl>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Quick Actions */}
        <div className="bg-white shadow rounded-lg mb-8">
          <div className="px-4 py-5 sm:p-6">
            <h3 className="text-lg leading-6 font-medium text-gray-900 mb-4">Acciones Rápidas</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <Link href="/units/new" className="flex items-center p-4 bg-blue-50 rounded-lg hover:bg-blue-100">
                <Building2 className="h-8 w-8 text-blue-600 mr-3" />
                <div>
                  <p className="text-sm font-medium text-blue-900">Agregar Propiedad</p>
                  <p className="text-sm text-blue-700">Nueva unidad de alquiler</p>
                </div>
              </Link>

              <Link href="/bookings/new" className="flex items-center p-4 bg-green-50 rounded-lg hover:bg-green-100">
                <Calendar className="h-8 w-8 text-green-600 mr-3" />
                <div>
                  <p className="text-sm font-medium text-green-900">Nueva Reserva</p>
                  <p className="text-sm text-green-700">Crear reservación</p>
                </div>
              </Link>

              <Link href="/rates" className="flex items-center p-4 bg-indigo-50 rounded-lg hover:bg-indigo-100">
                <Calendar className="h-8 w-8 text-indigo-600 mr-3" />
                <div>
                  <p className="text-sm font-medium text-indigo-900">Ver Calendario</p>
                  <p className="text-sm text-indigo-700">Tarifas y disponibilidad</p>
                </div>
              </Link>

              {/* Acciones de Gastos y Configuración ocultas (app al ~50%) */}
            </div>
          </div>
        </div>

        {/* Channel Manager Status */}
        <div className="mb-8">
          <ChannelStatusWidget />
        </div>

        {/* Recent Bookings */}
        <div className="bg-white shadow rounded-lg">
          <div className="px-4 py-5 sm:p-6">
            <h3 className="text-lg leading-6 font-medium text-gray-900 mb-4">Reservas Recientes</h3>
            <div className="flow-root">
              <div className="text-sm text-gray-500">No hay reservas aún. Comienza agregando algunas propiedades y aceptando reservaciones.</div>
            </div>
          </div>
        </div>
      </main>
    </div>
  )
}