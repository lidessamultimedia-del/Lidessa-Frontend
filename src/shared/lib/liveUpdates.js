import { useEffect, useRef } from 'react'
import { apiGetChanges, onApiMutation, mutationStamp } from './api'

// Mantiene al día todas las vistas sin recargar la página.
//
// Cada pocos segundos pregunta a la API qué áreas cambiaron (GET
// /api/changes: un contador por área, sin tocar la base). Si el contador de un
// área subió, los contextos suscritos a ella vuelven a pedir sus datos. También
// pregunta de inmediato al volver a la pestaña, al recuperar la conexión y
// cuando esta u otra pestaña del mismo navegador guarda algo.
const POLL_MS = 6000
// Si la API publicada todavía no tiene /api/changes (404), se refresca todo
// con esta frecuencia.
const FALLBACK_MS = 60000
const CHANNEL = 'lidessa-data'

const subscribers = new Set() // { areas: string[], run: () => void }
let versions = null
let timer = null
let checking = false
let checkAgain = false
let lastFallback = 0
let channel = null
let stopListening = null

function notify(changedAreas) {
  subscribers.forEach(s => {
    if (!changedAreas || s.areas.some(a => changedAreas.includes(a))) s.run()
  })
}

async function check() {
  if (checking) { checkAgain = true; return }
  checking = true
  try {
    const next = await apiGetChanges()
    if (next) {
      const previous = versions
      versions = next
      if (previous) {
        const changed = Object.keys(next).filter(area => next[area] !== previous[area])
        if (changed.length) notify(changed)
      }
    } else if (Date.now() - lastFallback >= FALLBACK_MS) {
      if (lastFallback) notify(null)
      lastFallback = Date.now()
    }
  } catch { /* sin conexión: se reintenta en la próxima vuelta */ } finally {
    checking = false
    if (checkAgain) { checkAgain = false; check() }
  }
}

function checkIfVisible() {
  if (document.visibilityState === 'visible') check()
}

function start() {
  timer = setInterval(checkIfVisible, POLL_MS)
  document.addEventListener('visibilitychange', checkIfVisible)
  window.addEventListener('focus', checkIfVisible)
  window.addEventListener('online', checkIfVisible)
  if (typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel(CHANNEL)
    channel.onmessage = () => check()
  }
  const offMutation = onApiMutation(() => {
    channel?.postMessage('changed')
    check()
  })
  stopListening = () => {
    clearInterval(timer)
    document.removeEventListener('visibilitychange', checkIfVisible)
    window.removeEventListener('focus', checkIfVisible)
    window.removeEventListener('online', checkIfVisible)
    channel?.close()
    channel = null
    offMutation()
    versions = null
    lastFallback = 0
  }
  check()
}

// Ejecuta `refresh` cada vez que cambia alguna de las `areas` en el servidor.
// Si llegan varios avisos mientras uno está en curso, se hace una sola vuelta más.
export function useLiveUpdates(areas, refresh) {
  const refreshRef = useRef(refresh)
  useEffect(() => { refreshRef.current = refresh })

  const key = areas.join(',')
  useEffect(() => {
    let running = false
    let again = false
    let active = true
    async function run() {
      if (running) { again = true; return }
      running = true
      try { await refreshRef.current() } catch { /* se conserva lo que ya se veía */ }
      running = false
      if (again && active) { again = false; run() }
    }
    const subscriber = { areas: key.split(','), run }
    subscribers.add(subscriber)
    if (subscribers.size === 1) start()
    return () => {
      active = false
      subscribers.delete(subscriber)
      if (subscribers.size === 0) { stopListening?.(); stopListening = null }
    }
  }, [key])
}

// Pide datos y descarta la respuesta si mientras tanto se guardó algo: así una
// lista pedida justo antes de un cambio no lo "deshace" en pantalla.
export async function fetchFresh(fetcher) {
  let data
  for (let i = 0; i < 3; i++) {
    const stamp = mutationStamp()
    data = await fetcher()
    if (stamp === mutationStamp()) break
  }
  return data
}
