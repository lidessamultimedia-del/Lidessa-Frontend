import { createContext, useContext, useState, useEffect, useRef } from 'react'
import { useAuth } from '@/features/auth/context/AuthContext'
import {
  apiGetSubmission, apiSaveSubmission, apiMarkSubmissionSeen, apiGradeSubmission,
  apiGetQuizAttempt, apiSubmitQuizAttempt, apiReviewQuizAttempt, apiAllowQuizRetry, apiMarkQuizAttemptSeen,
  apiStartQuizAttempt, apiGetQuizAttempts,
  apiGetMyCourses, apiCreateCourse, apiUpdateCourse, apiDeleteCourse, apiEnrollStudent, apiUnenrollStudent,
  apiGetLessons, apiCreateLesson, apiUpdateLesson, apiDeleteLesson, apiCompleteLesson,
  apiGetTopics, apiCreateTopic, apiUpdateTopic, apiDeleteTopic,
  apiGetQuizzes, apiCreateQuiz, apiUpdateQuiz, apiDeleteQuiz,
  apiGetAssignments, apiCreateAssignment, apiUpdateAssignment, apiDeleteAssignment,
  apiGetSubmissions, apiAllowSubmissionRetry,
  apiUploadAttachment, apiGetCourseProgress, apiGetUsers, apiGetAdminContact, apiSetUserActive, apiDeleteUser, apiGetCourseCatalog,
  apiSendMessage, apiGetThread, apiMarkThreadRead, apiGetStaffConversations, apiGetStudentConversations,
  apiGetCertifications, apiMarkCertification, apiUnmarkCertification,
  apiGetDocumentTypes, apiCreateDocumentType, apiUpdateDocumentType, apiDeleteDocumentType,
  apiGetPersonProfiles, apiCreatePersonProfile, apiUpdatePersonProfile,
} from '@/shared/lib/api'
import { fetchFresh, useLiveUpdates } from '@/shared/lib/liveUpdates'
import { readPublicCache, writePublicCache } from '@/shared/lib/publicCache'
import { todayISO } from '@/shared/lib/dates'

const LMSContext = createContext(null)

// Escala de calificación: 0-10 con un decimal. El examen pesa el doble que
// una actividad en el promedio ponderado del curso; se aprueba con 8.0 o más.
export const MAX_GRADE = 10
export const PASS_THRESHOLD = 8
export const ASSIGNMENT_WEIGHT = 1
export const QUIZ_WEIGHT = 2

const defaultState = {
  directory: [],
  // Fichas (documento, nombres, ingreso) de cualquier cuenta, también clientes.
  profiles: [],
  courses: [],
  topics: [],
  lessons: [],
  assignments: [],
  submissions: [],
  lessonProgress: [],
  quizzes: [],
  quizAttempts: [],
  // Siempre vienen de la API (GET /api/document-types exige sesión) — no hay
  // un caso de "tipo de documento creado sin conexión" como sí existe para
  // cursos, así que empieza vacío y fetchRemoteLms lo llena.
  documentTypes: [],
  messages: [],
  // El certificado se entrega presencial — aquí solo se deja constancia de
  // que el admin ya se puso en contacto con el estudiante que terminó el
  // curso, para no mostrárselo de nuevo en la lista de "por contactar".
  certifications: [],
}

// Las fechas que pone el servidor (DateTime.UtcNow) vuelven de la base sin
// zona ("2026-10-27T13:28:22"), y el navegador las leería como hora local.
// Se marcan como UTC. No aplica a dueDate, que es hora local del formulario.
function utcStamp(value) {
  if (!value) return value ?? null
  return /(Z|[+-]\d\d:\d\d)$/.test(value) ? value : `${value}Z`
}

// Traduce un Message real del backend — mismo shape que ya usan
// sendMessage/threadMessages/staffConversations/studentConversations para los
// mock, así que esas funciones no necesitan tocarse: solo hay que llenar
// `messages` con lo real durante fetchRemoteLms.
function fromApiMessage(m) {
  return {
    id: `msg_api_${m.id}`,
    remoteId: m.id,
    courseId: String(m.courseId),
    fromId: String(m.fromUserId),
    toId: String(m.toUserId),
    body: m.body,
    createdAt: utcStamp(m.createdAt),
    read: m.isRead,
  }
}

// Traduce una Certification real del backend.
function fromApiCertification(c) {
  return {
    id: `cert_api_${c.id}`,
    remoteId: c.id,
    studentId: String(c.studentId),
    courseId: String(c.courseId),
    markedAt: utcStamp(c.markedAt),
  }
}

// Traduce una Submission real del backend (Lidessa.Api) al shape que ya usa
// toda la UI del LMS. `assignmentId` es el id local de la tarea (el número
// del backend como string, igual que en fromApiAssignment).
function fromApiSubmission(s) {
  return {
    id: `sub_api_${s.id}`,
    remoteId: s.id,
    assignmentId: String(s.assignmentId),
    studentId: String(s.studentId),
    fileName: s.attachmentFileName ?? '',
    fileUrl: s.attachmentUrl ?? '',
    fileSize: s.attachmentSizeBytes ?? 0,
    textResponse: s.textResponse ?? '',
    notes: s.notes ?? '',
    status: s.status,
    submittedAt: utcStamp(s.submittedAt),
    grade: s.grade,
    feedback: s.feedback ?? '',
    gradedAt: utcStamp(s.gradedAt),
    retryAllowed: s.retryAllowed,
    seen: s.seen ?? false,
  }
}

// Traduce un QuizAttempt del backend al shape de la UI. `localQuizId` es el
// id con el que el examen vive en el estado del LMS (puede no ser el id
// numérico del backend mientras cursos/exámenes sigan en mock).
function fromApiQuizAttempt(a, localQuizId) {
  return {
    id: `qa_api_${a.id}`,
    remoteId: a.id,
    quizId: localQuizId,
    studentId: String(a.studentId),
    answers: a.answers ?? [],
    score: Number(a.score),
    feedback: a.feedback ?? '',
    reviewed: a.reviewed,
    retryAllowed: a.retryAllowed,
    seen: a.seen ?? false,
    submittedAt: utcStamp(a.submittedAt),
  }
}

// ── Datos reales del backend ──
// Cursos, temas y exámenes del backend conviven con los mock del seed. Lo que
// viene de la API lleva `remoteId` (el id numérico real) y su `id` local es
// ese mismo número como string — los mock usan ids con letras ('c1', 't1_1',
// 'q1'), así que no chocan. Las funciones de abajo usan `remoteId` para saber
// si tienen que hablar con la API o solo tocar el estado local.
function fromApiCourse(c) {
  return {
    id: String(c.id),
    remoteId: c.id,
    name: c.name,
    shortName: c.shortName ?? '',
    description: c.description ?? '',
    category: c.category ?? '',
    teacherId: c.teacherId ? String(c.teacherId) : null,
    studentIds: (c.students ?? []).map(s => String(s.id)),
    createdAt: c.createdAt?.slice(0, 10) ?? '',
    published: c.published,
    visible: c.visible ?? true,
    startDate: c.startDate ?? '',
    endDate: c.endDate ?? '',
    format: c.format,
    completionTrackingEnabled: c.completionTrackingEnabled ?? true,
    requiresPassword: c.requiresPassword,
    password: '',
    selfEnrollment: c.selfEnrollment,
    guestAccess: c.guestAccess,
    capacity: c.capacity,
    color: c.color ?? '#005187',
    listed: c.listed,
    image: c.image ?? '',
    duration: c.duration ?? '',
    modality: c.modality ?? '',
    certified: !!c.certified,
    intro: c.intro ?? '',
    objectives: c.objectives ?? [],
  }
}

function fromApiTopic(t) {
  return { id: String(t.id), remoteId: t.id, courseId: String(t.courseId), title: t.title, order: t.sortOrder }
}

// Traduce una Lesson real del backend. Igual que en Submission, el adjunto
// viaja en `fileUrl` (ruta del backend) en vez de `fileData` (base64 que
// usan las lecciones mock) — la UI ya sabe mostrar el que corresponda.
function fromApiLesson(l) {
  return {
    id: String(l.id),
    remoteId: l.id,
    courseId: String(l.courseId),
    topicId: l.topicId ? String(l.topicId) : null,
    title: l.title,
    content: l.content ?? '',
    order: l.sortOrder,
    publishAt: l.publishAt ?? null,
    fileName: l.attachmentFileName ?? '',
    fileUrl: l.attachmentUrl ?? '',
    fileSize: l.attachmentSizeBytes ?? 0,
    fileData: '',
  }
}

// El material de lección y la imagen de portada del curso se editan como
// base64 en el formulario (sin backend de archivos cuando están en modo
// mock); contra la API real hay que subirlos primero y guardar la URL corta
// que devuelve el servidor.
function dataUrlToFile(dataUrl, fileName) {
  const [header, base64] = dataUrl.split(',')
  const mime = header.match(/data:([^;]+)/)?.[1] ?? 'application/octet-stream'
  const bytes = atob(base64)
  const array = new Uint8Array(bytes.length)
  for (let i = 0; i < bytes.length; i++) array[i] = bytes.charCodeAt(i)
  return new File([array], fileName, { type: mime })
}

// Igual que en Lesson, el adjunto de la tarea viaja en `fileUrl`; las tareas
// mock lo traen en `fileData` (base64).
function fromApiAssignment(a) {
  return {
    id: String(a.id),
    remoteId: a.id,
    courseId: String(a.courseId),
    topicId: a.topicId ? String(a.topicId) : null,
    title: a.title,
    description: a.description ?? '',
    // Fecha y hora límite (el form usa datetime-local: 'YYYY-MM-DDTHH:mm').
    dueDate: a.dueDate?.slice(0, 16) ?? '',
    maxScore: Number(a.maxScore),
    publishAt: a.publishAt ?? null,
    fileName: a.attachmentFileName ?? '',
    fileUrl: a.attachmentUrl ?? '',
    fileSize: a.attachmentSizeBytes ?? 0,
    fileData: '',
    assignedStudentIds: (a.assignedStudentIds ?? []).map(String),
  }
}

function fromApiQuiz(q) {
  return {
    id: String(q.id),
    remoteId: q.id,
    courseId: String(q.courseId),
    topicId: q.topicId ? String(q.topicId) : null,
    title: q.title,
    description: q.description ?? '',
    // Fecha y hora límite (el form usa datetime-local: 'YYYY-MM-DDTHH:mm').
    dueDate: q.dueDate?.slice(0, 16) ?? '',
    publishAt: q.publishAt ?? null,
    timeLimitMinutes: q.timeLimitMinutes ?? null,
    order: q.sortOrder,
    assignedStudentIds: (q.assignedStudentIds ?? []).map(String),
    // Al estudiante el backend le manda correctIndex en null.
    questions: (q.questions ?? []).map(x => ({
      id: String(x.id), type: x.type, text: x.text, options: x.options ?? [], correctIndex: x.correctIndex,
    })),
  }
}

// Traduce un UserResponse del backend (apiGetUsers/apiGetAdminContact) a una
// entrada de directorio. `profile` es su PersonProfile real, si ya se cargó
// uno (ver fetchRemoteLms) — documentType/documentNumber/joined viven ahí,
// no en la cuenta de acceso.
function toDirectoryEntry(u, profile) {
  return {
    id: String(u.id), name: u.name, email: u.email, phone: u.phone ?? '', role: u.role, active: u.active ?? true,
    joined: profile?.joinedDate ?? '',
    firstName: profile?.firstName || undefined,
    lastName: profile?.lastName || undefined,
    documentType: profile?.documentTypeName ?? '',
    documentNumber: profile?.documentNumber ?? '',
    profileRemoteId: profile?.id ?? null,
  }
}

function fromApiPersonProfile(p) {
  return {
    id: p.id,
    userId: String(p.userId),
    firstName: p.firstName,
    lastName: p.lastName,
    documentTypeId: p.documentTypeId,
    documentTypeName: p.documentTypeName,
    documentNumber: p.documentNumber,
    courseInterest: p.courseInterest,
    joinedDate: p.joinedDate,
  }
}

// Personas que aparecen en los cursos reales (profesor + inscritos), para que
// studentName/teacherName las encuentren en el directorio del LMS.
function directoryEntriesFromApiCourses(apiCourses) {
  const byId = new Map()
  apiCourses.forEach(c => {
    if (c.teacherId && !byId.has(String(c.teacherId))) {
      byId.set(String(c.teacherId), { id: String(c.teacherId), name: c.teacherName ?? 'Profesor', email: '', phone: '', role: 'profesor', active: true, joined: '' })
    }
    ;(c.students ?? []).forEach(s => {
      if (!byId.has(String(s.id))) {
        byId.set(String(s.id), { id: String(s.id), name: s.name, email: s.email ?? '', phone: '', role: 'estudiante', active: true, joined: '' })
      }
    })
  })
  return [...byId.values()]
}

// Trae todo lo real que le corresponde al usuario: sus cursos, los temas,
// lecciones, tareas y exámenes de cada uno, y las entregas/intentos (todos si
// es staff; solo los propios si es estudiante).
function fromApiDocumentType(dt) {
  return { name: dt.name, remoteId: dt.id }
}

// Mensajería: el backend ya agrupa las conversaciones (una por curso +
// contraparte); se usa esa lista solo para saber qué hilos existen y traer
// cada uno completo — así threadMessages/staffConversations/
// studentConversations calculan sobre el estado local ya sincronizado.
async function fetchMessages(isStaff, token) {
  const conversations = (await (isStaff ? apiGetStaffConversations(token) : apiGetStudentConversations(token))) ?? []
  return (await Promise.all(conversations.map(c => apiGetThread(c.courseId, c.otherUserId, token)))).flat()
}

async function fetchRemoteLms(user) {
  const token = user.token
  const isStaff = user.role === 'admin' || user.role === 'profesor'
  // Cuentas vinculadas (ver 2.2): se mira la lista de roles, no solo el
  // principal — un cliente al que se le agregó el rol estudiante también
  // tiene progreso.
  const isStudent = user.role === 'estudiante' || !!user.roles?.includes('estudiante')
  // Lo que no depende de los cursos se pide a la vez; en fila, cada espera al
  // servidor se sumaba a la siguiente.
  const independent = Promise.all([
    apiGetDocumentTypes(token),
    // El admin necesita las cuentas reales (no solo las que ya están en algún
    // curso) para asignar profesores e inscribir estudiantes.
    user.role === 'admin' ? apiGetUsers(token) : [],
    // El estudiante necesita saber quién es el admin para poder escribirle
    // (GetUsers es admin-only, por eso este endpoint aparte).
    isStudent ? apiGetAdminContact(token).catch(() => null) : null,
    fetchMessages(isStaff, token),
    // Historial de certificaciones (admin-only en el backend); sin esto, al
    // recargar se volverían a mostrar como "listos para certificar".
    user.role === 'admin' ? apiGetCertifications(token) : [],
    // PersonProfilesController es admin+profesor; el estudiante no tiene
    // acceso (403), por eso no se intenta para ese rol.
    isStaff ? apiGetPersonProfiles(token) : [],
  ])
  independent.catch(() => {}) // Si fallan también los cursos, el error que se muestra es ese.
  const apiCourses = await apiGetMyCourses(token)
  const perCourse = await Promise.all(apiCourses.map(async c => {
    const [courseTopics, courseQuizzes, courseLessons, courseAssignments] = await Promise.all([
      apiGetTopics(c.id, token), apiGetQuizzes(c.id, token), apiGetLessons(c.id, token), apiGetAssignments(c.id, token),
    ])
    return { courseTopics, courseQuizzes, courseLessons, courseAssignments }
  }))
  const apiQuizzes = perCourse.flatMap(p => p.courseQuizzes)
  const apiAssignments = perCourse.flatMap(p => p.courseAssignments)
  // Un estudiante no asignado a un examen/tarea recibe 403 en su intento o
  // entrega — se ignora.
  const attemptsAndSubmissions = Promise.all(isStaff
    ? [
        Promise.all(apiQuizzes.map(q => apiGetQuizAttempts(q.id, token))).then(r => r.flat()),
        Promise.all(apiAssignments.map(a => apiGetSubmissions(a.id, token))).then(r => r.flat()),
      ]
    : [
        Promise.all(apiQuizzes.map(q => apiGetQuizAttempt(q.id, token).catch(() => null))).then(r => r.filter(Boolean)),
        Promise.all(apiAssignments.map(a => apiGetSubmission(a.id, token).catch(() => null))).then(r => r.filter(Boolean)),
      ])
  attemptsAndSubmissions.catch(() => {}) // El error se lanza en el await de abajo.
  // Lecciones ya completadas por el estudiante: sin esto, al recargar se
  // volverían a bloquear las siguientes (isLessonUnlocked).
  // El .catch es para cuentas con otro rol del LMS además (p. ej.
  // profesor+estudiante): en los cursos que dicta no tiene progreso.
  const lessonProgress = isStudent
    ? (await Promise.all(apiCourses.map(async c => {
        const progress = await Promise.resolve(apiGetCourseProgress(c.id, token)).catch(() => null)
        return (progress?.completedLessonIds ?? []).map(id => ({
          studentId: user.id, courseId: String(c.id), lessonId: String(id), completedAt: null,
        }))
      }))).flat()
    : []
  const [apiAttempts, apiSubmissions] = await attemptsAndSubmissions
  const [documentTypes, users, adminContact, apiMessages, apiCertifications, apiProfiles] = await independent
  const accounts = users ?? []
  const certifications = apiCertifications ?? []
  const personProfiles = (apiProfiles ?? []).map(fromApiPersonProfile)
  const profileByUserId = new Map(personProfiles.map(p => [p.userId, p]))
  return {
    documentTypes: (documentTypes ?? []).map(fromApiDocumentType),
    courses: apiCourses.map(fromApiCourse),
    topics: perCourse.flatMap(p => p.courseTopics).map(fromApiTopic),
    lessons: perCourse.flatMap(p => p.courseLessons).map(fromApiLesson),
    assignments: apiAssignments.map(fromApiAssignment),
    submissions: apiSubmissions.map(fromApiSubmission),
    quizzes: apiQuizzes.map(fromApiQuiz),
    quizAttempts: apiAttempts.map(a => fromApiQuizAttempt(a, String(a.quizId))),
    lessonProgress,
    messages: apiMessages.map(fromApiMessage),
    certifications: certifications.map(fromApiCertification),
    profiles: personProfiles,
    people: [
      ...accounts.filter(u => u.role === 'profesor' || u.role === 'estudiante')
        .map(u => toDirectoryEntry(u, profileByUserId.get(String(u.id)))),
      ...(adminContact ? [toDirectoryEntry(adminContact, profileByUserId.get(String(adminContact.id)))] : []),
      ...directoryEntriesFromApiCourses(apiCourses),
    ],
  }
}

export function LMSProvider({ children }) {
  const { registeredStudents, allUsers, user } = useAuth()
  const [state, setState] = useState(defaultState)

  const { directory, profiles, courses, topics, lessons, assignments, submissions, lessonProgress, quizzes, quizAttempts, documentTypes, messages, certifications } = state

  // Red de seguridad: el registro público (Register.jsx) agrega al estudiante
  // aquí en el mismo paso en que crea su cuenta, pero si esa llamada puntual
  // se pierde por cualquier motivo (recarga a mitad de camino, HMR, etc.), la
  // cuenta queda "huérfana" — existe para iniciar sesión pero es invisible
  // para el admin (no aparece en Estudiantes ni se puede inscribir en cursos).
  // Esto reconcilia automáticamente: cualquier cuenta con rol estudiante que
  // no esté todavía en el directorio se agrega sola.
  useEffect(() => {
    // Al admin la lista completa se la da el servidor (ver syncRemote); agregar
    // desde aquí podría revivir una cuenta recién eliminada.
    if (user?.token && user.role === 'admin') return
    const directoryEmails = new Set(directory.map(u => u.email.toLowerCase()))
    const missing = registeredStudents.filter(s => !directoryEmails.has(s.email.toLowerCase()))
    if (missing.length === 0) return
    setState(s => ({
      ...s,
      directory: [
        ...missing.map(s => ({
          id: s.id, name: s.name, email: s.email, phone: s.phone ?? '',
          role: 'estudiante', active: true, joined: todayISO(),
        })),
        ...s.directory,
      ],
    }))
  }, [registeredStudents, directory, user?.token, user?.role])

  // Al iniciar sesión (hay token) se cargan los cursos/temas/tareas/exámenes reales
  // y se reemplazan los que ya hubiera de la API; los mock no se tocan. Si la
  // API no responde, el LMS sigue funcionando solo con los datos mock.
  const [remoteSyncError, setRemoteSyncError] = useState('')
  const sessionRef = useRef(null)
  async function syncRemote() {
    // Cuentas vinculadas (ver 2.2): una cuenta puede ser solo "cliente"
    // (Suministros) sin ningún rol del LMS — para esa no hay nada que
    // sincronizar aquí (y los endpoints de cursos/mensajería le darían 403).
    const roles = user?.roles ?? (user?.role ? [user.role] : [])
    if (!user?.token || !roles.some(r => r === 'admin' || r === 'profesor' || r === 'estudiante')) return
    const token = user.token
    const remote = await fetchFresh(() => fetchRemoteLms(user))
    if (sessionRef.current !== token) return
    setRemoteSyncError('')
    setState(s => {
      const remoteCourseIds = new Set(remote.courses.map(c => c.id))
      const peopleById = new Map(s.directory.map(u => [u.id, u]))
      return {
        ...s,
        profiles: remote.profiles,
        documentTypes: [...s.documentTypes.filter(d => !d.remoteId), ...remote.documentTypes],
        courses: [...s.courses.filter(c => !c.remoteId), ...remote.courses],
        topics: [...s.topics.filter(t => !t.remoteId), ...remote.topics],
        lessons: [...s.lessons.filter(l => !l.remoteId), ...remote.lessons],
        assignments: [...s.assignments.filter(a => !a.remoteId), ...remote.assignments],
        submissions: [...s.submissions.filter(sub => !sub.remoteId), ...remote.submissions],
        quizzes: [...s.quizzes.filter(q => !q.remoteId), ...remote.quizzes],
        quizAttempts: [...s.quizAttempts.filter(a => !a.remoteId), ...remote.quizAttempts],
        lessonProgress: [
          ...s.lessonProgress.filter(p => !(p.studentId === user.id && remoteCourseIds.has(p.courseId))),
          ...remote.lessonProgress,
        ],
        messages: [...s.messages.filter(m => !m.remoteId), ...remote.messages],
        certifications: [...s.certifications.filter(c => !c.remoteId), ...remote.certifications],
        // Las cuentas reales (id numérico) se reemplazan por las del servidor,
        // para que se vean los cambios de nombre/estado y las eliminadas.
        directory: [
          ...s.directory.filter(u => !/^\d+$/.test(u.id)),
          ...remote.people
            .filter((p, i, all) => all.findIndex(o => o.id === p.id) === i)
            .map(p => ({ ...peopleById.get(p.id), ...p })),
        ],
      }
    })
  }
  useEffect(() => {
    sessionRef.current = user?.token ?? null
    const token = sessionRef.current
    syncRemote().catch(err => { if (sessionRef.current === token) setRemoteSyncError(err.message) })
    // Solo cuando cambia la sesión (token), no en cada render del usuario.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.token])

  // Catálogo público de CEET (/formacion): el efecto de arriba solo corre
  // con sesión real de admin/profesor/estudiante — un visitante sin cuenta
  // (o un cliente puro de Suministros) nunca disparaba ninguna carga de
  // cursos, así que publicCourses se quedaba vacío para siempre y la página
  // pública nunca mostraba ningún curso, aunque ya estuviera publicado.
  async function syncCatalog() {
    const roles = user?.roles ?? (user?.role ? [user.role] : [])
    if (user?.token && roles.some(r => r === 'admin' || r === 'profesor' || r === 'estudiante')) return
    const token = user?.token ?? null
    const apply = catalog => {
      if (sessionRef.current === token) setState(s => ({ ...s, courses: [...s.courses.filter(c => !c.remoteId), ...catalog.map(fromApiCourse)] }))
    }
    const cached = readPublicCache('courses')
    if (cached && courses.length === 0) apply(cached)
    const catalog = (await fetchFresh(apiGetCourseCatalog)) ?? []
    apply(catalog)
    writePublicCache('courses', catalog)
  }
  useEffect(() => {
    syncCatalog().catch(() => { /* la página pública sigue funcionando, solo sin cursos */ })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.token])

  // 'users' también: nombres, estado y perfiles de personas salen en los cursos.
  useLiveUpdates(['lms', 'users'], () => Promise.all([syncRemote(), syncCatalog()]))

  // ── Directory (profesores / estudiantes) ──
  // El perfil (nombre, documento, fecha de ingreso) vive en
  // PersonProfilesController — el acceso (cuenta, rol, contraseña) ya se crea
  // aparte por invitación real (ver handleSaveDirectoryUser en AdminDashboard).
  function hasProfileFields(data) {
    return data.firstName !== undefined || data.lastName !== undefined
      || data.documentType !== undefined || data.documentNumber !== undefined
  }
  function toProfilePayload(entry) {
    const dt = documentTypes.find(d => d.name === entry.documentType)
    return {
      firstName: entry.firstName ?? '',
      lastName: entry.lastName ?? '',
      documentTypeId: dt?.remoteId ?? null,
      documentNumber: entry.documentNumber ?? '',
      courseInterest: entry.courseInterest ?? null,
      joinedDate: entry.joined || todayISO(),
    }
  }
  const profileOf = userId => profiles.find(p => p.userId === userId) ?? null
  // Crea o actualiza la ficha de una cuenta. Sirve igual para clientes, que no
  // están en el directorio del LMS.
  async function saveProfile(userId, data) {
    const current = profileOf(userId)
    const payload = toProfilePayload({
      firstName: current?.firstName, lastName: current?.lastName,
      documentType: current?.documentTypeName, documentNumber: current?.documentNumber,
      courseInterest: current?.courseInterest, joined: current?.joinedDate, ...data,
    })
    const saved = fromApiPersonProfile(current
      ? await apiUpdatePersonProfile(current.id, payload, user.token)
      : await apiCreatePersonProfile({ userId: Number(userId), ...payload }, user.token))
    setState(s => ({ ...s, profiles: [...s.profiles.filter(p => p.userId !== userId), saved] }))
    return saved
  }
  // Si la ficha no se puede guardar, la cuenta ya existe igual: se muestra en
  // el directorio y el error se lanza para que el panel avise.
  async function addDirectoryUser(data) {
    const entry = { id: `u${Date.now()}`, active: true, joined: todayISO(), ...data }
    setState(s => ({ ...s, directory: [entry, ...s.directory.filter(u => u.id !== entry.id)] }))
    if (user?.token && hasProfileFields(entry)) await saveProfile(entry.id, entry)
    return entry
  }
  async function updateDirectoryUser(id, data) {
    setState(s => ({ ...s, directory: s.directory.map(u => u.id === id ? { ...u, ...data } : u) }))
    if (user?.token && hasProfileFields(data)) {
      const { firstName, lastName, documentType, documentNumber, courseInterest } = data
      await saveProfile(id, Object.fromEntries(Object.entries({ firstName, lastName, documentType, documentNumber, courseInterest })
        .filter(([, value]) => value !== undefined)))
    }
  }
  // Antes solo cambiaba el estado local — el admin veía "Activo"/"Inactivo"
  // pero la cuenta real seguía pudiendo (o no) iniciar sesión igual, porque
  // nunca se avisaba al backend.
  async function toggleDirectoryUserActive(id) {
    const current = directory.find(u => u.id === id)
    if (!current || !user?.token) return
    const updated = await apiSetUserActive(Number(id), !current.active, user.token)
    setState(s => ({ ...s, directory: s.directory.map(u => u.id === id ? { ...u, active: updated.active } : u) }))
  }
  // Antes solo quitaba a la persona de la vista local — nunca se borraba de
  // verdad, seguía pudiendo iniciar sesión igual. Una ficha sin cuenta real
  // todavía (id local "u<timestamp>", antes de invitarla) no existe en el
  // backend — intentar borrarla ahí siempre fallaría (404) sin necesidad.
  async function deleteDirectoryUser(id) {
    if (isApiAccount({ id }) && user?.token) {
      await apiDeleteUser(Number(id), user.token)
    }
    setState(s => ({
      ...s,
      directory: s.directory.filter(u => u.id !== id),
      courses: s.courses.map(c => {
        const next = c.studentIds.includes(id) ? { ...c, studentIds: c.studentIds.filter(sid => sid !== id) } : c
        return next.teacherId === id ? { ...next, teacherId: null } : next
      }),
      submissions: s.submissions.filter(sub => sub.studentId !== id),
      quizAttempts: s.quizAttempts.filter(a => a.studentId !== id),
      lessonProgress: s.lessonProgress.filter(p => p.studentId !== id),
      messages: s.messages.filter(m => m.fromId !== id && m.toId !== id),
      certifications: s.certifications.filter(c => c.studentId !== id),
    }))
  }

  // ── Tipos de documento (configurables desde Configuración) ──
  async function addDocumentType(name) {
    const clean = name.trim()
    if (!clean) return
    if (documentTypes.some(d => d.name.toLowerCase() === clean.toLowerCase())) return
    const created = user?.token ? fromApiDocumentType(await apiCreateDocumentType(clean, user.token)) : { name: clean }
    setState(s => ({ ...s, documentTypes: [...s.documentTypes, created] }))
  }
  // Los tipos de documento siempre vienen de la API (el selector solo los
  // lista, nunca se crean sin sesión), así que remoteId siempre está presente
  // en la práctica — el fallback local es solo por si la sincronización
  // inicial no ha terminado todavía.
  async function updateDocumentType(oldName, newName) {
    const clean = newName.trim()
    if (!clean || clean === oldName) return
    if (documentTypes.some(d => d.name.toLowerCase() === clean.toLowerCase() && d.name !== oldName)) return
    const existing = documentTypes.find(d => d.name === oldName)
    if (existing?.remoteId && user?.token) {
      await apiUpdateDocumentType(existing.remoteId, clean, user.token)
    }
    setState(s => ({
      ...s,
      documentTypes: s.documentTypes.map(d => d.name === oldName ? { ...d, name: clean } : d),
      directory: s.directory.map(u => u.documentType === oldName ? { ...u, documentType: clean } : u),
    }))
  }
  async function deleteDocumentType(name) {
    const existing = documentTypes.find(d => d.name === name)
    if (existing?.remoteId && user?.token) {
      await apiDeleteDocumentType(existing.remoteId, user.token)
    }
    setState(s => ({ ...s, documentTypes: s.documentTypes.filter(d => d.name !== name) }))
  }

  // ── Courses ──
  // La imagen de portada se edita en el formulario como base64; el backend
  // solo acepta una URL corta (CourseRequest.Image tiene MaxLength(500)), así
  // que si es una foto nueva (data URL) se sube primero como adjunto.
  async function resolveCourseImage(image, token) {
    if (!image || !image.startsWith('data:')) return image || null
    const ext = image.startsWith('data:image/png') ? 'png' : 'jpg'
    const uploaded = await apiUploadAttachment(dataUrlToFile(image, `portada.${ext}`), token)
    return uploaded.url
  }
  function toApiCoursePayload(course, image) {
    return {
      name: course.name,
      shortName: course.shortName || null,
      description: course.description || null,
      category: course.category || null,
      teacherId: course.teacherId ? Number(course.teacherId) : null,
      format: course.format,
      capacity: Number(course.capacity) || 1,
      color: course.color || null,
      image,
      requiresPassword: !!course.requiresPassword,
      password: course.requiresPassword ? course.password : null,
      selfEnrollment: !!course.selfEnrollment,
      guestAccess: !!course.guestAccess,
      published: !!course.published,
      listed: !!course.listed,
      visible: course.visible ?? true,
      startDate: course.startDate || null,
      endDate: course.endDate || null,
      completionTrackingEnabled: course.completionTrackingEnabled ?? true,
      duration: course.duration || null,
      modality: course.modality || null,
      certified: !!course.certified,
      intro: course.intro || null,
      objectives: course.objectives ?? [],
    }
  }
  // Un curso nuevo se crea en la API real si hay sesión conectada a la API
  // (user.token); los cursos mock ya existentes (sin remoteId) nunca se tocan.
  async function addCourse(data) {
    if (user?.token) {
      const image = await resolveCourseImage(data.image, user.token)
      const course = fromApiCourse(await apiCreateCourse(toApiCoursePayload(data, image), user.token))
      setState(s => ({ ...s, courses: [course, ...s.courses] }))
      return course
    }

    const course = { id: `c${Date.now()}`, studentIds: [], createdAt: todayISO(), ...data }
    setState(s => ({ ...s, courses: [course, ...s.courses] }))
    return course
  }
  // En cursos reales (remoteId) se guardan en CoursesController; en los mock, solo en local.
  // El PUT no devuelve los estudiantes inscritos (solo GET /mine los trae), así
  // que se conservan los que ya había en el estado local.
  async function updateCourse(id, data) {
    const course = courses.find(c => c.id === id)
    if (course?.remoteId) {
      const merged = { ...course, ...data }
      const image = await resolveCourseImage(merged.image, user.token)
      const updated = fromApiCourse(await apiUpdateCourse(course.remoteId, toApiCoursePayload(merged, image), user.token))
      setState(s => ({
        ...s,
        courses: s.courses.map(c => c.id === id ? {
          ...updated, studentIds: c.studentIds,
        } : c),
      }))
      return
    }

    setState(s => ({ ...s, courses: s.courses.map(c => c.id === id ? { ...c, ...data } : c) }))
  }
  async function deleteCourse(id) {
    const course = courses.find(c => c.id === id)
    if (course?.remoteId) {
      await apiDeleteCourse(course.remoteId, user.token)
    }

    setState(s => {
      const courseQuizIds = s.quizzes.filter(q => q.courseId === id).map(q => q.id)
      return {
        ...s,
        courses: s.courses.filter(c => c.id !== id),
        topics: s.topics.filter(t => t.courseId !== id),
        lessons: s.lessons.filter(l => l.courseId !== id),
        assignments: s.assignments.filter(a => a.courseId !== id),
        submissions: s.submissions.filter(sub => !s.assignments.some(a => a.courseId === id && a.id === sub.assignmentId)),
        lessonProgress: s.lessonProgress.filter(p => p.courseId !== id),
        quizzes: s.quizzes.filter(q => q.courseId !== id),
        quizAttempts: s.quizAttempts.filter(a => !courseQuizIds.includes(a.quizId)),
      }
    })
  }
  // Devuelve 'ok', 'already-enrolled' o 'full' — el llamador decide qué avisarle
  // al admin. En cursos reales la validación la hace el backend (CourseEnrollmentService);
  // en los mock se valida acá, para que sea imposible pasarse del cupo sin
  // importar desde dónde se inscriba.
  async function enrollStudent(courseId, studentId) {
    const course = courses.find(c => c.id === courseId)
    if (!course) return 'not-found'

    if (course.remoteId) {
      try {
        await apiEnrollStudent(course.remoteId, Number(studentId), user.token)
      } catch (err) {
        if (err.message === 'El estudiante ya está inscrito en este curso') return 'already-enrolled'
        if (err.message === 'El curso ya alcanzó su capacidad máxima') return 'full'
        throw err
      }
      setState(s => ({
        ...s,
        courses: s.courses.map(c => c.id === courseId && !c.studentIds.includes(studentId)
          ? { ...c, studentIds: [...c.studentIds, studentId] } : c),
      }))
      return 'ok'
    }

    if (course.studentIds.includes(studentId)) return 'already-enrolled'
    if (course.capacity && course.studentIds.length >= course.capacity) return 'full'
    setState(s => ({
      ...s,
      courses: s.courses.map(c => c.id === courseId && !c.studentIds.includes(studentId)
        ? { ...c, studentIds: [...c.studentIds, studentId] } : c),
    }))
    return 'ok'
  }
  async function unenrollStudent(courseId, studentId) {
    const course = courses.find(c => c.id === courseId)
    if (course?.remoteId) {
      await apiUnenrollStudent(course.remoteId, Number(studentId), user.token)
    }

    setState(s => ({
      ...s,
      courses: s.courses.map(c => c.id === courseId ? { ...c, studentIds: c.studentIds.filter(id => id !== studentId) } : c),
    }))
  }

  // ── Topics ──
  // En cursos reales (remoteId) se guardan en TopicsController; en los mock, solo en local.
  async function addTopic(courseId, data) {
    const course = courses.find(c => c.id === courseId)
    if (course?.remoteId) {
      const topic = fromApiTopic(await apiCreateTopic(course.remoteId, { title: data.title }, user.token))
      setState(s => ({ ...s, topics: [...s.topics, topic] }))
      return topic
    }

    const order = topics.filter(t => t.courseId === courseId).length + 1
    const topic = { id: `t${Date.now()}`, courseId, order, ...data }
    setState(s => ({ ...s, topics: [...s.topics, topic] }))
    return topic
  }
  async function updateTopic(id, data) {
    const topic = topics.find(t => t.id === id)
    if (topic?.remoteId) {
      const updated = fromApiTopic(await apiUpdateTopic(topic.remoteId, { title: data.title ?? topic.title }, user.token))
      setState(s => ({ ...s, topics: s.topics.map(t => t.id === id ? updated : t) }))
      return
    }

    setState(s => ({ ...s, topics: s.topics.map(t => t.id === id ? { ...t, ...data } : t) }))
  }
  async function deleteTopic(id) {
    const topic = topics.find(t => t.id === id)
    if (topic?.remoteId) {
      await apiDeleteTopic(topic.remoteId, user.token)
    }

    setState(s => ({
      ...s,
      topics: s.topics.filter(t => t.id !== id),
      lessons: s.lessons.map(l => l.topicId === id ? { ...l, topicId: null } : l),
      assignments: s.assignments.map(a => a.topicId === id ? { ...a, topicId: null } : a),
      quizzes: s.quizzes.map(q => q.topicId === id ? { ...q, topicId: null } : q),
    }))
  }

  // ── Lessons ──
  // El material adjunto (de lecciones y tareas) se edita en el formulario
  // como base64 (fileData); si es un archivo nuevo se sube primero. Si no hay
  // fileData pero sigue habiendo fileName, se conserva el adjunto remoto que
  // ya tenía (fileUrl) — así una edición que no toca el archivo no lo borra.
  async function resolveAttachment(merged, token) {
    if (merged.fileData && merged.fileData.startsWith('data:')) {
      const uploaded = await apiUploadAttachment(dataUrlToFile(merged.fileData, merged.fileName || 'adjunto'), token)
      return { attachmentFileName: uploaded.fileName, attachmentUrl: uploaded.url, attachmentSizeBytes: uploaded.sizeBytes }
    }
    if (!merged.fileName) {
      return { attachmentFileName: null, attachmentUrl: null, attachmentSizeBytes: null }
    }
    return { attachmentFileName: merged.fileName, attachmentUrl: merged.fileUrl ?? null, attachmentSizeBytes: merged.fileSize ?? null }
  }
  async function toApiLessonPayload(lesson, token) {
    const topic = lesson.topicId ? topics.find(t => t.id === lesson.topicId) : null
    const attachment = await resolveAttachment(lesson, token)
    return {
      title: lesson.title,
      content: lesson.content ?? '',
      topicId: topic?.remoteId ?? null,
      publishAt: lesson.publishAt || null,
      ...attachment,
    }
  }
  // En cursos reales (remoteId) se guardan en LessonsController; en los mock, solo en local.
  async function addLesson(courseId, data) {
    const course = courses.find(c => c.id === courseId)
    if (course?.remoteId) {
      const payload = await toApiLessonPayload(data, user.token)
      const lesson = fromApiLesson(await apiCreateLesson(course.remoteId, payload, user.token))
      setState(s => ({ ...s, lessons: [...s.lessons, lesson] }))
      return lesson
    }

    const order = lessons.filter(l => l.courseId === courseId).length + 1
    const lesson = { id: `l${Date.now()}`, courseId, order, ...data }
    setState(s => ({ ...s, lessons: [...s.lessons, lesson] }))
    return lesson
  }
  async function updateLesson(id, data) {
    const lesson = lessons.find(l => l.id === id)
    if (lesson?.remoteId) {
      const payload = await toApiLessonPayload({ ...lesson, ...data }, user.token)
      const updated = fromApiLesson(await apiUpdateLesson(lesson.remoteId, payload, user.token))
      setState(s => ({ ...s, lessons: s.lessons.map(l => l.id === id ? updated : l) }))
      return
    }

    setState(s => ({ ...s, lessons: s.lessons.map(l => l.id === id ? { ...l, ...data } : l) }))
  }
  async function deleteLesson(id) {
    const lesson = lessons.find(l => l.id === id)
    if (lesson?.remoteId) {
      await apiDeleteLesson(lesson.remoteId, user.token)
    }

    setState(s => ({ ...s, lessons: s.lessons.filter(l => l.id !== id) }))
  }
  // En cursos reales (remoteId) se marca en LessonProgressController, que
  // recalcula el progreso del curso completo y lo devuelve — se usa esa
  // respuesta como fuente de verdad en vez de solo agregar la lección local,
  // para quedar sincronizados si ya había avance de otra sesión. En cursos
  // mock se marca solo en local.
  async function markLessonComplete(studentId, courseId, lessonId) {
    const lesson = lessons.find(l => l.id === lessonId)
    if (lesson?.remoteId) {
      const result = await apiCompleteLesson(lesson.remoteId, user.token)
      const completedIds = result.completedLessonIds.map(String)
      setState(s => ({
        ...s,
        lessonProgress: [
          ...s.lessonProgress.filter(p => !(p.studentId === studentId && p.courseId === courseId)),
          ...completedIds.map(id => ({ studentId, courseId, lessonId: id, completedAt: new Date().toISOString() })),
        ],
      }))
      return
    }

    setState(s => {
      if (s.lessonProgress.some(p => p.studentId === studentId && p.lessonId === lessonId)) return s
      return { ...s, lessonProgress: [...s.lessonProgress, { studentId, courseId, lessonId, completedAt: new Date().toISOString() }] }
    })
  }

  // ── Assignments ──
  async function toApiAssignmentPayload(assignment, token) {
    const topic = assignment.topicId ? topics.find(t => t.id === assignment.topicId) : null
    const attachment = await resolveAttachment(assignment, token)
    return {
      title: assignment.title,
      description: assignment.description ?? '',
      dueDate: assignment.dueDate,
      topicId: topic?.remoteId ?? null,
      publishAt: assignment.publishAt || null,
      assignedStudentIds: (assignment.assignedStudentIds ?? []).map(Number),
      ...attachment,
    }
  }
  // En cursos reales (remoteId) se guardan en AssignmentsController; en los mock, solo en local.
  async function addAssignment(courseId, data) {
    const course = courses.find(c => c.id === courseId)
    if (course?.remoteId) {
      const payload = await toApiAssignmentPayload(data, user.token)
      const assignment = fromApiAssignment(await apiCreateAssignment(course.remoteId, payload, user.token))
      setState(s => ({ ...s, assignments: [...s.assignments, assignment] }))
      return assignment
    }

    const assignment = { id: `a${Date.now()}`, courseId, maxScore: MAX_GRADE, ...data }
    setState(s => ({ ...s, assignments: [...s.assignments, assignment] }))
    return assignment
  }
  // Acepta cambios parciales (ej. solo publishAt desde el botón de publicar):
  // para el backend se mezclan con la tarea actual y se manda completa.
  async function updateAssignment(id, data) {
    const assignment = assignments.find(a => a.id === id)
    if (assignment?.remoteId) {
      const payload = await toApiAssignmentPayload({ ...assignment, ...data }, user.token)
      const updated = fromApiAssignment(await apiUpdateAssignment(assignment.remoteId, payload, user.token))
      setState(s => ({ ...s, assignments: s.assignments.map(a => a.id === id ? updated : a) }))
      return
    }

    setState(s => ({ ...s, assignments: s.assignments.map(a => a.id === id ? { ...a, ...data } : a) }))
  }
  // Las entregas de una tarea real las borra el backend en cascada; acá solo
  // se limpian del estado local.
  async function deleteAssignment(id) {
    const assignment = assignments.find(a => a.id === id)
    if (assignment?.remoteId) {
      await apiDeleteAssignment(assignment.remoteId, user.token)
    }

    setState(s => ({
      ...s,
      assignments: s.assignments.filter(a => a.id !== id),
      submissions: s.submissions.filter(sub => sub.assignmentId !== id),
    }))
  }

  // ── Cuestionarios (exámenes autocalificados) ──
  // Arma el QuizRequest que espera el backend a partir del shape de la UI.
  // El QuizRequest siempre lleva el examen completo (preguntas incluidas).
  function toApiQuizPayload(quiz) {
    const topic = quiz.topicId ? topics.find(t => t.id === quiz.topicId) : null
    return {
      title: quiz.title,
      description: quiz.description ?? '',
      dueDate: quiz.dueDate,
      topicId: topic?.remoteId ?? null,
      publishAt: quiz.publishAt || null,
      timeLimitMinutes: quiz.timeLimitMinutes || null,
      assignedStudentIds: (quiz.assignedStudentIds ?? []).map(Number),
      questions: (quiz.questions ?? []).map(q => {
        const type = q.type ?? 'multiple'
        return type === 'open'
          ? { type, text: q.text, options: null, correctIndex: null }
          : { type, text: q.text, options: q.options, correctIndex: q.correctIndex }
      }),
    }
  }

  // En cursos reales (remoteId) se guardan en QuizzesController; en los mock, solo en local.
  async function addQuiz(courseId, data) {
    const course = courses.find(c => c.id === courseId)
    if (course?.remoteId) {
      const quiz = fromApiQuiz(await apiCreateQuiz(course.remoteId, toApiQuizPayload(data), user.token))
      setState(s => ({ ...s, quizzes: [...s.quizzes, quiz] }))
      return quiz
    }

    const quiz = { id: `q${Date.now()}`, courseId, questions: [], ...data }
    setState(s => ({ ...s, quizzes: [...s.quizzes, quiz] }))
    return quiz
  }
  // Acepta cambios parciales (ej. solo publishAt desde el botón de publicar):
  // para el backend se mezclan con el examen actual y se manda completo.
  async function updateQuiz(id, data) {
    const quiz = quizzes.find(q => q.id === id)
    if (quiz?.remoteId) {
      const updated = fromApiQuiz(await apiUpdateQuiz(quiz.remoteId, toApiQuizPayload({ ...quiz, ...data }), user.token))
      setState(s => ({ ...s, quizzes: s.quizzes.map(q => q.id === id ? updated : q) }))
      return
    }

    setState(s => ({ ...s, quizzes: s.quizzes.map(q => q.id === id ? { ...q, ...data } : q) }))
  }
  async function deleteQuiz(id) {
    const quiz = quizzes.find(q => q.id === id)
    if (quiz?.remoteId) {
      await apiDeleteQuiz(quiz.remoteId, user.token)
    }

    setState(s => ({
      ...s,
      quizzes: s.quizzes.filter(q => q.id !== id),
      quizAttempts: s.quizAttempts.filter(a => a.quizId !== id),
    }))
  }
  function upsertLocalQuizAttempt(mapped) {
    setState(s => ({
      ...s,
      quizAttempts: [
        ...s.quizAttempts.filter(a => !(a.quizId === mapped.quizId && a.studentId === mapped.studentId)),
        mapped,
      ],
    }))
  }

  // Trae el intento existente del estudiante para un examen del backend real.
  async function loadQuizAttempt(quizId) {
    const quiz = quizzes.find(q => q.id === quizId)
    if (!quiz?.remoteId || !user?.token) return null
    const result = await apiGetQuizAttempt(quiz.remoteId, user.token)
    if (!result) return null
    const mapped = fromApiQuizAttempt(result, quizId)
    upsertLocalQuizAttempt(mapped)
    return mapped
  }

  // Abre un examen real: el servidor registra la hora de inicio y responde
  // cuánto tiempo queda (en ms, o null si no tiene límite). Para exámenes
  // mock devuelve undefined y el formulario usa su cronómetro local.
  async function startQuizAttempt(quizId) {
    const quiz = quizzes.find(q => q.id === quizId)
    if (!quiz?.remoteId || !user?.token) return undefined
    const result = await apiStartQuizAttempt(quiz.remoteId, user.token)
    return result.remainingSeconds == null ? null : result.remainingSeconds * 1000
  }

  // Si el examen viene del backend real (tiene remoteId), la calificación la
  // hace QuizAttemptsController (PUT /api/quizzes/{id}/attempts/me) — el
  // estudiante ya no recibe correctIndex. Los exámenes mock del seed siguen
  // calificándose en local. Devuelve la nota.
  async function submitQuizAttempt({ quizId, studentId, answers }) {
    const quiz = quizzes.find(q => q.id === quizId)
    if (quiz?.remoteId) {
      const result = await apiSubmitQuizAttempt(quiz.remoteId, answers, user.token)
      const mapped = fromApiQuizAttempt(result, quizId)
      upsertLocalQuizAttempt(mapped)
      return mapped.score
    }

    // Las preguntas de respuesta abierta no se autocalifican — solo cuentan
    // las de selección múltiple para la nota automática. Si el examen tiene
    // alguna pregunta abierta, el intento queda pendiente de revisión manual
    // hasta que el profesor la lea y ajuste la nota final.
    const hasOpen = quiz.questions.some(q => q.type === 'open')
    const gradable = quiz.questions.map((q, i) => ({ q, i })).filter(({ q }) => q.type !== 'open')
    const correct = gradable.filter(({ q, i }) => answers[i] === q.correctIndex).length
    const score = gradable.length ? Math.round((correct / gradable.length) * MAX_GRADE * 10) / 10 : 0
    setState(s => ({
      ...s,
      // Un nuevo intento reemplaza el anterior — así un estudiante que reprobó
      // puede reintentar sin dejar intentos viejos regados. `retryAllowed` se
      // resetea: cada reintento hay que volver a autorizarlo.
      quizAttempts: [
        ...s.quizAttempts.filter(a => !(a.quizId === quizId && a.studentId === studentId)),
        { id: `qa${Date.now()}`, quizId, studentId, answers, score, feedback: '', reviewed: !hasOpen, retryAllowed: false, submittedAt: new Date().toISOString() },
      ],
    }))
    return score
  }

  // El profesor lee las respuestas abiertas y ajusta la nota final del intento.
  // Con remoteId se guarda en PUT /api/quiz-attempts/{id}/review.
  async function reviewQuizAttempt(attemptId, score, feedback, retryAllowed = false) {
    const attempt = quizAttempts.find(a => a.id === attemptId)
    if (attempt?.remoteId) {
      const result = await apiReviewQuizAttempt(attempt.remoteId, { score, feedback, retryAllowed }, user.token)
      upsertLocalQuizAttempt(fromApiQuizAttempt(result, attempt.quizId))
      return
    }

    setState(s => ({
      ...s,
      quizAttempts: s.quizAttempts.map(a => a.id === attemptId ? { ...a, score, feedback, reviewed: true, seen: false, retryAllowed } : a),
    }))
  }
  // El profesor autoriza puntualmente que el estudiante reintente una
  // actividad o examen ya reprobado, sin tener que volver a calificarlo.
  // Si el intento/entrega viene del backend real, además se persiste con
  // PUT /api/quiz-attempts/{id}/allow-retry o /api/submissions/{id}/allow-retry
  // (mismo esquema que markGradeSeen).
  async function allowRetry(kind, id) {
    if (kind === 'quiz') {
      const attempt = quizAttempts.find(a => a.id === id)
      if (attempt?.remoteId && user?.token) {
        await apiAllowQuizRetry(attempt.remoteId, user.token)
      }
    } else {
      const sub = submissions.find(s => s.id === id)
      if (sub?.remoteId && user?.token) {
        await apiAllowSubmissionRetry(sub.remoteId, user.token)
      }
    }
    setState(s => (
      kind === 'assignment'
        ? { ...s, submissions: s.submissions.map(sub => sub.id === id ? { ...sub, retryAllowed: true } : sub) }
        : { ...s, quizAttempts: s.quizAttempts.map(a => a.id === id ? { ...a, retryAllowed: true } : a) }
    ))
  }

  // ── Mensajes (estudiante ↔ profesor, por curso) ──
  // En cursos reales (remoteId) se guarda en MessagesController; en los mock, solo en local.
  async function sendMessage({ courseId, fromId, toId, body }) {
    const course = courses.find(c => c.id === courseId)
    if (course?.remoteId) {
      const msg = fromApiMessage(await apiSendMessage(course.remoteId, Number(toId), body, user.token))
      setState(s => ({ ...s, messages: [...s.messages, msg] }))
      return msg
    }

    const msg = { id: `msg${Date.now()}`, courseId, fromId, toId, body, createdAt: new Date().toISOString(), read: false }
    setState(s => ({ ...s, messages: [...s.messages, msg] }))
    return msg
  }
  function threadMessages(courseId, userA, userB) {
    return messages
      .filter(m => m.courseId === courseId && (
        (m.fromId === userA && m.toId === userB) || (m.fromId === userB && m.toId === userA)
      ))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }
  // Actualiza el estado local al toque y, si el curso es real, persiste con
  // PUT .../read (mismo esquema de "fire and forget" que markGradeSeen).
  function markThreadRead(courseId, readerId, otherId) {
    const course = courses.find(c => c.id === courseId)
    if (course?.remoteId && user?.token) {
      apiMarkThreadRead(course.remoteId, Number(otherId), user.token).catch(() => {})
    }
    setState(s => ({
      ...s,
      messages: s.messages.map(m => (m.courseId === courseId && m.toId === readerId && m.fromId === otherId && !m.read) ? { ...m, read: true } : m),
    }))
  }
  function unreadMessageCount(userId) {
    return messages.filter(m => m.toId === userId && !m.read).length
  }
  // Agrupa los mensajes del profesor en conversaciones (una por curso+estudiante).
  // Conversaciones de un miembro del staff (profesor O admin) con estudiantes.
  // No se restringe a "mis cursos" — se arma directamente de los mensajes en
  // los que participó, así sirve igual para el profesor de un curso que para
  // el admin (que no es profesor de ninguno).
  function staffConversations(staffId) {
    const relevant = messages.filter(m => m.fromId === staffId || m.toId === staffId)
    const byKey = {}
    relevant.forEach(m => {
      const studentId = m.fromId === staffId ? m.toId : m.fromId
      const key = `${m.courseId}_${studentId}`
      if (!byKey[key] || m.createdAt > byKey[key].lastMessage.createdAt) {
        byKey[key] = { courseId: m.courseId, studentId, lastMessage: m }
      }
    })
    return Object.values(byKey)
      .map(c => ({ ...c, unreadCount: relevant.filter(m => m.courseId === c.courseId && m.fromId === c.studentId && m.toId === staffId && !m.read).length }))
      .sort((a, b) => b.lastMessage.createdAt.localeCompare(a.lastMessage.createdAt))
  }
  // Una conversación por curso inscrito, por cada persona con la que puede
  // escribirse (su profesor y el admin) — así siempre puede iniciar aunque
  // todavía no haya ningún mensaje con esa persona.
  function studentConversations(studentId) {
    // Primero el admin real sincronizado (adminContact); si no hay (sesión
    // mock), el admin de referencia del directorio local de AuthContext.
    const adminId = directory.find(u => u.role === 'admin')?.id ?? allUsers.find(u => u.role === 'admin')?.id
    return coursesByStudent(studentId).flatMap(course => {
      const parties = [...new Set([course.teacherId, adminId].filter(Boolean))]
      return parties.map(otherId => {
        const thread = threadMessages(course.id, studentId, otherId)
        const lastMessage = thread.length ? thread[thread.length - 1] : null
        const unreadCount = thread.filter(m => m.toId === studentId && !m.read).length
        return { course, otherId, lastMessage, unreadCount }
      })
    }).sort((a, b) => {
      if (a.unreadCount !== b.unreadCount) return b.unreadCount - a.unreadCount
      const at = a.lastMessage?.createdAt ?? ''
      const bt = b.lastMessage?.createdAt ?? ''
      return bt.localeCompare(at)
    })
  }
  function unreadMessagesForUser(userId) {
    return messages.filter(m => m.toId === userId && !m.read)
  }
  // Calificaciones que el estudiante todavía no ha visto (para la campanita).
  function unseenGradesForStudent(studentId) {
    const subs = submissions
      .filter(sub => sub.studentId === studentId && sub.status === 'graded' && sub.seen === false)
      .map(sub => ({ kind: 'assignment', id: sub.id, item: assignments.find(a => a.id === sub.assignmentId), grade: sub.grade, gradedAt: sub.gradedAt }))
    const atts = quizAttempts
      .filter(a => a.studentId === studentId && a.reviewed && a.seen === false)
      .map(a => ({ kind: 'quiz', id: a.id, item: quizzes.find(q => q.id === a.quizId), grade: a.score, gradedAt: a.submittedAt }))
    return [...subs, ...atts].filter(x => x.item)
  }

  // ── Submissions ──
  // En tareas reales (remoteId) guardar borrador y entregar hablan con
  // SubmissionsController (PUT /api/assignments/{id}/submissions/me), que
  // aplica la máquina de estados draft → submitted. En las tareas mock la
  // entrega solo se guarda en local.
  function upsertLocalSubmission(mapped) {
    setState(s => ({
      ...s,
      submissions: [
        ...s.submissions.filter(sub => !(sub.assignmentId === mapped.assignmentId && sub.studentId === mapped.studentId)),
        mapped,
      ],
    }))
  }

  // Trae el borrador/entrega existente del estudiante para una tarea, si hay
  // una. Se llama al abrir el formulario de entrega para no partir de cero.
  async function loadSubmission(assignmentId) {
    const assignment = assignments.find(a => a.id === assignmentId)
    if (!assignment?.remoteId || !user?.token) return null
    const result = await apiGetSubmission(assignment.remoteId, user.token)
    if (!result) return null
    const mapped = fromApiSubmission(result)
    upsertLocalSubmission(mapped)
    return mapped
  }

  async function submitAssignment({ assignmentId, fileName = '', fileUrl = '', fileSize = 0, textResponse = '', notes = '', draft = false }) {
    const assignment = assignments.find(a => a.id === assignmentId)
    if (assignment?.remoteId) {
      const payload = {
        textResponse,
        notes,
        attachmentFileName: fileName || null,
        attachmentUrl: fileUrl || null,
        attachmentSizeBytes: fileSize || null,
        submit: !draft,
      }
      const result = await apiSaveSubmission(assignment.remoteId, payload, user.token)
      const mapped = fromApiSubmission(result)
      upsertLocalSubmission(mapped)
      return mapped
    }

    // Tarea mock: un nuevo envío reemplaza el anterior y resetea la nota,
    // igual que hace el backend al reabrir una entrega con reintento.
    const previous = submissionFor(assignmentId, user.id)
    const mapped = {
      id: previous?.id ?? `sub${Date.now()}`, assignmentId, studentId: user.id,
      fileName, fileUrl, fileSize, textResponse, notes,
      status: draft ? 'draft' : 'submitted',
      submittedAt: draft ? (previous?.submittedAt ?? null) : new Date().toISOString(),
      grade: null, feedback: '', gradedAt: null, retryAllowed: false, seen: false,
    }
    upsertLocalSubmission(mapped)
    return mapped
  }
  // Si la entrega viene del backend real (tiene remoteId) califica contra
  // PUT /api/submissions/{id}/grade y refresca el estado con la respuesta;
  // el resto (entregas mock del seed) sigue calificándose solo en local.
  async function gradeSubmission(id, grade, feedback, retryAllowed = false) {
    const sub = submissions.find(s => s.id === id)
    if (sub?.remoteId) {
      const result = await apiGradeSubmission(sub.remoteId, { grade, feedback, retryAllowed }, user.token)
      upsertLocalSubmission(fromApiSubmission(result))
      return
    }

    setState(s => ({
      ...s,
      submissions: s.submissions.map(sub => sub.id === id
        ? { ...sub, grade, feedback, status: 'graded', gradedAt: new Date().toISOString(), seen: false, retryAllowed } : sub),
    }))
  }
  // Actualiza el estado local al toque (así la campanita se limpia de
  // inmediato) y, si la entrega viene del backend real (tiene remoteId),
  // persiste el "visto" con PUT /api/submissions/{id}/seen.
  function markGradeSeen(kind, id) {
    if (kind === 'assignment') {
      const sub = submissions.find(s => s.id === id)
      setState(s => ({ ...s, submissions: s.submissions.map(sub => sub.id === id ? { ...sub, seen: true } : sub) }))
      if (sub?.remoteId && user?.token) {
        apiMarkSubmissionSeen(sub.remoteId, user.token).catch(() => {})
      }
    } else {
      const attempt = quizAttempts.find(a => a.id === id)
      setState(s => ({ ...s, quizAttempts: s.quizAttempts.map(a => a.id === id ? { ...a, seen: true } : a) }))
      if (attempt?.remoteId && user?.token) {
        apiMarkQuizAttemptSeen(attempt.remoteId, user.token).catch(() => {})
      }
    }
  }

  // ── Selectores (funciones simples, dataset pequeño así que no hace falta memoizar) ──
  // Cae a la cuenta de acceso (AuthContext) cuando el id no está en el
  // directorio del LMS — el admin nunca tuvo ficha ahí (solo profesores y
  // estudiantes), así que sin este fallback su nombre/foto saldrían vacíos
  // en cualquier vista que muestre "quién" hizo algo (ej. un mensaje suyo).
  const directoryById = id => directory.find(u => u.id === id) ?? allUsers.find(u => u.id === id)
  const teacherName = id => directoryById(id)?.name ?? 'Sin asignar'
  const studentName = id => directoryById(id)?.name ?? 'Estudiante'
  // Profesores/estudiantes que se pueden asignar a un curso. A los cursos
  // reales (o a uno nuevo, que se crea en la API si hay sesión) solo se pueden
  // asignar cuentas reales — los ids del seed ('t3', 's5') no existen allá.
  const isApiAccount = u => /^\d+$/.test(u.id)
  function assignablePeople(role, course = null) {
    const remote = course ? !!course.remoteId : !!user?.token
    return directory.filter(u => u.role === role && (!remote || isApiAccount(u)))
  }
  const coursesByTeacher = teacherId => courses.filter(c => c.teacherId === teacherId)
  const coursesByStudent = studentId => courses.filter(c => c.studentIds.includes(studentId))
  const listedCourses = courses.filter(c => c.listed)
  const publicCourses = courses.filter(c => c.listed && c.published)
  const isPublished = item => !!item?.publishAt && item.publishAt <= todayISO()
  // Una tarea/examen sin `assignedStudentIds` (o vacío) es para todo el curso —
  // si trae la lista, solo cuenta/aparece para esos estudiantes puntuales.
  const isAssignedTo = (item, studentId) => !item?.assignedStudentIds?.length || item.assignedStudentIds.includes(studentId)
  const lessonsByCourse = courseId => lessons.filter(l => l.courseId === courseId).sort((a, b) => a.order - b.order)
  const assignmentsByCourse = courseId => assignments.filter(a => a.courseId === courseId)
  const submissionFor = (assignmentId, studentId) => submissions.find(sub => sub.assignmentId === assignmentId && sub.studentId === studentId) ?? null
  const quizzesByCourse = courseId => quizzes.filter(q => q.courseId === courseId)
  const attemptFor = (quizId, studentId) => quizAttempts.find(a => a.quizId === quizId && a.studentId === studentId) ?? null

  // El progreso suma tareas y exámenes — el material de apoyo (lecciones)
  // no cuenta, porque es solo contenido de referencia para el estudiante,
  // no algo que se aprueba. Una tarea/examen solo cuenta como avance cuando
  // está aprobado (nota >= PASS_THRESHOLD), así que el progreso es
  // individual por estudiante y no todos avanzan igual aunque hayan
  // entregado lo mismo.
  function progressForStudentCourse(studentId, courseId) {
    const courseAssignments = assignmentsByCourse(courseId).filter(isPublished).filter(a => isAssignedTo(a, studentId))
    const courseQuizzes = quizzesByCourse(courseId).filter(isPublished).filter(q => isAssignedTo(q, studentId))
    const assignmentsDone = courseAssignments.filter(a => {
      const sub = submissionFor(a.id, studentId)
      return sub?.status === 'graded' && sub.grade >= PASS_THRESHOLD
    }).length
    const quizzesDone = courseQuizzes.filter(q => {
      const attempt = attemptFor(q.id, studentId)
      return !!attempt && attempt.reviewed !== false && attempt.score >= PASS_THRESHOLD
    }).length
    const completed = assignmentsDone + quizzesDone
    const total = courseAssignments.length + courseQuizzes.length
    return { completed, total, percent: total ? Math.round((completed / total) * 100) : 0 }
  }

  function isLessonUnlocked(studentId, courseId, lessonId) {
    const course = courses.find(c => c.id === courseId)
    if (course && course.completionTrackingEnabled === false) return true
    const list = lessonsByCourse(courseId).filter(isPublished)
    const idx = list.findIndex(l => l.id === lessonId)
    if (idx <= 0) return true
    const prev = list[idx - 1]
    return lessonProgress.some(p => p.studentId === studentId && p.lessonId === prev.id)
  }

  const topicsByCourse = courseId => topics.filter(t => t.courseId === courseId).sort((a, b) => a.order - b.order)
  const topicById = id => topics.find(t => t.id === id)

  function itemsByTopic(topicId) {
    const items = [
      ...lessons.filter(l => l.topicId === topicId).map(l => ({ kind: 'lesson', item: l })),
      ...assignments.filter(a => a.topicId === topicId).map(a => ({ kind: 'assignment', item: a })),
      ...quizzes.filter(q => q.topicId === topicId).map(q => ({ kind: 'quiz', item: q })),
    ]
    return items.sort((x, y) => (x.item.order ?? 0) - (y.item.order ?? 0))
  }

  function courseCompletion(studentId, courseId) {
    const courseLessons = lessonsByCourse(courseId).filter(isPublished)
    const courseAssignments = assignmentsByCourse(courseId).filter(isPublished).filter(a => isAssignedTo(a, studentId))
    const courseQuizzes = quizzesByCourse(courseId).filter(isPublished).filter(q => isAssignedTo(q, studentId))
    const lessonStatus = courseLessons.map(l => ({
      kind: 'lesson', item: l,
      done: lessonProgress.some(p => p.studentId === studentId && p.lessonId === l.id),
    }))
    const assignmentStatus = courseAssignments.map(a => {
      const sub = submissionFor(a.id, studentId)
      return { kind: 'assignment', item: a, done: !!sub && sub.status !== 'draft' }
    })
    const quizStatus = courseQuizzes.map(q => ({
      kind: 'quiz', item: q, done: !!attemptFor(q.id, studentId),
    }))
    const all = [...lessonStatus, ...assignmentStatus, ...quizStatus]
    const completed = all.filter(x => x.done).length
    return { items: all, completed, total: all.length, complete: all.length > 0 && completed === all.length }
  }

  function submissionsPendingForTeacher(teacherId) {
    const teacherCourseIds = coursesByTeacher(teacherId).map(c => c.id)
    const teacherAssignmentIds = assignments.filter(a => teacherCourseIds.includes(a.courseId)).map(a => a.id)
    return submissions.filter(sub => teacherAssignmentIds.includes(sub.assignmentId) && sub.status === 'submitted')
  }

  function submissionsForTeacherCourse(courseId) {
    const courseAssignmentIds = assignments.filter(a => a.courseId === courseId).map(a => a.id)
    return submissions.filter(sub => courseAssignmentIds.includes(sub.assignmentId))
  }

  // Intentos de examen con al menos una pregunta de respuesta abierta que el
  // profesor todavía no ha leído/calificado manualmente.
  function quizAttemptsPendingReview(teacherId) {
    const teacherCourseIds = coursesByTeacher(teacherId).map(c => c.id)
    const openQuizIds = quizzes
      .filter(q => teacherCourseIds.includes(q.courseId) && q.questions.some(qq => qq.type === 'open'))
      .map(q => q.id)
    return quizAttempts.filter(a => openQuizIds.includes(a.quizId) && !a.reviewed)
  }

  // Incluye tareas Y exámenes (antes solo mostraba tareas), y el promedio ya
  // usa la misma fórmula ponderada que ve el profesor (examen pesa el doble).
  function gradesForStudent(studentId) {
    return coursesByStudent(studentId).map(course => {
      const assignmentRows = assignmentsByCourse(course.id).filter(isPublished).filter(a => isAssignedTo(a, studentId)).map(a => {
        const sub = submissionFor(a.id, studentId)
        return {
          kind: 'assignment', item: a, topicId: a.topicId,
          graded: sub?.status === 'graded', grade: sub?.status === 'graded' ? sub.grade : null,
          maxScore: a.maxScore, gradedAt: sub?.gradedAt ?? null,
        }
      })
      const quizRows = quizzesByCourse(course.id).filter(isPublished).filter(q => isAssignedTo(q, studentId)).map(q => {
        const attempt = attemptFor(q.id, studentId)
        return {
          kind: 'quiz', item: q, topicId: q.topicId,
          graded: !!attempt, grade: attempt?.score ?? null,
          maxScore: MAX_GRADE, gradedAt: attempt?.submittedAt ?? null,
        }
      })
      const rows = [...assignmentRows, ...quizRows]
      const wg = courseWeightedGrade(studentId, course.id)
      return { course, rows, average: wg.average, allGraded: wg.allGraded, passed: wg.passed }
    })
  }

  // Nota final ponderada: cada examen pesa el doble que una actividad.
  // `allGraded` solo es true cuando el curso tiene contenido y todo está calificado —
  // eso es lo que determina si ya se puede decidir si el estudiante aprobó o no.
  function courseWeightedGrade(studentId, courseId) {
    const asg = assignmentsByCourse(courseId).filter(isPublished).filter(a => isAssignedTo(a, studentId))
    const qz = quizzesByCourse(courseId).filter(isPublished).filter(q => isAssignedTo(q, studentId))
    const asgGrades = asg.map(a => {
      const sub = submissionFor(a.id, studentId)
      return sub?.status === 'graded' ? sub.grade : null
    })
    // Si el examen tiene preguntas abiertas sin revisar todavía, no cuenta
    // como calificado — la nota podría cambiar cuando el profesor la revise.
    const qzGrades = qz.map(q => {
      const attempt = attemptFor(q.id, studentId)
      return attempt && attempt.reviewed !== false ? attempt.score : null
    })

    let weightedSum = 0
    let totalWeight = 0
    asgGrades.forEach(g => { if (g != null) { weightedSum += g * ASSIGNMENT_WEIGHT; totalWeight += ASSIGNMENT_WEIGHT } })
    qzGrades.forEach(g => { if (g != null) { weightedSum += g * QUIZ_WEIGHT; totalWeight += QUIZ_WEIGHT } })

    const average = totalWeight > 0 ? Math.round((weightedSum / totalWeight) * 10) / 10 : null
    const allGraded = (asg.length > 0 || qz.length > 0) && asgGrades.every(g => g != null) && qzGrades.every(g => g != null)
    return { average, allGraded, passed: allGraded && average != null && average >= PASS_THRESHOLD }
  }

  // El certificado se entrega presencial, así que aquí no se genera ni se
  // envía nada — esto solo le avisa al admin quién ya terminó y aprobó el
  // curso, con sus datos de contacto, para que lo llame/escriba.
  function studentsReadyToCertify() {
    const results = []
    courses.forEach(course => {
      course.studentIds.forEach(studentId => {
        const already = certifications.some(c => c.studentId === studentId && c.courseId === course.id)
        if (already) return
        const grade = courseWeightedGrade(studentId, course.id)
        if (!grade.passed) return
        const courseGrades = gradesForStudent(studentId).find(g => g.course.id === course.id)
        const completedAt = (courseGrades?.rows ?? [])
          .map(r => r.gradedAt)
          .filter(Boolean)
          .sort()
          .at(-1) ?? null
        results.push({ studentId, courseId: course.id, course, student: directoryById(studentId), average: grade.average, completedAt })
      })
    })
    return results
  }

  // En cursos reales (remoteId) se guarda en CertificationsController; en los mock, solo en local.
  async function markCertified(studentId, courseId) {
    const course = courses.find(c => c.id === courseId)
    if (course?.remoteId) {
      const cert = fromApiCertification(await apiMarkCertification(Number(studentId), course.remoteId, user.token))
      setState(s => ({ ...s, certifications: [...s.certifications, cert] }))
      return
    }

    setState(s => ({
      ...s,
      certifications: [...s.certifications, { id: `cert_${Date.now()}`, studentId, courseId, markedAt: new Date().toISOString() }],
    }))
  }

  // Por si el admin marcó "contactado" por error — lo regresa a la lista de
  // pendientes por contactar.
  async function unmarkCertified(id) {
    const cert = certifications.find(c => c.id === id)
    if (cert?.remoteId) {
      await apiUnmarkCertification(cert.remoteId, user.token)
    }

    setState(s => ({ ...s, certifications: s.certifications.filter(c => c.id !== id) }))
  }

  function certifiedHistory() {
    return certifications
      .map(c => ({ ...c, course: courses.find(co => co.id === c.courseId), student: directoryById(c.studentId) }))
      .sort((a, b) => (b.markedAt ?? '').localeCompare(a.markedAt ?? ''))
  }

  const value = {
    directory, courses, topics, lessons, assignments, submissions, lessonProgress, quizzes, quizAttempts, documentTypes,
    addDirectoryUser, updateDirectoryUser, saveProfile, profileOf, toggleDirectoryUserActive, deleteDirectoryUser,
    addDocumentType, updateDocumentType, deleteDocumentType,
    addCourse, updateCourse, deleteCourse, enrollStudent, unenrollStudent,
    addTopic, updateTopic, deleteTopic,
    addLesson, updateLesson, deleteLesson, markLessonComplete,
    addAssignment, updateAssignment, deleteAssignment,
    addQuiz, updateQuiz, deleteQuiz, submitQuizAttempt, loadQuizAttempt, startQuizAttempt, remoteSyncError,
    submitAssignment, loadSubmission, gradeSubmission,
    directoryById, teacherName, studentName, assignablePeople,
    coursesByTeacher, coursesByStudent, listedCourses, publicCourses, isPublished, isAssignedTo, lessonsByCourse, assignmentsByCourse, submissionFor,
    quizzesByCourse, attemptFor,
    progressForStudentCourse, isLessonUnlocked,
    topicsByCourse, topicById, itemsByTopic, courseCompletion,
    submissionsPendingForTeacher, submissionsForTeacherCourse, gradesForStudent, courseWeightedGrade,
    reviewQuizAttempt, quizAttemptsPendingReview, allowRetry,
    sendMessage, threadMessages, markThreadRead, unreadMessageCount, staffConversations,
    studentConversations, unreadMessagesForUser, unseenGradesForStudent, markGradeSeen,
    certifications, studentsReadyToCertify, markCertified, unmarkCertified, certifiedHistory,
  }

  return <LMSContext.Provider value={value}>{children}</LMSContext.Provider>
}

export function useLMS() {
  const ctx = useContext(LMSContext)
  if (!ctx) throw new Error('useLMS must be used inside LMSProvider')
  return ctx
}
