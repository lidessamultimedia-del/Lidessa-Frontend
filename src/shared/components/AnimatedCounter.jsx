import { useEffect, useRef, useState } from 'react'

export default function AnimatedCounter({ target, suffix = '', prefix = '', duration = 1800, style }) {
  const [count, setCount] = useState(0)
  const [visible, setVisible] = useState(false)
  const ref = useRef(null)
  const shown = useRef(0)

  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return
      setVisible(true)
      observer.disconnect()
    }, { threshold: 0.5 })
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [])

  // Cada vez que cambia el valor, sigue contando desde el número que se ve:
  // los datos llegan después de mostrarse la tarjeta y se actualizan solos.
  useEffect(() => {
    if (!visible) return
    const from = shown.current
    const startTime = performance.now()
    let frame = requestAnimationFrame(function tick(now) {
      const progress = Math.min(Math.max(now - startTime, 0) / duration, 1)
      const eased = 1 - Math.pow(1 - progress, 3)
      shown.current = progress === 1 ? target : Math.round(from + (target - from) * eased)
      setCount(shown.current)
      if (progress < 1) frame = requestAnimationFrame(tick)
    })
    return () => cancelAnimationFrame(frame)
  }, [visible, target, duration])

  return (
    <span ref={ref} style={style}>
      {prefix}{count.toLocaleString('es-CO')}{suffix}
    </span>
  )
}
