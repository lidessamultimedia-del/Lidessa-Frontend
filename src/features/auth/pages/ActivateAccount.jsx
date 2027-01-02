import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { useToast } from '@/shared/context/ToastContext'
import FormField, { errorInputStyle } from '@/shared/components/FormField'

// Página del link que llega por correo cuando el admin invita a un profesor
// (o a otra cuenta) — antes no existía ninguna ruta para "/activar-cuenta",
// así que ese link no llevaba a ningún lado.
export default function ActivateAccount() {
  const [searchParams] = useSearchParams()
  const token = searchParams.get('token')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [fieldErrors, setFieldErrors] = useState({})
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [done, setDone] = useState(false)
  const { activateAccount } = useAuth()
  const { toast } = useToast()
  const navigate = useNavigate()

  if (!token) {
    return (
      <AuthMessage
        title="Enlace inválido"
        message="Este enlace de activación no es válido. Pida a su administrador que le envíe uno nuevo."
      />
    )
  }

  if (done) {
    return (
      <AuthMessage
        title="Cuenta activada"
        message="Su contraseña quedó configurada correctamente. Ya puede iniciar sesión."
        action={<Link to="/login" className="text-sm font-bold" style={{ color: 'var(--primary)' }}>Ir a iniciar sesión →</Link>}
      />
    )
  }

  async function handleSubmit(e) {
    e.preventDefault()
    setError('')
    const errors = {}
    if (!password) errors.password = 'La contraseña es obligatoria.'
    else if (password.length < 6) errors.password = 'Debe tener al menos 6 caracteres.'
    if (confirmPassword !== password) errors.confirmPassword = 'Las contraseñas no coinciden.'
    if (Object.keys(errors).length > 0) return setFieldErrors(errors)
    setFieldErrors({})
    setLoading(true)
    try {
      await activateAccount(token, password)
      toast('success', 'Cuenta activada', 'Su contraseña quedó configurada correctamente.')
      setDone(true)
      setTimeout(() => navigate('/login'), 2500)
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="min-h-screen grid lg:grid-cols-2" style={{ backgroundColor: 'var(--background)' }}>
      <div
        className="hidden lg:flex flex-col justify-between p-12 relative overflow-hidden"
        style={{
          backgroundImage: 'linear-gradient(135deg, rgba(0,81,135,0.75) 0%, rgba(61,49,21,0.8) 40%, rgba(20,20,20,0.9) 100%), url(/assets/fondo_de_login.avif)',
          backgroundSize: 'cover',
          backgroundPosition: 'center',
        }}
      >
        <Link to="/" className="relative flex items-center gap-2.5">
          <img src="/assets/logolidessa.webp" alt="Lidessa" style={{ width: 40, height: 40, objectFit: 'contain' }} />
          <span className="text-2xl font-black" style={{ fontFamily: 'var(--font-display)', color: 'white' }}>
            Lide<span style={{ color: '#84b6f4' }}>ssa</span>
          </span>
        </Link>

        <div className="relative">
          <p className="text-xs font-bold uppercase tracking-widest mb-4" style={{ color: '#84b6f4' }}>
            Activación de cuenta
          </p>
          <h1 className="text-4xl font-black text-white mb-4 leading-tight" style={{ fontFamily: 'var(--font-display)' }}>
            Defina su contraseña
          </h1>
          <p className="text-sm max-w-sm" style={{ color: '#c4dafa' }}>
            Su administrador ya creó su cuenta — solo falta que elija la contraseña con la que va a iniciar sesión.
          </p>
        </div>

        <p className="relative text-xs" style={{ color: '#6b8bb0' }}>
          © {new Date().getFullYear()} Lidessa. Todos los derechos reservados.
        </p>
      </div>

      <div className="flex items-center justify-center px-6 py-16">
        <div className="w-full max-w-sm">
          <Link to="/" className="lg:hidden flex items-center gap-2.5 mb-10">
            <img src="/assets/logolidessa.webp" alt="Lidessa" style={{ width: 36, height: 36, objectFit: 'contain' }} />
            <span className="text-xl font-black" style={{ fontFamily: 'var(--font-display)', color: 'var(--primary)' }}>
              Lide<span style={{ color: '#4d82bc' }}>ssa</span>
            </span>
          </Link>

          <h2 className="text-2xl font-black mb-2" style={{ fontFamily: 'var(--font-display)', color: 'var(--foreground)' }}>
            Defina su contraseña
          </h2>
          <p className="text-sm mb-8" style={{ color: 'var(--muted-foreground)' }}>
            Elija la contraseña con la que va a iniciar sesión en Lidessa.
          </p>

          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
            <Field label="Nueva contraseña" value={password} error={fieldErrors.password}
              onChange={v => { setPassword(v); setFieldErrors(f => ({ ...f, password: null })) }} />
            <Field label="Confirmar contraseña" value={confirmPassword} error={fieldErrors.confirmPassword}
              onChange={v => { setConfirmPassword(v); setFieldErrors(f => ({ ...f, confirmPassword: null })) }} />
            {error && (
              <p className="text-xs px-3 py-2 rounded-lg" style={{ backgroundColor: 'rgba(220,38,38,0.1)', color: '#dc2626', border: '1px solid rgba(220,38,38,0.2)' }}>
                {error}
              </p>
            )}
            <button type="submit" disabled={loading} className="w-full py-3 rounded-lg text-sm font-bold text-white transition-opacity hover:opacity-90 disabled:opacity-60 btn-shimmer">
              {loading ? 'Guardando...' : 'Activar mi cuenta'}
            </button>
          </form>

          <p className="text-sm text-center mt-8" style={{ color: 'var(--muted-foreground)' }}>
            <Link to="/login" style={{ color: 'var(--primary)', fontWeight: 600 }}>← Volver a iniciar sesión</Link>
          </p>
        </div>
      </div>
    </div>
  )
}

function Field({ label, value, error, onChange }) {
  return (
    <FormField label={label} error={error}>
      <input
        type="password"
        value={value}
        onChange={e => onChange(e.target.value)}
        className="w-full px-4 py-2.5 rounded-lg text-sm outline-none transition-all"
        style={{ backgroundColor: 'var(--muted)', border: '1px solid var(--border)', color: 'var(--foreground)', ...errorInputStyle(!!error) }}
        onFocus={e => { if (!error) e.target.style.borderColor = 'var(--accent)' }}
        onBlur={e => { if (!error) e.target.style.borderColor = 'var(--border)' }}
      />
    </FormField>
  )
}

function AuthMessage({ title, message, action }) {
  return (
    <div className="min-h-screen flex items-center justify-center px-6" style={{ backgroundColor: 'var(--background)' }}>
      <div className="w-full max-w-sm text-center">
        <Link to="/" className="flex items-center justify-center gap-2.5 mb-8">
          <img src="/assets/logolidessa.webp" alt="Lidessa" style={{ width: 36, height: 36, objectFit: 'contain' }} />
          <span className="text-xl font-black" style={{ fontFamily: 'var(--font-display)', color: 'var(--primary)' }}>
            Lide<span style={{ color: '#4d82bc' }}>ssa</span>
          </span>
        </Link>
        <h2 className="text-2xl font-black mb-2" style={{ fontFamily: 'var(--font-display)', color: 'var(--foreground)' }}>{title}</h2>
        <p className="text-sm mb-6" style={{ color: 'var(--muted-foreground)' }}>{message}</p>
        {action}
      </div>
    </div>
  )
}
