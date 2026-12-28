/**
 * Acceso al sistema. La portada (/) es la página pública de la empresa; el login está en una
 * URL que no se enlaza desde ningún lado. Las páginas internas sin sesión vuelven a la portada.
 */
export const LOGIN_PATH = '/login'

/** Página a la que se vuelve después de iniciar sesión: sólo rutas internas (nunca otro sitio). */
export function safeNext(next: string | null | undefined): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return '/dashboard'
  if (next === '/' || next.startsWith(LOGIN_PATH)) return '/dashboard'
  return next
}

/** URL de acceso que, al ingresar, vuelve a `path`. */
export function loginUrl(path?: string | null): string {
  const next = path && path !== '/' && !path.startsWith(LOGIN_PATH) ? `?next=${encodeURIComponent(path)}` : ''
  return LOGIN_PATH + next
}
