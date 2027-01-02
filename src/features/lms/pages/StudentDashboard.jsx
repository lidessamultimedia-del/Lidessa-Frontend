import { parseDate } from '@/shared/lib/dates'
import { useState, useMemo, useEffect, useRef } from 'react'
import { useAuth } from '@/features/auth/context/AuthContext'
import { useLMS, MAX_GRADE, PASS_THRESHOLD } from '@/features/lms/context/LMSContext'
import { useToast } from '@/shared/context/ToastContext'
import { apiUploadAttachment, toFileUrl } from '@/shared/lib/api'
import DashboardShell from '@/features/lms/components/DashboardShell'
import ChatThread from '@/features/lms/components/ChatThread'
import AnimatedCounter from '@/shared/components/AnimatedCounter'
import AccountSettings from '@/shared/components/AccountSettings'
import Avatar from '@/shared/components/Avatar'
import Pagination, { paginate } from '@/shared/components/Pagination'
import { courseCardStyle } from '@/features/lms/utils/courseCard'
import {
  BarChart2, GraduationCap, ClipboardCheck, Check, Lock, BookOpen, FileText, Upload, Users,
  HelpCircle, Paperclip, Mail, Search, UserCog,
} from '@/shared/components/Icons'

const navItems = [
  { id: 'dashboard', label: 'Dashboard', icon: BarChart2 },
  { id: 'courses', label: 'Mis Cursos', icon: GraduationCap },
  { id: 'grades', label: 'Mis Calificaciones', icon: ClipboardCheck },
  { id: 'messages', label: 'Mensajes', icon: Mail },
  { id: 'settings', label: 'Configuración', icon: UserCog },
]

function formatDate(iso) {
  if (!iso) return '—'
  const d = parseDate(iso)
  const datePart = d.toLocaleDateString('es-CO', { day: '2-digit', month: 'short', year: 'numeric' })
  const hasTime = iso.includes('T') && !iso.endsWith('T00:00')
  return hasTime ? `${datePart}, ${d.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })}` : datePart
}

// Después de la fecha y hora límite, la actividad/examen deja de aparecerle
// al estudiante — a menos que ya la haya entregado/presentado (para que pueda
// seguir viendo su resultado).
function isStillVisible(kind, item, lms, studentId) {
  if (kind === 'lesson') return true
  if (new Date(item.dueDate) >= new Date()) return true
  return kind === 'assignment' ? !!lms.submissionFor(item.id, studentId) : !!lms.attemptFor(item.id, studentId)
}

function daysUntil(dateStr) {
  const diff = Math.ceil((new Date(dateStr) - new Date()) / (1000 * 60 * 60 * 24))
  if (diff < 0) return 'Vencida'
  if (diff === 0) return 'Vence hoy'
  if (diff === 1) return 'Vence en 1 día'
  return `Vence en ${diff} días`
}

export default function StudentDashboard({ theme, setTheme }) {
  const { user, allUsers } = useAuth()
  const studentId = user.id
  const lms = useLMS()
  const { toast } = useToast()

  const [section, setSection] = useState('dashboard')
  const [selectedCourseId, setSelectedCourseId] = useState(null)
  const [courseTab, setCourseTab] = useState('general')
  const [submitAssignmentId, setSubmitAssignmentId] = useState(null)
  const [submitLoading, setSubmitLoading] = useState(false)
  const [openQuizId, setOpenQuizId] = useState(null)
  // Tiempo restante que dio el servidor al abrir un examen real (ms); undefined = usar el cronómetro local.
  const [quizRemainingMs, setQuizRemainingMs] = useState(undefined)
  const [messageTarget, setMessageTarget] = useState(null)
  const [messagesSearch, setMessagesSearch] = useState('')
  const [lessonViewModal, setLessonViewModal] = useState(null)
  const [gradesCourseId, setGradesCourseId] = useState(null)
  // Paginación (10 por página) de cada lista larga del panel.
  const [coursesPage, setCoursesPage] = useState(1)
  const [messagesPage, setMessagesPage] = useState(1)
  const [participantsPage, setParticipantsPage] = useState(1)

  const myCourses = lms.coursesByStudent(studentId).filter(c => c.visible !== false)
  const selectedCourse = selectedCourseId ? lms.courses.find(c => c.id === selectedCourseId) : null
  const selectedCourseTeacher = selectedCourse ? lms.directoryById(selectedCourse.teacherId) : null
  const selectedCourseTeacherAvatar = selectedCourse ? allUsers.find(u => u.id === selectedCourse.teacherId)?.avatar : null
  const selectedCourseWg = selectedCourse ? lms.courseWeightedGrade(studentId, selectedCourse.id) : null
  // Primero el admin real sincronizado; si no hay (sesión mock), el de referencia.
  const adminId = lms.directory.find(u => u.role === 'admin')?.id ?? allUsers.find(u => u.role === 'admin')?.id

  const myAssignments = useMemo(() => {
    const courseIds = myCourses.map(c => c.id)
    return lms.assignments.filter(a => courseIds.includes(a.courseId)).filter(lms.isPublished).filter(a => lms.isAssignedTo(a, studentId))
  }, [myCourses, lms.assignments])

  const pendingAssignments = myAssignments.filter(a => new Date(a.dueDate) >= new Date()).filter(a => {
    const sub = lms.submissionFor(a.id, studentId)
    return !sub || sub.status === 'draft' || (sub.status === 'graded' && sub.grade < PASS_THRESHOLD && sub.retryAllowed)
  }).sort((a, b) => a.dueDate.localeCompare(b.dueDate))

  const myQuizzes = useMemo(() => {
    const courseIds = myCourses.map(c => c.id)
    return lms.quizzes.filter(q => courseIds.includes(q.courseId)).filter(lms.isPublished).filter(q => lms.isAssignedTo(q, studentId))
  }, [myCourses, lms.quizzes])

  const pendingQuizzes = myQuizzes.filter(q => new Date(q.dueDate) >= new Date()).filter(q => {
    const attempt = lms.attemptFor(q.id, studentId)
    if (!attempt) return true
    if (attempt.reviewed === false) return false
    return attempt.score < PASS_THRESHOLD && attempt.retryAllowed
  }).sort((a, b) => a.dueDate.localeCompare(b.dueDate))

  const unseenGrades = lms.unseenGradesForStudent(studentId)
  const unreadMessages = lms.unreadMessagesForUser(studentId)
  const conversations = lms.studentConversations(studentId)
  const filteredConversations = conversations.filter(c => {
    if (!messagesSearch.trim()) return true
    const other = lms.directoryById(c.otherId)
    const q = messagesSearch.trim().toLowerCase()
    return other?.name?.toLowerCase().includes(q) || other?.email?.toLowerCase().includes(q) || c.course.name?.toLowerCase().includes(q)
  })
  const { pageItems: pagedConversations, totalPages: messagesTotalPages, safePage: messagesSafePage } = paginate(filteredConversations, messagesPage)

  const gradesByCourse = lms.gradesForStudent(studentId)
  const overallGrades = gradesByCourse.flatMap(g => g.rows).filter(r => r.graded)
  const averageGrade = overallGrades.length
    ? Math.round((overallGrades.reduce((sum, r) => sum + r.grade, 0) / overallGrades.length) * 10) / 10
    : 0

  // Al salir de una tarea/examen se vuelve a su curso. Si se abrió desde el
  // Dashboard no había curso seleccionado y el detalle quedaba en blanco.
  function backToCourse(courseId) {
    setSelectedCourseId(courseId)
    setSection('courseDetail')
  }

  function openCourseDetail(courseId, tab = 'general') {
    setSelectedCourseId(courseId)
    setCourseTab(tab)
    setSection('courseDetail')
  }

  // Carga el borrador/entrega ya existente (si hay) desde el backend antes de
  // mostrar el formulario, para que el estudiante siga donde lo dejó.
  async function openSubmit(assignmentId) {
    setSubmitAssignmentId(assignmentId)
    setSection('submit')
    setSubmitLoading(true)
    try {
      await lms.loadSubmission(assignmentId)
    } catch (err) {
      toast('error', 'No se pudo cargar tu entrega anterior', err.message)
    } finally {
      setSubmitLoading(false)
    }
  }

  // Trae el intento existente del backend (si el examen es real) ANTES de
  // mostrar el formulario: QuizAttemptForm decide al montar si está bloqueado
  // y si arranca el cronómetro.
  async function openQuiz(quizId) {
    let attempt = null
    try {
      attempt = await lms.loadQuizAttempt(quizId)
    } catch (err) {
      toast('error', 'No se pudo cargar tu intento anterior', err.message)
    }
    // Solo se "abre" en el servidor (arranca el tiempo) si el estudiante
    // realmente puede presentarlo — mismo criterio que `locked` en el form.
    const canTake = !attempt || (attempt.reviewed && attempt.score < PASS_THRESHOLD && attempt.retryAllowed)
    let remaining
    if (canTake) {
      try {
        remaining = await lms.startQuizAttempt(quizId)
      } catch (err) {
        toast('error', 'No se pudo abrir el examen', err.message)
        return
      }
    }
    setQuizRemainingMs(remaining)
    setOpenQuizId(quizId)
    setSection('quiz')
  }

  function courseAverageGrade(courseId) {
    return lms.courseWeightedGrade(studentId, courseId).average
  }

  const submitAssignment = submitAssignmentId ? lms.assignments.find(a => a.id === submitAssignmentId) : null
  const submitCourse = submitAssignment ? lms.courses.find(c => c.id === submitAssignment.courseId) : null
  const submitExisting = submitAssignment ? lms.submissionFor(submitAssignment.id, studentId) : null

  const currentQuiz = openQuizId ? lms.quizzes.find(q => q.id === openQuizId) : null
  const currentQuizCourse = currentQuiz ? lms.courses.find(c => c.id === currentQuiz.courseId) : null
  const currentQuizAttempt = currentQuiz ? lms.attemptFor(currentQuiz.id, studentId) : null

  const sectionTitle = {
    dashboard: 'Panel del estudiante',
    courses: 'Mis cursos',
    courseDetail: selectedCourse?.name ?? 'Curso',
    submit: submitAssignment?.title ?? 'Entregar tarea',
    quiz: currentQuiz?.title ?? 'Examen',
    grades: 'Mis calificaciones',
    messages: 'Mensajes',
    settings: 'Configuración',
  }[section]

  return (
    <DashboardShell
      roleLabel="PANEL ESTUDIANTE"
      accent="blue"
      theme={theme}
      setTheme={setTheme}
      navItems={navItems}
      activeSection={['dashboard', 'courses', 'grades', 'messages', 'settings'].includes(section) ? section : 'courses'}
      onSectionChange={id => { setSection(id); setSelectedCourseId(null) }}
      title={sectionTitle}
      notifications={[
        ...unseenGrades.slice(0, 3).map(g => ({
          id: `grade_${g.kind}_${g.id}`,
          icon: g.grade >= PASS_THRESHOLD ? Check : ClipboardCheck,
          text: `"${g.item.title}" fue calificada: ${g.grade}/${MAX_GRADE}`,
          time: formatDate(g.gradedAt),
          onClick: () => { lms.markGradeSeen(g.kind, g.id); setSection('grades') },
        })),
        ...unreadMessages.slice(0, 3).map(m => {
          const course = lms.courses.find(c => c.id === m.courseId)
          return {
            id: `msg_${m.id}`,
            icon: Mail,
            text: `${lms.teacherName(m.fromId)}: "${m.body}"`,
            time: course?.name ?? '',
            onClick: () => { setMessageTarget({ courseId: m.courseId, otherId: m.fromId }); lms.markThreadRead(m.courseId, studentId, m.fromId) },
          }
        }),
        ...pendingAssignments.slice(0, 2).map(a => ({
          id: a.id,
          icon: ClipboardCheck,
          text: `"${a.title}" — ${daysUntil(a.dueDate)}`,
          time: lms.courses.find(c => c.id === a.courseId)?.name ?? '',
          onClick: () => openSubmit(a.id),
        })),
        ...pendingQuizzes.slice(0, 2).map(q => ({
          id: q.id,
          icon: HelpCircle,
          text: `"${q.title}" — ${daysUntil(q.dueDate)}`,
          time: lms.courses.find(c => c.id === q.courseId)?.name ?? '',
          onClick: () => openQuiz(q.id),
        })),
      ].slice(0, 5)}
    >
      {/* ── DASHBOARD ── */}
      {section === 'dashboard' && (
        <div style={{ animation: 'fadeUp 0.4s ease' }}>
          <p className="text-2xl font-black mb-1" style={{ fontFamily: 'var(--font-display)', color: 'var(--foreground)' }}>
            Hola, {user.name.split(' ')[0]}
          </p>
          <p className="text-sm mb-6" style={{ color: 'var(--muted-foreground)' }}>Este es tu progreso en Lidessa Formación.</p>

          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4 mb-8">
            {[
              { label: 'Mis Cursos', value: myCourses.length, icon: GraduationCap, color: 'var(--primary)' },
              { label: 'Actividades Pendientes', value: pendingAssignments.length + pendingQuizzes.length, icon: ClipboardCheck, color: '#d97706' },
              { label: 'Calificación Promedio', value: averageGrade, empty: overallGrades.length === 0, icon: BarChart2, color: '#7c3aed' },
            ].map(s => (
              <div key={s.label} className="rounded-2xl p-5" style={{ backgroundColor: 'var(--card)', border: '1px solid var(--border)', boxShadow: '0 1px 4px rgba(0,0,0,0.03)' }}>
                <div className="flex items-center justify-between mb-3">
                  <span className="flex items-center justify-center rounded-full shrink-0" style={{ width: 42, height: 42, backgroundColor: `${s.color}1a`, color: s.color }}>
                    <s.icon size={21} />
                  </span>
                  {s.empty ? (
                    <span className="text-sm font-bold text-right" style={{ color: 'var(--muted-foreground)' }}>Sin calificaciones</span>
                  ) : (
                    <AnimatedCounter target={s.value} suffix={s.suffix ?? ''} style={{ fontSize: 32, fontFamily: 'var(--font-display)', color: s.color, fontWeight: 900 }} />
                  )}
                </div>
                <p className="text-xs font-medium" style={{ color: 'var(--muted-foreground)' }}>{s.label}</p>
              </div>
            ))}
          </div>

          <h2 className="font-bold text-sm mb-3 pb-1.5" style={{ color: 'var(--foreground)', fontFamily: 'var(--font-display)', borderBottom: '2px solid var(--accent)', display: 'inline-block' }}>Mis cursos</h2>
          <div className="flex flex-wrap gap-3 mb-8">
            {myCourses.map(c => (
              <button key={c.id} onClick={() => openCourseDetail(c.id)}
                className="pl-3 pr-4 py-2.5 rounded-full text-sm font-semibold transition-all flex items-center gap-2"
                style={{ backgroundColor: 'var(--card)', border: '1px solid var(--border)', color: 'var(--foreground)' }}>
                <span style={{ width: 8, height: 8, borderRadius: '50%', backgroundColor: c.color ?? '#005187', flexShrink: 0 }} />
                {c.name}
              </button>
            ))}
            {myCourses.length === 0 && <p className="text-sm" style={{ color: 'var(--muted-foreground)' }}>No tiene cursos por el momento.</p>}
          </div>

          <h2 className="font-bold text-sm mb-3 pb-1.5" style={{ color: 'var(--foreground)', fontFamily: 'var(--font-display)', borderBottom: '2px solid var(--accent)', display: 'inline-block' }}>Tareas próximas a vencer</h2>
          <div className="rounded-2xl overflow-hidden mb-8" style={{ border: '1px solid var(--border)' }}>
            {pendingAssignments.length === 0 && (
              <p className="text-sm px-4 py-6 text-center" style={{ color: 'var(--muted-foreground)', backgroundColor: 'var(--card)' }}>¡Estás al día! No tienes tareas pendientes.</p>
            )}
            {pendingAssignments.slice(0, 6).map((item, i, arr) => (
              <div key={item.id} style={{ display: 'flex', gap: 12, padding: '14px 16px', alignItems: 'center', borderBottom: i < arr.length - 1 ? '1px solid var(--border)' : 'none', backgroundColor: 'var(--card)' }}>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold" style={{ color: 'var(--foreground)' }}>{item.title}</p>
                  <p className="text-xs mb-1" style={{ color: 'var(--muted-foreground)' }}>{lms.courses.find(c => c.id === item.courseId)?.name} · {daysUntil(item.dueDate)}</p>
                  {item.description && (
                    <p className="text-xs wrap-break-word" style={{ color: 'var(--muted-foreground)', opacity: 0.85 }}>{item.description}</p>
                  )}
                </div>
                <button onClick={() => openSubmit(item.id)}
                  className="text-xs px-3.5 py-1.5 rounded-full font-bold text-white shrink-0" style={{ backgroundColor: '#005187' }}>
                  Ver y entregar
                </button>
              </div>
            ))}
          </div>

          <h2 className="font-bold text-sm mb-3 pb-1.5" style={{ color: 'var(--foreground)', fontFamily: 'var(--font-display)', borderBottom: '2px solid var(--accent)', display: 'inline-block' }}>Exámenes próximos a vencer</h2>
          <div className="rounded-2xl overflow-hidden" style={{ border: '1px solid var(--border)' }}>
            {pendingQuizzes.length === 0 && (
              <p className="text-sm px-4 py-6 text-center" style={{ color: 'var(--muted-foreground)', backgroundColor: 'var(--card)' }}>¡Estás al día! No tienes exámenes pendientes.</p>
            )}
            {pendingQuizzes.slice(0, 6).map((item, i, arr) => (
              <div key={item.id} style={{ display: 'flex', gap: 12, padding: '14px 16px', alignItems: 'center', borderBottom: i < arr.length - 1 ? '1px solid var(--border)' : 'none', backgroundColor: 'var(--card)' }}>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold" style={{ color: 'var(--foreground)' }}>{item.title}</p>
                  <p className="text-xs mb-1" style={{ color: 'var(--muted-foreground)' }}>{lms.courses.find(c => c.id === item.courseId)?.name} · {daysUntil(item.dueDate)}</p>
                  {item.description && (
                    <p className="text-xs wrap-break-word" style={{ color: 'var(--muted-foreground)', opacity: 0.85 }}>{item.description}</p>
                  )}
                </div>
                <button onClick={() => openQuiz(item.id)}
                  className="text-xs px-3.5 py-1.5 rounded-full font-bold text-white shrink-0" style={{ backgroundColor: '#005187' }}>
                  Ver y responder
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── MIS CURSOS ── */}
      {section === 'courses' && (
        <div style={{ animation: 'fadeUp 0.4s ease' }}>
          <h2 className="text-xl font-black mb-6" style={{ fontFamily: 'var(--font-display)', color: 'var(--foreground)' }}>Mis cursos</h2>
          {(() => {
            const { pageItems: pagedMyCourses, totalPages: coursesTotalPages, safePage: coursesSafePage } = paginate(myCourses, coursesPage)
            return (
          <>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {pagedMyCourses.map((c, i) => {
              const progress = lms.progressForStudentCourse(studentId, c.id)
              const wg = lms.courseWeightedGrade(studentId, c.id)
              const badgeColor = wg.allGraded ? (wg.passed ? '#16a34a' : '#dc2626') : '#005187'
              return (
                <div key={c.id} className="group rounded-xl overflow-hidden transition-all duration-200 hover:shadow-lg hover:-translate-y-1"
                  style={{ backgroundColor: 'var(--card)', border: '1px solid var(--border)' }}>
                  <div className="relative overflow-hidden">
                    <button onClick={() => openCourseDetail(c.id)} className="block w-full text-left transition-transform duration-300 group-hover:scale-105"
                      style={{ height: 120, ...courseCardStyle(c, i) }} />
                    {wg.average != null && (
                      <span className="absolute top-2.5 right-2.5 text-xs font-black px-2 py-1 rounded-full shadow-sm"
                        style={{ backgroundColor: 'white', color: badgeColor }}>
                        {wg.average}/{MAX_GRADE} {wg.allGraded ? (wg.passed ? '✓' : '✗') : ''}
                      </span>
                    )}
                  </div>
                  <div className="p-4">
                    <button onClick={() => openCourseDetail(c.id)}
                      className="font-bold text-sm mb-0.5 leading-snug text-left hover:underline"
                      style={{ fontFamily: 'var(--font-display)', color: 'var(--accent)' }}>
                      {c.name}
                    </button>
                    <p className="text-xs mb-3" style={{ color: 'var(--muted-foreground)' }}>{c.category}</p>
                    <div className="mb-4">
                      <div className="flex justify-between text-xs mb-1" style={{ color: 'var(--muted-foreground)' }}>
                        <span>Progreso</span><span className="font-semibold">{progress.percent}%</span>
                      </div>
                      <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--muted)' }}>
                        <div className="h-full rounded-full transition-all duration-500" style={{ width: `${progress.percent}%`, backgroundColor: c.color ?? '#005187' }} />
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <button onClick={() => openCourseDetail(c.id)}
                        className="flex-1 py-1.5 rounded-lg text-xs font-bold text-white transition-opacity hover:opacity-90" style={{ backgroundColor: '#005187' }}>
                        Ver curso
                      </button>
                      <button onClick={() => setSection('grades')}
                        className="flex-1 py-1.5 rounded-lg text-xs font-bold transition-colors" style={{ border: '1px solid var(--border)', color: 'var(--foreground)' }}>
                        Calificaciones
                      </button>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
          {myCourses.length === 0 && (
            <p className="text-sm px-4 py-6 text-center rounded-xl" style={{ color: 'var(--muted-foreground)', backgroundColor: 'var(--card)', border: '1px solid var(--border)' }}>
              No tiene cursos por el momento.
            </p>
          )}
          <Pagination page={coursesSafePage} totalPages={coursesTotalPages} onChange={setCoursesPage} />
          </>
            )
          })()}
        </div>
      )}

      {/* ── DETALLE DE CURSO ── */}
      {section === 'courseDetail' && selectedCourse && (
        <div style={{ animation: 'fadeUp 0.4s ease' }}>
          <button onClick={() => setSection('courses')} className="text-xs font-semibold mb-3" style={{ color: 'var(--accent)' }}>← Volver a mis cursos</button>

          <div className="rounded-xl overflow-hidden mb-5" style={{ border: '1px solid var(--border)' }}>
            <div className="relative" style={{ height: 130, ...courseCardStyle(selectedCourse, 0) }}>
              <div style={{ position: 'absolute', inset: 0, background: 'linear-gradient(to top, rgba(0,0,0,0.6), transparent 65%)' }} />
              <h2 className="text-2xl font-black text-white relative" style={{ fontFamily: 'var(--font-display)', position: 'absolute', left: 20, right: 20, bottom: 16 }}>
                {selectedCourse.name}
              </h2>
            </div>
            <div className="p-4" style={{ backgroundColor: 'var(--card)' }}>
              <div className="flex items-center justify-between flex-wrap gap-3 mb-4">
                <div className="flex items-center gap-2.5 min-w-0">
                  <Avatar user={{ ...selectedCourseTeacher, avatar: selectedCourseTeacherAvatar }} size={36} />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold truncate" style={{ color: 'var(--foreground)' }}>{lms.teacherName(selectedCourse.teacherId)}</p>
                    <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>{selectedCourse.category}</p>
                  </div>
                </div>
                <div className="flex gap-2 shrink-0">
                  {selectedCourse.teacherId && (
                    <button onClick={() => {
                      setMessageTarget({ courseId: selectedCourse.id, otherId: selectedCourse.teacherId })
                      lms.markThreadRead(selectedCourse.id, studentId, selectedCourse.teacherId)
                    }}
                      className="text-xs px-3 py-1.5 rounded-lg font-bold flex items-center gap-1.5 relative"
                      style={{ backgroundColor: 'rgba(0,81,135,0.1)', color: 'var(--accent)', border: '1px solid rgba(0,81,135,0.2)' }}>
                      <Mail size={13} /> Mensaje al profesor
                      {lms.threadMessages(selectedCourse.id, studentId, selectedCourse.teacherId).some(m => m.fromId === selectedCourse.teacherId && !m.read) && (
                        <span className="w-2 h-2 rounded-full" style={{ backgroundColor: '#dc2626', position: 'absolute', top: -2, right: -2 }} />
                      )}
                    </button>
                  )}
                  {adminId && (
                    <button onClick={() => {
                      setMessageTarget({ courseId: selectedCourse.id, otherId: adminId })
                      lms.markThreadRead(selectedCourse.id, studentId, adminId)
                    }}
                      className="text-xs px-3 py-1.5 rounded-lg font-bold flex items-center gap-1.5 relative"
                      style={{ border: '1px solid var(--border)', color: 'var(--foreground)' }}>
                      <Mail size={13} /> Mensaje al administrador
                      {lms.threadMessages(selectedCourse.id, studentId, adminId).some(m => m.fromId === adminId && !m.read) && (
                        <span className="w-2 h-2 rounded-full" style={{ backgroundColor: '#dc2626', position: 'absolute', top: -2, right: -2 }} />
                      )}
                    </button>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-6">
                <div className="flex-1">
                  <div className="flex justify-between text-xs mb-1" style={{ color: 'var(--muted-foreground)' }}>
                    <span>Progreso</span><span className="font-semibold">{lms.progressForStudentCourse(studentId, selectedCourse.id).percent}%</span>
                  </div>
                  <div className="h-2 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--muted)' }}>
                    <div style={{ width: `${lms.progressForStudentCourse(studentId, selectedCourse.id).percent}%`, height: '100%', backgroundColor: selectedCourse.color ?? '#005187' }} />
                  </div>
                </div>
                <span className="text-xs font-black px-3 py-1.5 rounded-full shrink-0"
                  style={{
                    backgroundColor: selectedCourseWg.allGraded ? (selectedCourseWg.passed ? 'rgba(22,163,74,0.12)' : 'rgba(220,38,38,0.12)') : 'rgba(0,81,135,0.1)',
                    color: selectedCourseWg.allGraded ? (selectedCourseWg.passed ? '#16a34a' : '#dc2626') : 'var(--accent)',
                  }}>
                  {selectedCourseWg.average != null ? `${selectedCourseWg.average}/${MAX_GRADE}` : 'Sin calificar'} {selectedCourseWg.allGraded ? (selectedCourseWg.passed ? '✓' : '✗') : ''}
                </span>
              </div>
            </div>
          </div>

          <div className="flex gap-1 mb-5 rounded-xl p-1" style={{ backgroundColor: 'var(--muted)', width: 'fit-content' }}>
            {[
              { id: 'general', label: 'General', icon: FileText },
              { id: 'content', label: 'Contenido', icon: BookOpen },
              { id: 'participants', label: 'Participantes', icon: Users },
            ].map(t => (
              <button key={t.id} onClick={() => setCourseTab(t.id)}
                className="px-4 py-2 rounded-lg text-xs font-bold flex items-center gap-1.5"
                style={{ backgroundColor: courseTab === t.id ? 'var(--card)' : 'transparent', color: courseTab === t.id ? 'var(--accent)' : 'var(--muted-foreground)' }}>
                <t.icon size={14} /> {t.label}
              </button>
            ))}
          </div>

          {courseTab === 'general' && (
            <div>
              <h3 className="text-sm font-bold mb-2" style={{ fontFamily: 'var(--font-display)', color: 'var(--foreground)' }}>Descripción</h3>
              <p className="text-sm mb-5" style={{ color: 'var(--muted-foreground)' }}>{selectedCourse.description}</p>

              <h3 className="text-sm font-bold mb-2" style={{ fontFamily: 'var(--font-display)', color: 'var(--foreground)' }}>Información del curso</h3>
              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3 mb-5">
                {[
                  { icon: Users, label: 'Estudiantes inscritos', value: selectedCourse.studentIds.length, color: '#16a34a' },
                  { icon: BarChart2, label: 'Calificación promedio', value: courseAverageGrade(selectedCourse.id) != null ? `${courseAverageGrade(selectedCourse.id)}/${MAX_GRADE}` : 'Sin datos aún', color: '#d97706' },
                  { icon: BookOpen, label: 'Lecciones', value: lms.lessonsByCourse(selectedCourse.id).filter(lms.isPublished).length, color: '#0891b2' },
                ].map(s => (
                  <div key={s.label} className="rounded-xl p-3.5 flex items-center gap-3" style={{ backgroundColor: 'var(--card)', border: '1px solid var(--border)' }}>
                    <span className="flex items-center justify-center rounded-lg shrink-0" style={{ width: 36, height: 36, backgroundColor: `${s.color}1a`, color: s.color }}>
                      <s.icon size={17} />
                    </span>
                    <div className="min-w-0">
                      <p className="text-sm font-bold truncate" style={{ color: 'var(--foreground)' }}>{s.value}</p>
                      <p className="text-xs truncate" style={{ color: 'var(--muted-foreground)' }}>{s.label}</p>
                    </div>
                  </div>
                ))}
              </div>

              {(() => {
                const notExpired = item => new Date(item.dueDate) >= new Date()
                const pendingCourseAssignments = lms.assignmentsByCourse(selectedCourse.id).filter(lms.isPublished).filter(a => lms.isAssignedTo(a, studentId)).filter(notExpired).filter(a => {
                  const sub = lms.submissionFor(a.id, studentId)
                  return !sub || sub.status === 'draft' || (sub.status === 'graded' && sub.grade < PASS_THRESHOLD && sub.retryAllowed)
                })
                const pendingCourseQuizzes = lms.quizzesByCourse(selectedCourse.id).filter(lms.isPublished).filter(q => lms.isAssignedTo(q, studentId)).filter(notExpired).filter(q => {
                  const attempt = lms.attemptFor(q.id, studentId)
                  if (!attempt) return true
                  if (attempt.reviewed === false) return false
                  return attempt.score < PASS_THRESHOLD && attempt.retryAllowed
                })
                const row = (item, kind, i, arr) => (
                  <div key={item.id} style={{ display: 'flex', gap: 12, padding: '12px 16px', alignItems: 'center', borderBottom: i < arr.length - 1 ? '1px solid var(--border)' : 'none', backgroundColor: 'var(--card)' }}>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold" style={{ color: 'var(--foreground)' }}>{item.title}</p>
                      <p className="text-xs mb-1" style={{ color: 'var(--muted-foreground)' }}>{daysUntil(item.dueDate)}</p>
                      {item.description && (
                        <p className="text-xs wrap-break-word" style={{ color: 'var(--muted-foreground)', opacity: 0.85 }}>{item.description}</p>
                      )}
                    </div>
                    <button onClick={() => kind === 'assignment' ? openSubmit(item.id) : openQuiz(item.id)}
                      className="text-xs px-3 py-1.5 rounded-lg font-bold text-white shrink-0" style={{ backgroundColor: '#005187' }}>
                      {kind === 'assignment' ? 'Ir a la tarea →' : 'Ir al examen →'}
                    </button>
                  </div>
                )
                return (
                  <>
                    <h3 className="text-sm font-bold mb-2" style={{ fontFamily: 'var(--font-display)', color: 'var(--foreground)' }}>Tareas próximas</h3>
                    <div className="rounded-xl overflow-hidden mb-5" style={{ border: '1px solid var(--border)' }}>
                      {pendingCourseAssignments.length === 0
                        ? <p className="text-sm px-4 py-4 text-center" style={{ color: 'var(--muted-foreground)', backgroundColor: 'var(--card)' }}>No tienes tareas pendientes en este curso.</p>
                        : pendingCourseAssignments.map((a, i, arr) => row(a, 'assignment', i, arr))}
                    </div>

                    <h3 className="text-sm font-bold mb-2" style={{ fontFamily: 'var(--font-display)', color: 'var(--foreground)' }}>Exámenes próximos</h3>
                    <div className="rounded-xl overflow-hidden" style={{ border: '1px solid var(--border)' }}>
                      {pendingCourseQuizzes.length === 0
                        ? <p className="text-sm px-4 py-4 text-center" style={{ color: 'var(--muted-foreground)', backgroundColor: 'var(--card)' }}>No tienes exámenes pendientes en este curso.</p>
                        : pendingCourseQuizzes.map((q, i, arr) => row(q, 'quiz', i, arr))}
                    </div>
                  </>
                )
              })()}
            </div>
          )}

          {courseTab === 'content' && (
            <div>
              {lms.topicsByCourse(selectedCourse.id).map((topic, ti) => {
                const publishedItems = lms.itemsByTopic(topic.id)
                  .filter(({ item }) => lms.isPublished(item))
                  .filter(({ kind, item }) => kind === 'lesson' || lms.isAssignedTo(item, studentId))
                  .filter(({ kind, item }) => isStillVisible(kind, item, lms, studentId))
                return (
                <div key={topic.id} className="mb-5">
                  <h4 className="text-sm font-bold mb-2" style={{ fontFamily: 'var(--font-display)', color: 'var(--foreground)' }}>
                    {selectedCourse.format === 'weekly' ? 'Semana' : 'Tema'} {ti + 1}: {topic.title}
                  </h4>
                  <div className="rounded-xl overflow-hidden" style={{ border: '1px solid var(--border)' }}>
                    {publishedItems.map(({ kind, item }, i, arr) => (
                      <div key={item.id} style={{ display: 'flex', gap: 12, padding: '12px 16px', alignItems: 'center', borderBottom: i < arr.length - 1 ? '1px solid var(--border)' : 'none', backgroundColor: 'var(--card)' }}>
                        {kind === 'lesson' ? (
                          <LessonRow lms={lms} studentId={studentId} course={selectedCourse} lesson={item} onOpen={() => setLessonViewModal(item)} />
                        ) : kind === 'assignment' ? (
                          <AssignmentRow lms={lms} studentId={studentId} assignment={item} onSubmit={openSubmit} />
                        ) : (
                          <QuizRow lms={lms} studentId={studentId} quiz={item} onOpen={openQuiz} />
                        )}
                      </div>
                    ))}
                    {publishedItems.length === 0 && <p className="text-sm px-4 py-4 text-center" style={{ color: 'var(--muted-foreground)', backgroundColor: 'var(--card)' }}>Sin contenido en este tema todavía.</p>}
                  </div>
                </div>
                )
              })}
              {lms.topicsByCourse(selectedCourse.id).length === 0 && (
                <p className="text-sm px-4 py-6 text-center rounded-xl" style={{ color: 'var(--muted-foreground)', backgroundColor: 'var(--card)', border: '1px solid var(--border)' }}>
                  El profesor aún no ha publicado contenido en este curso.
                </p>
              )}
            </div>
          )}

          {courseTab === 'participants' && (() => {
            const courseParticipants = selectedCourse.studentIds.map(id => lms.directoryById(id)).filter(Boolean)
            const { pageItems: pagedParticipants, totalPages: participantsTotalPages, safePage: participantsSafePage } = paginate(courseParticipants, participantsPage)
            return (
            <div>
              <p className="text-xs font-bold uppercase tracking-wider mb-2" style={{ color: 'var(--muted-foreground)' }}>Profesor</p>
              <div className="rounded-xl p-3.5 flex items-center gap-3 mb-5" style={{ backgroundColor: 'var(--card)', border: '1px solid var(--border)', borderLeft: '3px solid var(--accent)' }}>
                <Avatar user={{ ...selectedCourseTeacher, avatar: selectedCourseTeacherAvatar }} size={40} />
                <div>
                  <p className="text-sm font-semibold" style={{ color: 'var(--foreground)' }}>{lms.teacherName(selectedCourse.teacherId)}</p>
                  <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>Profesor del curso</p>
                </div>
              </div>

              <p className="text-xs font-bold uppercase tracking-wider mb-2" style={{ color: 'var(--muted-foreground)' }}>
                Estudiantes ({selectedCourse.studentIds.length})
              </p>
              <div className="rounded-xl overflow-hidden" style={{ border: '1px solid var(--border)' }}>
                {pagedParticipants.map((s, i) => (
                  <div key={s.id} className="flex items-center gap-3" style={{ padding: '10px 16px', backgroundColor: 'var(--card)', borderTop: i > 0 ? '1px solid var(--border)' : 'none' }}>
                    <Avatar user={{ ...s, avatar: allUsers.find(u => u.id === s.id)?.avatar }} size={32} />
                    <div>
                      <p className="text-sm font-semibold" style={{ color: 'var(--foreground)' }}>{s.name}{s.id === studentId ? ' (Tú)' : ''}</p>
                      <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>Estudiante</p>
                    </div>
                  </div>
                ))}
              </div>
              <Pagination page={participantsSafePage} totalPages={participantsTotalPages} onChange={setParticipantsPage} />
            </div>
            )
          })()}
        </div>
      )}

      {/* ── ENVIAR TAREA ── */}
      {section === 'submit' && submitAssignment && submitLoading && (
        <p className="text-sm" style={{ color: 'var(--muted-foreground)' }}>Cargando tu entrega…</p>
      )}
      {section === 'submit' && submitAssignment && !submitLoading && (
        <SubmitAssignmentForm
          assignment={submitAssignment}
          course={submitCourse}
          existing={submitExisting}
          token={user.token}
          onCancel={() => backToCourse(submitAssignment.courseId)}
          onSubmit={async (data, draft) => {
            await lms.submitAssignment({ assignmentId: submitAssignment.id, ...data, draft })
            toast('success', draft ? 'Borrador guardado' : 'Tarea enviada', submitAssignment.title)
            backToCourse(submitAssignment.courseId)
          }}
        />
      )}

      {/* ── RESPONDER EXAMEN ── */}
      {section === 'quiz' && currentQuiz && (
        <QuizAttemptForm
          key={currentQuiz.id}
          quiz={currentQuiz}
          course={currentQuizCourse}
          existingAttempt={currentQuizAttempt}
          initialRemainingMs={quizRemainingMs}
          studentId={studentId}
          onCancel={() => backToCourse(currentQuiz.courseId)}
          onSubmit={async answers => {
            try {
              const score = await lms.submitQuizAttempt({ quizId: currentQuiz.id, studentId, answers })
              const hasOpen = currentQuiz.questions.some(q => q.type === 'open')
              toast('success', 'Examen entregado', hasOpen
                ? `${currentQuiz.title} — pendiente de revisión del profesor`
                : `${currentQuiz.title} — ${score}/${MAX_GRADE}`)
            } catch (err) {
              toast('error', 'No se pudo entregar el examen', err.message)
            }
          }}
          onTimeUp={() => toast('warning', 'Se acabó el tiempo', 'Tu examen se entregó automáticamente con las respuestas que tenías.')}
        />
      )}

      {/* ── MIS CALIFICACIONES ── */}
      {section === 'grades' && (
        <div style={{ animation: 'fadeUp 0.4s ease' }}>
          <div className="flex items-center justify-between mb-6">
            <h2 className="text-xl font-black pb-1.5" style={{ fontFamily: 'var(--font-display)', color: 'var(--foreground)', borderBottom: '2px solid var(--accent)', display: 'inline-block' }}>Mis calificaciones</h2>
            <div className="flex gap-2 no-print">
              <button onClick={() => window.print()}
                className="text-xs px-3 py-1.5 rounded-lg font-bold" style={{ border: '1px solid var(--border)', color: 'var(--foreground)' }}>
                Imprimir / PDF
              </button>
            </div>
          </div>
          {gradesByCourse.length === 0 && (
            <p className="text-sm px-4 py-6 text-center rounded-xl" style={{ color: 'var(--muted-foreground)', backgroundColor: 'var(--card)', border: '1px solid var(--border)' }}>
              No tiene calificaciones por el momento.
            </p>
          )}
          {gradesByCourse.length > 0 && (() => {
            const activeCourseId = gradesCourseId ?? gradesByCourse[0].course.id
            return (
              <div className="flex flex-wrap gap-1.5 mb-5 no-print">
                {gradesByCourse.map(({ course }) => (
                  <button key={course.id} onClick={() => setGradesCourseId(course.id)}
                    className="text-xs px-3 py-1.5 rounded-full font-bold transition-colors"
                    style={{
                      backgroundColor: activeCourseId === course.id ? 'var(--accent)' : 'var(--muted)',
                      color: activeCourseId === course.id ? 'white' : 'var(--muted-foreground)',
                    }}>
                    {course.name}
                  </button>
                ))}
              </div>
            )
          })()}
          {gradesByCourse.filter(({ course }) => course.id === (gradesCourseId ?? gradesByCourse[0]?.course.id)).map(({ course, rows, average, allGraded, passed }) => {
            const byTopic = {}
            rows.forEach(r => {
              const key = r.topicId ?? 'none'
              if (!byTopic[key]) byTopic[key] = []
              byTopic[key].push(r)
            })
            const cardTint = allGraded ? (passed ? 'color-mix(in srgb, #16a34a 5%, var(--card))' : 'color-mix(in srgb, #dc2626 5%, var(--card))') : 'var(--card)'
            const cardBorder = allGraded ? (passed ? 'rgba(22,163,74,0.3)' : 'rgba(220,38,38,0.3)') : 'var(--border)'
            return (
              <div key={course.id} className="mb-6 rounded-xl p-4" style={{ backgroundColor: cardTint, border: `1px solid ${cardBorder}` }}>
                <div className="flex items-center gap-2 mb-3 flex-wrap">
                  <h3 className="font-bold text-sm" style={{ fontFamily: 'var(--font-display)', color: 'var(--foreground)' }}>{course.name}</h3>
                  {average != null && (
                    <span className="text-xs font-bold px-2 py-0.5 rounded-full" style={{ backgroundColor: 'rgba(0,81,135,0.1)', color: 'var(--accent)' }}>
                      Promedio ponderado: {average}/{MAX_GRADE}
                    </span>
                  )}
                  {allGraded && (
                    <span className="text-xs font-bold px-2 py-0.5 rounded-full"
                      style={{ backgroundColor: passed ? 'rgba(22,163,74,0.12)' : 'rgba(220,38,38,0.12)', color: passed ? '#16a34a' : '#dc2626' }}>
                      {passed ? '✓ Aprobado' : '✗ Reprobado'}
                    </span>
                  )}
                </div>
                {rows.length === 0 && (
                  <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>Todavía no hay tareas ni exámenes publicados en este curso.</p>
                )}
                {Object.entries(byTopic).map(([topicId, topicRows]) => (
                  <div key={topicId} className="mb-3">
                    <p className="text-xs font-bold uppercase tracking-wider mb-1" style={{ color: 'var(--muted-foreground)' }}>
                      {topicId === 'none' ? 'Sin tema' : lms.topicById(topicId)?.title}
                    </p>
                    <div className="rounded-xl overflow-hidden" style={{ border: '1px solid var(--border)' }}>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr 1fr 1fr', padding: '8px 16px', backgroundColor: 'var(--muted)' }}>
                        {['Tipo', 'Actividad', 'Fecha', 'Nota'].map(h => (
                          <span key={h} className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--muted-foreground)' }}>{h}</span>
                        ))}
                      </div>
                      {topicRows.map(({ kind, item, graded, grade, maxScore, gradedAt }) => {
                        const gradeColor = grade >= PASS_THRESHOLD ? '#16a34a' : '#dc2626'
                        return (
                        <div key={item.id} style={{ display: 'grid', gridTemplateColumns: '1fr 2fr 1fr 1fr', padding: '10px 16px', borderTop: '1px solid var(--border)', backgroundColor: 'var(--card)' }}>
                          <span className="text-xs font-semibold" style={{ color: kind === 'assignment' ? '#7c3aed' : '#d97706' }}>
                            {kind === 'assignment' ? 'Tarea' : 'Examen'}
                          </span>
                          <span className="text-sm" style={{ color: 'var(--foreground)' }}>{item.title}</span>
                          <span className="text-sm" style={{ color: 'var(--muted-foreground)' }}>{graded ? formatDate(gradedAt) : '—'}</span>
                          <span>
                            {graded ? (
                              <span className="inline-flex items-center gap-1 text-xs font-bold px-2 py-1 rounded-lg" style={{ backgroundColor: `${gradeColor}1a`, color: gradeColor }}>
                                {grade}/{maxScore} {grade >= PASS_THRESHOLD ? '✓' : '✗'}
                              </span>
                            ) : (
                              <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>⏳ Pendiente</span>
                            )}
                          </span>
                        </div>
                        )
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )
          })}
        </div>
      )}

      {/* ── MENSAJES ── */}
      {section === 'messages' && (
        <div style={{ animation: 'fadeUp 0.4s ease' }}>
          <h2 className="text-xl font-black mb-3" style={{ fontFamily: 'var(--font-display)', color: 'var(--foreground)' }}>Mensajes</h2>
          <div className="flex items-center gap-2 px-3 py-2 rounded-lg mb-4" style={{ backgroundColor: 'var(--muted)', border: '1px solid var(--border)', maxWidth: 320 }}>
            <Search size={14} style={{ color: 'var(--muted-foreground)' }} />
            <input value={messagesSearch} onChange={e => setMessagesSearch(e.target.value)}
              placeholder="Buscar por nombre, correo o curso…"
              className="text-sm outline-none bg-transparent w-full" style={{ color: 'var(--foreground)' }} />
          </div>
          <div className="rounded-xl overflow-hidden" style={{ border: '1px solid var(--border)' }}>
            {pagedConversations.map((c, i, arr) => (
              <div key={`${c.course.id}_${c.otherId}`}
                onClick={() => {
                  setMessageTarget({ courseId: c.course.id, otherId: c.otherId })
                  lms.markThreadRead(c.course.id, studentId, c.otherId)
                }}
                className="cursor-pointer"
                style={{ display: 'flex', gap: 12, padding: '14px 16px', alignItems: 'center', borderBottom: i < arr.length - 1 ? '1px solid var(--border)' : 'none', backgroundColor: 'var(--card)' }}>
                <Avatar user={lms.directoryById(c.otherId)} size={36} />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold" style={{ color: 'var(--foreground)' }}>
                    {lms.teacherName(c.otherId)} <span className="text-xs font-normal" style={{ color: 'var(--muted-foreground)' }}>{c.otherId === adminId ? '· Administración' : '· Profesor'}</span>
                  </p>
                  <p className="text-xs truncate" style={{ color: 'var(--muted-foreground)' }}>
                    {c.course.name}{c.lastMessage ? ` · ${c.lastMessage.body}` : ' · Sin mensajes todavía'}
                  </p>
                </div>
                {c.unreadCount > 0 && (
                  <span className="text-xs font-bold text-white rounded-full px-2 py-0.5 shrink-0" style={{ backgroundColor: '#dc2626' }}>{c.unreadCount}</span>
                )}
              </div>
            ))}
            {filteredConversations.length === 0 && (
              <p className="text-sm px-4 py-6 text-center" style={{ color: 'var(--muted-foreground)' }}>
                {conversations.length === 0 ? 'Inscríbete a un curso para poder escribir mensajes.' : 'Nadie coincide con esa búsqueda.'}
              </p>
            )}
          </div>
          <Pagination page={messagesSafePage} totalPages={messagesTotalPages} onChange={setMessagesPage} />
        </div>
      )}

      {/* ── CONFIGURACIÓN ── */}
      {section === 'settings' && <AccountSettings />}

      {messageTarget && (() => {
        const targetCourse = lms.courses.find(c => c.id === messageTarget.courseId)
        if (!targetCourse) return null
        return (
        <div className="fixed inset-0 z-50 flex items-center justify-center px-4"
          style={{ backgroundColor: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(4px)' }}
          onClick={e => e.target === e.currentTarget && setMessageTarget(null)}>
          <div className="rounded-2xl p-6 max-w-lg w-full shadow-2xl" style={{ backgroundColor: 'var(--card)', border: '1px solid var(--border)', animation: 'fadeUp 0.25s ease' }}>
            <div className="flex items-center justify-between mb-1">
              <h3 className="text-lg font-black" style={{ fontFamily: 'var(--font-display)', color: 'var(--foreground)' }}>
                {lms.teacherName(messageTarget.otherId)}
              </h3>
              <button onClick={() => setMessageTarget(null)} className="text-sm" style={{ color: 'var(--muted-foreground)' }}>✕</button>
            </div>
            <p className="text-xs mb-4" style={{ color: 'var(--muted-foreground)' }}>{targetCourse.name}</p>
            <ChatThread
              messages={lms.threadMessages(messageTarget.courseId, studentId, messageTarget.otherId)}
              currentUserId={studentId}
              onSend={async body => {
                try {
                  await lms.sendMessage({ courseId: messageTarget.courseId, fromId: studentId, toId: messageTarget.otherId, body })
                } catch (err) {
                  toast('error', 'No se pudo enviar', err.message)
                }
              }}
            />
          </div>
        </div>
        )
      })()}

      {lessonViewModal && selectedCourse && (
        <LessonViewModal
          lesson={lessonViewModal}
          studentId={studentId}
          course={selectedCourse}
          lms={lms}
          onToast={toast}
          onClose={() => setLessonViewModal(null)}
        />
      )}
    </DashboardShell>
  )
}

function isImageFile(name) {
  return /\.(png|jpe?g|gif|webp|svg)$/i.test(name ?? '')
}
function isPdfFile(name) {
  return /\.pdf$/i.test(name ?? '')
}

function LessonViewModal({ lesson, studentId, course, lms, onToast, onClose }) {
  const done = lms.lessonProgress.some(p => p.studentId === studentId && p.lessonId === lesson.id)

  async function handleComplete() {
    try {
      await lms.markLessonComplete(studentId, course.id, lesson.id)
      onToast('success', 'Lección completada', lesson.title)
      onClose()
    } catch (err) {
      onToast('error', 'No se pudo completar', err.message)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center px-4"
      style={{ backgroundColor: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(4px)' }}
      onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="rounded-2xl p-6 max-w-lg w-full shadow-2xl"
        style={{ backgroundColor: 'var(--card)', border: '1px solid var(--border)', animation: 'fadeUp 0.25s ease', maxHeight: '85vh', overflowY: 'auto' }}>
        <div className="flex items-start justify-between gap-3 mb-1">
          <h3 className="text-lg font-black" style={{ fontFamily: 'var(--font-display)', color: 'var(--foreground)' }}>
            {lesson.title}
          </h3>
          <button onClick={onClose} className="text-sm shrink-0" style={{ color: 'var(--muted-foreground)' }}>✕</button>
        </div>
        {done && (
          <span className="text-xs font-bold px-2 py-0.5 rounded-full inline-block mt-2 mb-1" style={{ backgroundColor: 'rgba(22,163,74,0.12)', color: '#16a34a' }}>
            ✓ Completada
          </span>
        )}

        {lesson.content && (
          <p className="text-sm whitespace-pre-wrap mt-3 mb-4" style={{ color: 'var(--foreground)' }}>{lesson.content}</p>
        )}

        {lesson.fileName && (
          <div className="mb-4">
            <p className="text-xs font-bold uppercase tracking-wider mb-2" style={{ color: 'var(--muted-foreground)' }}>Material adjunto</p>
            {isImageFile(lesson.fileName) ? (
              <img src={lesson.fileData || toFileUrl(lesson.fileUrl)} alt={lesson.fileName} className="w-full rounded-lg mb-2"
                style={{ maxHeight: 360, objectFit: 'contain', backgroundColor: 'var(--muted)' }} />
            ) : isPdfFile(lesson.fileName) ? (
              <iframe src={lesson.fileData || toFileUrl(lesson.fileUrl)} title={lesson.fileName} className="w-full rounded-lg mb-2"
                style={{ height: 360, border: '1px solid var(--border)' }} />
            ) : null}
            <a href={lesson.fileData || toFileUrl(lesson.fileUrl)} download={lesson.fileName}
              className="flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-semibold transition-colors max-w-full"
              style={{ backgroundColor: 'rgba(0,81,135,0.1)', color: 'var(--accent)', border: '1px solid rgba(0,81,135,0.2)' }}>
              <Paperclip size={14} className="shrink-0" />
              <span className="wrap-break-word flex-1">{lesson.fileName}</span>
              {lesson.fileSize > 0 && (
                <span className="text-xs shrink-0" style={{ color: 'var(--muted-foreground)' }}>({(lesson.fileSize / 1024).toFixed(0)} KB)</span>
              )}
            </a>
          </div>
        )}

        {!lesson.content && !lesson.fileName && (
          <p className="text-sm mb-4" style={{ color: 'var(--muted-foreground)' }}>Esta lección no tiene contenido adicional.</p>
        )}

        <div className="flex gap-3 mt-2">
          <button type="button" onClick={onClose}
            className="flex-1 py-2.5 rounded-lg text-sm font-bold" style={{ border: '1px solid var(--border)', color: 'var(--foreground)' }}>
            Cerrar
          </button>
          {!done && (
            <button type="button" onClick={handleComplete}
              className="flex-1 py-2.5 rounded-lg text-sm font-bold text-white" style={{ backgroundColor: '#005187' }}>
              Marcar como completada
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

function LessonRow({ lms, studentId, course, lesson, onOpen }) {
  const done = lms.lessonProgress.some(p => p.studentId === studentId && p.lessonId === lesson.id)
  const unlocked = lms.isLessonUnlocked(studentId, course.id, lesson.id)
  return (
    <>
      <span style={{ color: done ? '#16a34a' : unlocked ? 'var(--muted-foreground)' : '#9ca3af' }}>
        {done ? <Check size={18} /> : unlocked ? <BookOpen size={18} /> : <Lock size={18} />}
      </span>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold" style={{ color: unlocked ? 'var(--foreground)' : 'var(--muted-foreground)' }}>{lesson.title}</p>
        {done && <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>Completada</p>}
        {!done && unlocked && <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>{lesson.content}</p>}
        {!unlocked && <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>Bloqueada — completa la lección anterior</p>}
        {unlocked && lesson.fileName && (
          <a href={lesson.fileData || toFileUrl(lesson.fileUrl)} download={lesson.fileName}
            className="text-xs flex items-start gap-1 mt-0.5 max-w-full" style={{ color: 'var(--accent)' }}>
            <Paperclip size={11} className="shrink-0 mt-0.5" /> <span className="wrap-break-word">{lesson.fileName}</span>
          </a>
        )}
      </div>
      {unlocked && !done && (
        <button onClick={onOpen}
          className="text-xs px-3 py-1.5 rounded-lg font-bold text-white shrink-0" style={{ backgroundColor: '#005187' }}>
          Empezar Lección
        </button>
      )}
    </>
  )
}

function AssignmentRow({ lms, studentId, assignment, onSubmit }) {
  const sub = lms.submissionFor(assignment.id, studentId)
  const passed = sub?.status === 'graded' && sub.grade >= PASS_THRESHOLD
  const expired = new Date(assignment.dueDate) < new Date()
  return (
    <>
      <span style={{ color: '#7c3aed' }}><FileText size={18} /></span>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold" style={{ color: 'var(--foreground)' }}>{assignment.title}</p>
        <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>Vence: {formatDate(assignment.dueDate)}</p>
        {assignment.fileName && (
          <a href={assignment.fileData || toFileUrl(assignment.fileUrl)} download={assignment.fileName}
            className="text-xs flex items-start gap-1 mt-0.5 max-w-full" style={{ color: '#7c3aed' }}>
            <Paperclip size={11} className="shrink-0 mt-0.5" /> <span className="wrap-break-word">{assignment.fileName}</span>
          </a>
        )}
      </div>
      {sub?.status === 'graded' && (
        <div className="flex flex-col items-end gap-1 shrink-0">
          <span className="text-xs px-3 py-1.5 rounded-full font-bold"
            style={{ backgroundColor: passed ? 'rgba(22,163,74,0.12)' : 'rgba(220,38,38,0.12)', color: passed ? '#16a34a' : '#dc2626' }}>
            {passed ? 'Aprobada' : 'No aprobada'} · {sub.grade}/{assignment.maxScore}
          </span>
          {!passed && !expired && !sub.retryAllowed && (
            <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>Pídele a tu profesor la opción de reintentar</span>
          )}
        </div>
      )}
      {sub?.status === 'submitted' && (
        <span className="text-xs px-3 py-1.5 rounded-full font-bold shrink-0" style={{ backgroundColor: 'rgba(0,81,135,0.1)', color: 'var(--accent)' }}>Enviada</span>
      )}
      {!passed && sub?.status !== 'submitted' && !expired && (!sub || sub.status === 'draft' || sub.retryAllowed) && (
        <button onClick={() => onSubmit(assignment.id)} className="text-xs px-3 py-1.5 rounded-lg font-bold text-white shrink-0" style={{ backgroundColor: '#005187' }}>
          {sub?.status === 'draft' ? 'Continuar' : sub?.status === 'graded' ? 'Reintentar' : 'Entregar'}
        </button>
      )}
    </>
  )
}

function QuizRow({ lms, studentId, quiz, onOpen }) {
  const attempt = lms.attemptFor(quiz.id, studentId)
  const pendingReview = attempt && attempt.reviewed === false
  const passed = attempt && !pendingReview && attempt.score >= PASS_THRESHOLD
  const expired = new Date(quiz.dueDate) < new Date()
  return (
    <>
      <span style={{ color: '#d97706' }}><HelpCircle size={18} /></span>
      <div className="flex-1">
        <p className="text-sm font-semibold" style={{ color: 'var(--foreground)' }}>{quiz.title}</p>
        <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
          Vence: {formatDate(quiz.dueDate)} · {quiz.questions?.length ?? 0} preguntas{quiz.timeLimitMinutes ? ` · ${quiz.timeLimitMinutes} min` : ''}
        </p>
      </div>
      {pendingReview && (
        <span className="text-xs px-3 py-1.5 rounded-full font-bold shrink-0" style={{ backgroundColor: 'rgba(217,119,6,0.12)', color: '#d97706' }}>
          Pendiente de revisión
        </span>
      )}
      {attempt && !pendingReview && (
        <div className="flex flex-col items-end gap-1 shrink-0">
          <span className="text-xs px-3 py-1.5 rounded-full font-bold"
            style={{ backgroundColor: passed ? 'rgba(22,163,74,0.12)' : 'rgba(220,38,38,0.12)', color: passed ? '#16a34a' : '#dc2626' }}>
            {passed ? 'Aprobado' : 'No aprobado'} · {attempt.score}/{MAX_GRADE}
          </span>
          {!passed && !expired && !attempt.retryAllowed && (
            <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>Pídele a tu profesor la opción de reintentar</span>
          )}
        </div>
      )}
      {!passed && !pendingReview && !expired && (!attempt || attempt.retryAllowed) && (
        <button onClick={() => onOpen(quiz.id)} className="text-xs px-3 py-1.5 rounded-lg font-bold text-white shrink-0" style={{ backgroundColor: '#005187' }}>
          {attempt ? 'Reintentar' : 'Responder'}
        </button>
      )}
    </>
  )
}

function formatCountdown(ms) {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000))
  const m = Math.floor(totalSeconds / 60)
  const s = totalSeconds % 60
  return `${m}:${s.toString().padStart(2, '0')}`
}

function QuizAttemptForm({ quiz: currentQuiz, course, existingAttempt, initialRemainingMs, studentId, onSubmit, onCancel, onTimeUp }) {
  // Las preguntas quedan fijas mientras se responde, aunque el profesor las edite.
  const [quiz] = useState(currentQuiz)
  const pendingReview = existingAttempt && existingAttempt.reviewed === false
  const locked = existingAttempt && (pendingReview || existingAttempt.score >= PASS_THRESHOLD || !existingAttempt.retryAllowed)
  const [answers, setAnswers] = useState(() => quiz.questions.map(q => q.type === 'open' ? '' : null))
  const [error, setError] = useState('')
  const answersRef = useRef(answers)
  answersRef.current = answers

  const timeLimitMs = quiz.timeLimitMinutes ? quiz.timeLimitMinutes * 60 * 1000 : null
  // En exámenes reales el tiempo lo manda el servidor (recargar no lo reinicia).
  const [remainingMs, setRemainingMs] = useState(() => (timeLimitMs && !locked ? (initialRemainingMs ?? timeLimitMs) : null))

  useEffect(() => {
    if (remainingMs === null) return
    if (remainingMs <= 0) {
      onSubmit(answersRef.current)
      onTimeUp?.()
      onCancel()
      return
    }
    const id = setInterval(() => {
      setRemainingMs(ms => {
        if (ms === null || ms > 1000) return ms === null ? ms : ms - 1000
        clearInterval(id)
        onSubmit(answersRef.current)
        onTimeUp?.()
        onCancel()
        return 0
      })
    }, 1000)
    return () => clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (locked) {
    return (
      <div style={{ animation: 'fadeUp 0.4s ease', maxWidth: 640 }}>
        <button onClick={onCancel} className="text-xs font-semibold mb-3" style={{ color: 'var(--accent)' }}>← Volver</button>
        <h2 className="text-xl font-black mb-1" style={{ fontFamily: 'var(--font-display)', color: 'var(--foreground)' }}>{quiz.title}</h2>
        <p className="text-sm mb-4" style={{ color: 'var(--muted-foreground)' }}>{course?.name}</p>
        <div className="rounded-xl p-5" style={{ backgroundColor: 'var(--card)', border: '1px solid var(--border)' }}>
          {pendingReview ? (
            <>
              <p className="text-sm font-bold mb-1" style={{ color: '#d97706' }}>Tu examen está pendiente de revisión</p>
              <p className="text-sm" style={{ color: 'var(--foreground)' }}>Tiene preguntas de respuesta abierta — el profesor las lee y te pone la nota final.</p>
            </>
          ) : existingAttempt.score >= PASS_THRESHOLD ? (
            <>
              <p className="text-sm font-bold mb-1" style={{ color: '#16a34a' }}>Ya aprobaste este examen</p>
              <p className="text-sm" style={{ color: 'var(--foreground)' }}>Tu calificación: <strong>{existingAttempt.score}/{MAX_GRADE}</strong></p>
            </>
          ) : (
            <>
              <p className="text-sm font-bold mb-1" style={{ color: '#dc2626' }}>No aprobaste este examen</p>
              <p className="text-sm" style={{ color: 'var(--foreground)' }}>Tu calificación: <strong>{existingAttempt.score}/{MAX_GRADE}</strong></p>
              <p className="text-xs mt-1" style={{ color: 'var(--muted-foreground)' }}>Pídele a tu profesor la opción de reintentar.</p>
            </>
          )}
          <p className="text-xs mt-1" style={{ color: 'var(--muted-foreground)' }}>Entregado: {formatDate(existingAttempt.submittedAt)}</p>
        </div>
      </div>
    )
  }

  function handleSubmit() {
    const missing = quiz.questions.some((q, i) => q.type === 'open' ? !answers[i]?.trim() : answers[i] === null)
    if (missing) { setError('Responde todas las preguntas antes de entregar.'); return }
    setError('')
    onSubmit(answers)
    onCancel()
  }

  return (
    <div style={{ animation: 'fadeUp 0.4s ease', maxWidth: 640 }}>
      <button onClick={onCancel} className="text-xs font-semibold mb-3" style={{ color: 'var(--accent)' }}>← Volver</button>
      <div className="flex items-start justify-between gap-3 mb-1">
        <h2 className="text-xl font-black" style={{ fontFamily: 'var(--font-display)', color: 'var(--foreground)' }}>{quiz.title}</h2>
        {remainingMs !== null && (
          <span className="text-sm font-black px-3 py-1 rounded-lg shrink-0"
            style={{ backgroundColor: remainingMs < 5 * 60 * 1000 ? 'rgba(220,38,38,0.12)' : 'rgba(217,119,6,0.12)', color: remainingMs < 5 * 60 * 1000 ? '#dc2626' : '#d97706' }}>
            ⏱ {formatCountdown(remainingMs)}
          </span>
        )}
      </div>
      <p className="text-sm mb-4" style={{ color: 'var(--muted-foreground)' }}>{course?.name}</p>

      <div className="rounded-xl p-4 mb-5" style={{ backgroundColor: 'var(--card)', border: '1px solid var(--border)' }}>
        <p className="text-sm mb-2" style={{ color: 'var(--foreground)' }}>{quiz.description}</p>
        <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
          Fecha límite: {formatDate(quiz.dueDate)} · {daysUntil(quiz.dueDate)}
          {quiz.timeLimitMinutes ? ` · Tienes ${quiz.timeLimitMinutes} minutos desde que abres el examen` : ''}
          {quiz.questions.some(q => q.type === 'open')
            ? ' · Tiene preguntas abiertas: el profesor las revisa y te pone la nota final'
            : ' · Se califica automáticamente al entregar'}
        </p>
      </div>

      {existingAttempt && !locked && (
        <p className="text-xs px-3 py-2 rounded-lg mb-4" style={{ backgroundColor: 'rgba(220,38,38,0.1)', color: '#dc2626' }}>
          Tu intento anterior fue {existingAttempt.score}/{MAX_GRADE} (no aprobado). Este intento reemplaza al anterior.
        </p>
      )}

      <div className="space-y-4">
        {quiz.questions.map((q, qi) => (
          <div key={q.id} className="rounded-xl p-4" style={{ backgroundColor: 'var(--card)', border: '1px solid var(--border)' }}>
            <p className="text-sm font-semibold mb-3" style={{ color: 'var(--foreground)' }}>{qi + 1}. {q.text}</p>
            {q.type === 'open' ? (
              <textarea rows={4} value={answers[qi] ?? ''}
                onChange={e => { const v = e.target.value; setAnswers(a => a.map((val, i) => i === qi ? v : val)); setError('') }}
                placeholder="Escribe tu respuesta…"
                className="w-full px-3 py-2 rounded-lg text-sm outline-none resize-none"
                style={{ backgroundColor: 'var(--muted)', border: '1px solid var(--border)', color: 'var(--foreground)' }} />
            ) : (
              <div className="space-y-2">
                {q.options.map((opt, oi) => (
                  <label key={oi} className="flex items-center gap-2 text-sm cursor-pointer" style={{ color: 'var(--foreground)' }}>
                    <input type="radio" name={`q-${q.id}`} checked={answers[qi] === oi}
                      onChange={() => { setAnswers(a => a.map((v, i) => i === qi ? oi : v)); setError('') }} />
                    {opt}
                  </label>
                ))}
              </div>
            )}
          </div>
        ))}

        {error && (
          <p className="text-xs px-3 py-2 rounded-lg" style={{ backgroundColor: 'rgba(220,38,38,0.1)', color: '#dc2626' }}>⚠ {error}</p>
        )}
        <p className="text-xs px-3 py-2 rounded-lg" style={{ backgroundColor: 'rgba(217,119,6,0.1)', color: '#d97706' }}>
          ⚠ Una vez entregado no podrás cambiar tus respuestas.
        </p>
        <div className="flex gap-3">
          <button onClick={onCancel} className="flex-1 py-2.5 rounded-lg text-sm font-bold" style={{ border: '1px solid var(--border)', color: 'var(--foreground)' }}>Cancelar</button>
          <button onClick={handleSubmit} className="flex-1 py-2.5 rounded-lg text-sm font-bold text-white" style={{ backgroundColor: '#005187' }}>
            Entregar Examen
          </button>
        </div>
      </div>
    </div>
  )
}

function SubmitAssignmentForm({ assignment, course, existing, token, onSubmit, onCancel }) {
  const [fileName, setFileName] = useState(existing?.fileName ?? '')
  const [fileUrl, setFileUrl] = useState(existing?.fileUrl ?? '')
  const [fileSize, setFileSize] = useState(existing?.fileSize ?? 0)
  const [textResponse, setTextResponse] = useState(existing?.textResponse ?? '')
  const [notes, setNotes] = useState(existing?.notes ?? '')
  const [confirmed, setConfirmed] = useState(false)
  const [submitError, setSubmitError] = useState('')
  const [uploading, setUploading] = useState(false)
  const [saving, setSaving] = useState(false)

  const hasFile = !!fileName
  const busy = uploading || saving

  async function handleFileChange(e) {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    setSubmitError('')
    setUploading(true)
    try {
      const result = await apiUploadAttachment(f, token)
      setFileName(result.fileName); setFileUrl(result.url); setFileSize(result.sizeBytes)
      setConfirmed(false)
    } catch (err) {
      setSubmitError(err.message)
    } finally {
      setUploading(false)
    }
  }

  async function handle(draft) {
    if (!draft && !hasFile && !textResponse.trim()) {
      setSubmitError('Adjunta un archivo o escribe una respuesta antes de entregar.')
      return
    }
    setSubmitError('')
    setSaving(true)
    try {
      await onSubmit({ fileName, fileUrl, fileSize, textResponse, notes }, draft)
    } catch (err) {
      setSubmitError(err.message)
      setSaving(false)
    }
  }

  return (
    <div style={{ animation: 'fadeUp 0.4s ease', maxWidth: 640 }}>
      <button onClick={onCancel} className="text-xs font-semibold mb-3" style={{ color: 'var(--accent)' }}>← Volver</button>
      <h2 className="text-xl font-black mb-1" style={{ fontFamily: 'var(--font-display)', color: 'var(--foreground)' }}>Enviar: {assignment.title}</h2>
      <p className="text-sm mb-4" style={{ color: 'var(--muted-foreground)' }}>{course?.name}</p>

      <p className="text-xs font-bold uppercase tracking-wider mb-2" style={{ color: 'var(--muted-foreground)' }}>La actividad</p>
      <div className="rounded-xl p-4 mb-5" style={{ backgroundColor: 'var(--card)', border: '1px solid var(--border)' }}>
        <p className="text-sm mb-2 wrap-break-word" style={{ color: 'var(--foreground)' }}>{assignment.description}</p>
        {assignment.fileName && (
          <a href={assignment.fileData || toFileUrl(assignment.fileUrl)} download={assignment.fileName}
            className="flex items-start gap-2 px-3 py-2 mb-2 rounded-lg text-sm font-semibold max-w-full"
            style={{ backgroundColor: 'rgba(124,58,237,0.1)', color: '#7c3aed', border: '1px solid rgba(124,58,237,0.2)' }}>
            <Paperclip size={14} className="shrink-0 mt-0.5" />
            <span className="wrap-break-word">{assignment.fileName} — descargar</span>
          </a>
        )}
        <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>Fecha límite: {formatDate(assignment.dueDate)} · {daysUntil(assignment.dueDate)} · Calificación máxima: {assignment.maxScore} pts</p>
      </div>

      <p className="text-xs font-bold uppercase tracking-wider mb-2" style={{ color: 'var(--muted-foreground)' }}>Tu entrega</p>
      <div className="space-y-4">
        <div>
          <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--foreground)' }}>Cargar archivo (PDF, DOC, DOCX)</label>
          <div className="flex items-center gap-2 px-3 py-2.5 rounded-lg" style={{ backgroundColor: 'var(--muted)', border: '1px solid var(--border)' }}>
            <Upload size={16} style={{ color: 'var(--muted-foreground)' }} />
            <input type="file" accept=".pdf,.doc,.docx" onChange={handleFileChange} disabled={busy} className="text-sm" style={{ color: 'var(--foreground)' }} />
          </div>
          {uploading && <p className="text-xs mt-1" style={{ color: 'var(--muted-foreground)' }}>Subiendo archivo…</p>}
          {!uploading && hasFile && (
            <p className="text-xs mt-1" style={{ color: 'var(--muted-foreground)' }}>
              Archivo actual: {fileUrl ? (
                <a href={toFileUrl(fileUrl)} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)' }}>{fileName}</a>
              ) : fileName} ({(fileSize / 1024).toFixed(0)} KB)
            </p>
          )}
        </div>
        <div>
          <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--foreground)' }}>O escribir respuesta</label>
          <textarea rows={6} value={textResponse} onChange={e => { setTextResponse(e.target.value); setSubmitError('') }}
            className="w-full px-3 py-2.5 rounded-lg text-sm outline-none resize-none"
            style={{ backgroundColor: 'var(--muted)', border: '1px solid var(--border)', color: 'var(--foreground)' }} />
        </div>
        <div>
          <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--foreground)' }}>Observaciones (opcional)</label>
          <textarea rows={2} value={notes} onChange={e => setNotes(e.target.value)}
            className="w-full px-3 py-2.5 rounded-lg text-sm outline-none resize-none"
            style={{ backgroundColor: 'var(--muted)', border: '1px solid var(--border)', color: 'var(--foreground)' }} />
        </div>
        {hasFile && (
          <label className="flex items-center gap-2 text-sm" style={{ color: 'var(--foreground)' }}>
            <input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
            Confirmar envío
          </label>
        )}
        {submitError && (
          <p className="text-xs px-3 py-2 rounded-lg" style={{ backgroundColor: 'rgba(220,38,38,0.1)', color: '#dc2626' }}>
            ⚠ {submitError}
          </p>
        )}
        <p className="text-xs px-3 py-2 rounded-lg" style={{ backgroundColor: 'rgba(217,119,6,0.1)', color: '#d97706' }}>
          ⚠ Una vez entregues no podrás hacer cambios visibles como pendiente. Revisa bien antes de enviar.
        </p>
        <div className="flex gap-3">
          <button onClick={onCancel} disabled={busy} className="flex-1 py-2.5 rounded-lg text-sm font-bold disabled:opacity-50" style={{ border: '1px solid var(--border)', color: 'var(--foreground)' }}>Cancelar</button>
          <button onClick={() => handle(true)} disabled={busy}
            className="flex-1 py-2.5 rounded-lg text-sm font-bold disabled:opacity-50" style={{ border: '1px solid var(--border)', color: 'var(--accent)' }}>
            {saving ? 'Guardando…' : 'Guardar borrador'}
          </button>
          <button onClick={() => handle(false)} disabled={busy || (hasFile && !confirmed)}
            className="flex-1 py-2.5 rounded-lg text-sm font-bold text-white disabled:opacity-50" style={{ backgroundColor: '#005187' }}>
            {saving ? 'Enviando…' : 'Entregar Tarea'}
          </button>
        </div>
      </div>
    </div>
  )
}
