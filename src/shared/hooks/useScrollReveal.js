import { useEffect, useRef } from 'react'

export function useScrollReveal(className = 'reveal') {
  const containerRef = useRef(null)

  useEffect(() => {
    const selector = `.${className}`
    const root = containerRef.current ?? document.body

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('visible')
            observer.unobserve(entry.target)
          }
        })
      },
      { threshold: 0.12, rootMargin: '0px 0px -40px 0px' }
    )

    root.querySelectorAll(selector).forEach((el) => observer.observe(el))

    // Contenido que llega después del primer render (p. ej. productos de una
    // tienda cargados por API) no existe todavía cuando este efecto corre la
    // primera vez, así que nunca lo observa el IntersectionObserver de
    // arriba y se queda invisible para siempre (opacity 0 del CSS de
    // `.reveal`/`.reveal-scale`). Este observer de mutaciones detecta esos
    // elementos nuevos y los suma a la observación.
    const mutationObserver = new MutationObserver(() => {
      root.querySelectorAll(selector).forEach((el) => {
        if (!el.classList.contains('visible')) observer.observe(el)
      })
    })
    mutationObserver.observe(root, { childList: true, subtree: true })

    return () => {
      observer.disconnect()
      mutationObserver.disconnect()
    }
  }, [className])

  return containerRef
}

export function useElementReveal() {
  const ref = useRef(null)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          el.classList.add('visible')
          observer.disconnect()
        }
      },
      { threshold: 0.15 }
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  return ref
}
