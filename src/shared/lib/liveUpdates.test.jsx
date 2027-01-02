import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act, cleanup } from '@testing-library/react'
import { useLiveUpdates } from './liveUpdates'
import { apiCreateSupplyProduct, apiUpdateSiteSettings, toThumbUrl } from './api'

let changes
const json = (data, status = 200) => ({ ok: status < 400, status, json: async () => data })

beforeEach(() => {
  vi.useFakeTimers()
  changes = { supplies: 'a-0', blog: 'a-0' }
  vi.stubGlobal('fetch', vi.fn(async url => (url.endsWith('/api/changes') ? (changes ? json(changes) : json(null, 404)) : json({}))))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers() })

const wait = ms => act(() => vi.advanceTimersByTimeAsync(ms))

describe('useLiveUpdates', () => {
  it('refresca solo el área que cambió en el servidor', async () => {
    const supplies = vi.fn(), blog = vi.fn()
    renderHook(() => { useLiveUpdates(['supplies'], supplies); useLiveUpdates(['blog'], blog) })
    await wait(7000)
    expect(supplies).not.toHaveBeenCalled()

    changes = { supplies: 'a-1', blog: 'a-0' }
    await wait(7000)
    expect(supplies).toHaveBeenCalledTimes(1)
    expect(blog).not.toHaveBeenCalled()
  })

  it('después de guardar algo consulta de inmediato, sin esperar el intervalo', async () => {
    const supplies = vi.fn()
    renderHook(() => useLiveUpdates(['supplies'], supplies))
    await wait(10)
    changes = { supplies: 'a-1', blog: 'a-0' }
    await act(async () => { await apiUpdateSiteSettings({}, 't') })
    await wait(10)
    expect(supplies).toHaveBeenCalledTimes(1)
  })

  it('si la API no tiene /api/changes refresca cada minuto', async () => {
    changes = null
    const supplies = vi.fn()
    renderHook(() => useLiveUpdates(['supplies'], supplies))
    await wait(50000)
    expect(supplies).not.toHaveBeenCalled()
    await wait(20000)
    expect(supplies).toHaveBeenCalledTimes(1)
  })

  it('al desmontar deja de consultar', async () => {
    const { unmount } = renderHook(() => useLiveUpdates(['supplies'], vi.fn()))
    await wait(10)
    unmount()
    const calls = fetch.mock.calls.length
    await wait(30000)
    expect(fetch.mock.calls.length).toBe(calls)
  })
})

describe('toThumbUrl', () => {
  it('pide a Cloudinary una versión liviana y no toca las demás rutas', () => {
    expect(toThumbUrl('https://res.cloudinary.com/x/image/upload/v1/lidessa/a.jpg', 300))
      .toBe('https://res.cloudinary.com/x/image/upload/f_auto,q_auto,c_limit,w_300/v1/lidessa/a.jpg')
    expect(toThumbUrl('/assets/insumos.png')).toBe('/assets/insumos.png')
    expect(toThumbUrl(null)).toBe('')
  })
})

describe('doble clic al guardar', () => {
  it('dos peticiones iguales a la vez se envían una sola vez', async () => {
    const posts = () => fetch.mock.calls.filter(([, o]) => o?.method === 'POST').length
    await Promise.all([apiCreateSupplyProduct({ name: 'x' }, 't'), apiCreateSupplyProduct({ name: 'x' }, 't')])
    expect(posts()).toBe(1)
    await apiCreateSupplyProduct({ name: 'x' }, 't')
    expect(posts()).toBe(2)
  })
})
