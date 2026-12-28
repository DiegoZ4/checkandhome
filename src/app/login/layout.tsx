import type { Metadata } from 'next'

// URL de acceso privada: que no la indexen los buscadores.
export const metadata: Metadata = {
  title: 'Iniciar sesión | Check and Home',
  robots: { index: false, follow: false },
}

export default function LoginLayout({ children }: { children: React.ReactNode }) {
  return children
}
