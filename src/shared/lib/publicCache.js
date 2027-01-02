// Última versión de los datos PÚBLICOS (catálogo, servicios, blog...), guardada
// en el navegador para mostrarla al instante mientras llega la del servidor.
// Nunca se guarda aquí nada que dependa de una sesión.
const PREFIX = 'lidessa_cache_v1_'

export function readPublicCache(key) {
  try {
    return JSON.parse(localStorage.getItem(PREFIX + key) ?? 'null')
  } catch {
    return null
  }
}

export function writePublicCache(key, data) {
  try { localStorage.setItem(PREFIX + key, JSON.stringify(data)) } catch { /* sin almacenamiento */ }
}
