import { createContext, useContext, useState, useEffect, useRef } from 'react'
import {
  apiLogin, apiRegister, apiMe, apiChangePassword, apiUpdateMe, apiDeleteMe, apiDeleteUser, apiAdminUpdateUser, apiSetUserRole,
  apiRefresh, apiLogout, apiInviteAccount,
  apiActivateAccount, apiForgotPassword, apiResetPassword, apiGetUsers, apiAddRole,
} from '@/shared/lib/api'
import { fetchFresh, useLiveUpdates } from '@/shared/lib/liveUpdates'

const AuthContext = createContext(null)

// La sesión vive en sessionStorage a propósito: así se olvida sola al cerrar
// la pestaña/navegador en vez de quedar iniciada para siempre.
// Forma: { user: { ...datos, token, roles, activeRole }, refreshToken, expiresAt }.
const SESSION_KEY = 'lidessa_session'
const LEGACY_SESSION_KEY = 'lidessa_user'
// Se renueva el token un minuto antes de que venza.
const REFRESH_MARGIN_MS = 60 * 1000
const API_RESET_CODE_TTL_MS = 15 * 60 * 1000

function readSession() {
  try {
    return JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? 'null')
  } catch {
    return null
  }
}

function writeSession(session) {
  try {
    if (session) sessionStorage.setItem(SESSION_KEY, JSON.stringify(session))
    else sessionStorage.removeItem(SESSION_KEY)
  } catch { /* sin almacenamiento */ }
}

// Cuentas vinculadas (ver 2.2): roles con el principal primero, sin
// duplicados — mismo criterio que ToResponse en el backend.
function rolesOf(apiUser) {
  const roles = apiUser.roles?.length ? apiUser.roles : [apiUser.role]
  return [...new Set(roles)]
}

function sessionFromLogin(data) {
  const roles = rolesOf(data.user)
  return {
    user: {
      ...data.user, id: String(data.user.id), token: data.token, roles, unreadNotifications: 0,
      avatar: data.user.avatarUrl ?? null,
      documentNumber: data.user.documentNumber ?? '', address: data.user.address ?? '',
    },
    activeRole: roles[0],
    refreshToken: data.refreshToken,
    expiresAt: data.expiresAt,
  }
}

const sameEmail = (a, b) => a?.trim().toLowerCase() === b?.trim().toLowerCase()

export const ROLE_HOME = {
  admin: '/admin',
  profesor: '/profesor',
  estudiante: '/estudiante',
  cliente: '/tienda/cliente',
}

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null)
  const [initialized, setInitialized] = useState(false)
  // Cuentas de la API: se recargan de verdad cuando hay sesión de admin (ver
  // fetchKnownAccounts más abajo); mientras tanto, solo el directorio de
  // referencia y lo que esta pestaña haya creado/visto.
  const [knownAccounts, setKnownAccounts] = useState([])
  const [resetCodes, setResetCodes] = useState({})
  // El refresh token rota en cada uso: si dos llamadas lo usan a la vez (p. ej.
  // StrictMode montando dos veces el efecto de restauración), la segunda
  // fallaría y cerraría la sesión. Por eso se comparte la promesa en curso.
  const refreshInFlight = useRef(null)

  const user = session?.user ?? null
  const activeRole = session?.activeRole ?? user?.role ?? null

  useEffect(() => {
    if (initialized) writeSession(session)
  }, [session, initialized])

  // El admin necesita las cuentas reales (todas, no solo profesor/estudiante
  // como hace LMSContext para su propio directorio) para Usuarios y Roles,
  // para la lista de Clientes de Suministros, y para armar OrderFormModal.
  const sessionTokenRef = useRef(null)
  useEffect(() => { sessionTokenRef.current = user?.token ?? null }, [user?.token])
  async function refreshAccounts() {
    if (!user?.token || user.role !== 'admin') return
    const token = user.token
    const accounts = await fetchFresh(() => apiGetUsers(token))
    if (sessionTokenRef.current !== token) return
    // La lista del servidor manda: lo que ya no está allá, desaparece de aquí.
    setKnownAccounts(prev => {
      const byId = new Map(prev.map(u => [u.id, u]))
      return accounts.map(a => ({ ...byId.get(String(a.id)), ...a, id: String(a.id) }))
    })
  }
  useEffect(() => {
    refreshAccounts().catch(() => { /* el panel sigue funcionando con lo que ya había */ })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.token, user?.role])
  useLiveUpdates(['users'], refreshAccounts)

  function refreshTokens(current) {
    if (refreshInFlight.current?.refreshToken === current.refreshToken) return refreshInFlight.current.promise
    const promise = apiRefresh(current.refreshToken)
    refreshInFlight.current = { refreshToken: current.refreshToken, promise }
    return promise
  }

  function applyTokens(s, tokens) {
    return { ...s, user: { ...s.user, token: tokens.token }, refreshToken: tokens.refreshToken, expiresAt: tokens.expiresAt }
  }

  // Restaura la sesión guardada y la valida contra la API. Un 401 la descarta;
  // un fallo de red (API caída) la conserva para no sacar a nadie por eso.
  useEffect(() => {
    let cancelled = false
    async function restore() {
      try { sessionStorage.removeItem(LEGACY_SESSION_KEY) } catch { /* sin almacenamiento */ }
      const stored = readSession()
      if (!stored?.user) return
      if (!stored.refreshToken) {
        if (!cancelled) setSession(stored)
        return
      }
      try {
        let current = stored
        if (new Date(stored.expiresAt).getTime() - Date.now() < REFRESH_MARGIN_MS) {
          current = applyTokens(stored, await refreshTokens(stored))
        }
        const me = await apiMe(current.user.token)
        const roles = rolesOf(me)
        if (!cancelled) {
          setSession({
            ...current,
            user: {
              ...current.user, name: me.name, email: me.email, role: me.role, roles,
              avatar: me.avatarUrl ?? null, phone: me.phone ?? '',
              documentNumber: me.documentNumber ?? '', address: me.address ?? '',
            },
            // Si el rol activo guardado ya no es válido (se perdió un rol
            // vinculado, por ejemplo), vuelve al principal.
            activeRole: roles.includes(current.activeRole) ? current.activeRole : roles[0],
          })
        }
      } catch (err) {
        if (cancelled) return
        if (err.status) writeSession(null)
        else setSession(stored)
      }
    }
    restore().finally(() => { if (!cancelled) setInitialized(true) })
    return () => { cancelled = true }
  }, [])

  // Renovación automática antes de que venza el token de acceso.
  useEffect(() => {
    if (!session?.refreshToken || !session.expiresAt) return
    const current = session
    const delay = Math.max(new Date(current.expiresAt).getTime() - Date.now() - REFRESH_MARGIN_MS, 0)
    const timer = setTimeout(() => {
      refreshTokens(current)
        .then(tokens => setSession(s => (s?.refreshToken === current.refreshToken ? applyTokens(s, tokens) : s)))
        .catch(err => {
          // Refresh rechazado (revocado/vencido): la sesión ya no sirve.
          if (err.status) setSession(s => (s?.refreshToken === current.refreshToken ? null : s))
        })
    }, delay)
    return () => clearTimeout(timer)
  }, [session?.refreshToken, session?.expiresAt])

  async function login(email, password) {
    const next = sessionFromLogin(await apiLogin(email.trim(), password))
    setSession(next)
    return next.user
  }

  // Registro público: siempre crea una cuenta de estudiante en la API.
  // `enrolledCourseId` viene si el curso elegido tiene auto-inscripción.
  async function register({ name, email, password, phone, courseInterest, courseId, coursePassword }) {
    const { enrolledCourseId } = await apiRegister({ name, email, password, phone, role: 'estudiante', courseInterest, courseId, coursePassword })
    const next = sessionFromLogin(await apiLogin(email, password))
    setSession(next)
    return { ...next.user, enrolledCourseId }
  }

  // Registro de clientes de la tienda de Suministros — cuenta real del
  // backend (rol "cliente"), igual que register() para estudiante.
  async function registerClient({ name, email, password, phone, documentNumber, address }) {
    await apiRegister({ name, email, password, phone, role: 'cliente', documentNumber, address })
    const next = sessionFromLogin(await apiLogin(email, password))
    setSession(next)
    return next.user
  }

  // Crea una cuenta real desde el panel de admin.
  // - profesor/estudiante: invitación (/api/auth/invite). La cuenta queda
  //   inactiva y la persona elige su contraseña con el enlace que le llega;
  //   `password` se ignora.
  // - admin/cliente: registro directo con la contraseña indicada.
  async function createUser({ name, email, password, phone, role, documentNumber, address }) {
    if (!user?.token) throw new Error('Su sesión no está conectada a la API. Cierre sesión e ingrese de nuevo.')
    const invited = role === 'profesor' || role === 'estudiante'
    let created = invited
      ? await apiInviteAccount({ name, email, phone, role }, user.token)
      : await apiRegister({ name, email, password, phone, role }, user.token)
    // El alta no recibe documento ni dirección: se guardan enseguida.
    if (documentNumber || address) {
      const details = { documentNumber: documentNumber || undefined, address: address || undefined }
      created = { ...created, ...await apiAdminUpdateUser(Number(created.id), details, user.token) }
    }
    const account = { ...created, id: String(created.id), pendingActivation: invited, unreadNotifications: 0 }
    setKnownAccounts(prev => [...prev.filter(u => u.id !== account.id), account])
    return account
  }

  // Cuentas vinculadas (ver 2.2): agrega un rol más a una cuenta que ya
  // existe — el backend decide quién puede llamarlo (solo admin). La
  // persona sigue entrando con el mismo correo/contraseña; el rol nuevo le
  // aparece desde su próximo login (el token ya trae un claim por rol).
  async function addRoleToAccount(userId, role) {
    if (!user?.token) throw new Error('Su sesión no está conectada a la API.')
    const updated = await apiAddRole(userId, role, user.token)
    const account = { ...updated, id: String(updated.id) }
    setKnownAccounts(prev => prev.map(u => (u.id === account.id ? { ...u, ...account } : u)))
    return account
  }

  // Cambia la vista activa de una cuenta con más de un rol (botón junto al
  // selector de tema) — no cierra sesión, solo cambia qué panel se muestra.
  function setActiveRole(role) {
    if (!user?.roles?.includes(role)) return
    setSession(s => (s ? { ...s, activeRole: role } : s))
  }

  // Desde el enlace de invitación: la persona elige su contraseña.
  async function activateAccount(token, password) {
    await apiActivateAccount(token, password)
  }

  // name/email/phone/documentNumber/address/password se guardan en la cuenta
  // (PUT /api/auth/users/{id}); el tipo de documento vive en la ficha
  // (PersonProfile), que guarda el panel con lms.saveProfile.
  async function updateUserCredentials(id, data) {
    const { password, ...visible } = data
    const { name, email, phone, documentNumber, address } = visible
    const backendFields = { name, email, phone, documentNumber, address, password: password || undefined }
    const hasBackendField = Object.values(backendFields).some(v => v !== undefined)
    let patch = visible
    if (hasBackendField) {
      const updated = await apiAdminUpdateUser(Number(id), backendFields, user.token)
      patch = { ...visible, name: updated.name, email: updated.email, phone: updated.phone, documentNumber: updated.documentNumber, address: updated.address }
    }
    setKnownAccounts(prev => prev.map(u => (u.id === id ? { ...u, ...patch } : u)))
  }

  // Antes solo cambiaba la vista local del panel — la cuenta real seguía con
  // el rol viejo (ej. seguía entrando al panel de profesor aunque el admin
  // la hubiera "pasado" a estudiante).
  async function updateUserRole(id, role) {
    const updated = await apiSetUserRole(Number(id), role, user.token)
    setKnownAccounts(prev => prev.map(u => (u.id === id ? { ...u, role: updated.role, roles: updated.roles } : u)))
    if (user?.id === id) setSession(s => ({ ...s, user: { ...s.user, role: updated.role, roles: updated.roles } }))
  }

  // Antes solo quitaba la cuenta de la vista local — nunca se borraba de
  // verdad, la persona podía seguir entrando igual.
  async function deleteUser(id) {
    const result = await apiDeleteUser(Number(id), user.token)
    setKnownAccounts(prev => prev.filter(u => u.id !== id))
    return result
  }

  // name/email/phone se guardan de verdad en la cuenta (PUT /api/auth/me) —
  // antes solo se actualizaba el estado local de la sesión, así que se veía
  // bien hasta cerrar sesión y volver a entrar, momento en el que se perdía
  // porque nunca había quedado guardado. El resto de campos (avatar, los
  // propios de cliente/profesor que no viven en AppUser) siguen siendo solo
  // locales, cada uno ya persiste por su cuenta donde corresponde.
  async function updateProfile(data) {
    if (!user) return
    let patch = data
    if (data.name !== undefined || data.email !== undefined || data.phone !== undefined
      || data.documentNumber !== undefined || data.address !== undefined) {
      const updated = await apiUpdateMe({
        name: data.name ?? user.name,
        email: data.email ?? user.email,
        phone: data.phone ?? user.phone ?? '',
        documentNumber: data.documentNumber ?? user.documentNumber ?? '',
        address: data.address ?? user.address ?? '',
      }, user.token)
      patch = {
        ...data, name: updated.name, email: updated.email, phone: updated.phone,
        documentNumber: updated.documentNumber, address: updated.address,
      }
    }
    setSession(s => ({ ...s, user: { ...s.user, ...patch } }))
    setKnownAccounts(prev => prev.map(u => (u.id === user.id ? { ...u, ...patch } : u)))
  }

  async function changePassword(current, next) {
    await apiChangePassword(current, next, user.token)
  }

  // El código lo genera la API, que mientras no haya correo real lo devuelve
  // en `devCode` (null si el correo no existe — la API no lo revela, así que
  // el error llega al momento de restablecer).
  async function requestPasswordReset(email) {
    const key = email.trim().toLowerCase()
    const { devCode } = await apiForgotPassword(email.trim())
    setResetCodes(prev => ({ ...prev, [key]: { code: devCode ?? null, expiresAt: Date.now() + API_RESET_CODE_TTL_MS } }))
    return devCode ?? null
  }

  // Validación previa para avanzar de paso en el formulario; la validación
  // real la hace /reset-password.
  function verifyResetCode(email, code) {
    const entry = resetCodes[email.trim().toLowerCase()]
    if (!entry) throw new Error('Solicite un nuevo código de verificación.')
    if (Date.now() > entry.expiresAt) throw new Error('El código expiró. Solicite uno nuevo.')
    if (entry.code && entry.code !== code) throw new Error('El código ingresado es incorrecto.')
  }

  async function resetPassword(email, code, newPassword) {
    const key = email.trim().toLowerCase()
    await apiResetPassword(email.trim(), code, newPassword)
    setResetCodes(prev => {
      const next = { ...prev }
      delete next[key]
      return next
    })
  }

  function logout() {
    const refreshToken = session?.refreshToken
    setSession(null)
    if (refreshToken) apiLogout(refreshToken).catch(() => { /* el token vence solo */ })
  }

  // Eliminación de cuenta propia (estudiante/cliente). El backend decide si
  // bloquea (curso/pedido en curso, devuelve 400 con el motivo), anonimiza o
  // borra de verdad — acá solo se cierra la sesión si de verdad se procesó.
  // Un bloqueo (curso/pedido en curso) llega como error HTTP 400, no como
  // outcome 'blocked' — el backend sí la deja intacta en ese caso, acá solo
  // se cierra la sesión cuando de verdad se borró/anonimizó.
  async function deleteAccount() {
    const result = await apiDeleteMe(user.token)
    setSession(null)
    return result
  }

  // Todas las cuentas (sin contraseña), para la vista de Usuarios y Roles del
  // admin y para que el LMS resuelva nombres/avatares. Incluye al usuario de
  // la sesión aunque no esté en el directorio de referencia.
  const accountsById = new Map(knownAccounts.map(u => [u.id, u]))
  if (user) {
    const { token: _t, ...self } = user
    accountsById.set(user.id, { ...accountsById.get(user.id), ...self })
  }
  const allUsers = [...accountsById.values()]
  // Estudiantes para que LMSContext reconcilie su directorio (ver comentario allá).
  const registeredStudents = allUsers.filter(u => u.role === 'estudiante')

  return (
    <AuthContext.Provider value={{
      user, initialized, login, register, registerClient, logout, updateProfile, deleteAccount, changePassword, requestPasswordReset, verifyResetCode, resetPassword, activateAccount, registeredStudents, allUsers, updateUserRole, createUser, updateUserCredentials, deleteUser,
      activeRole, setActiveRole, addRoleToAccount,
    }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider')
  return ctx
}
