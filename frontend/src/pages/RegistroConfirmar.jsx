import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, setToken, setUsuario } from '../api.js';
import fptLogo from '../assets/fpt-logo-full.png';

// Autorregistro: paso 2 (enlace del correo). Define la contraseña, crea la cuenta e inicia sesión.
export default function RegistroConfirmar() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const token = params.get('token') || '';
  const email = params.get('email') || '';
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [error, setError] = useState('');
  const [cargando, setCargando] = useState(false);

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    if (password.length < 8) return setError('La contraseña debe tener al menos 8 caracteres.');
    if (password !== password2) return setError('Las contraseñas no coinciden.');
    setCargando(true);
    try {
      const data = await api.post('/auth/registro/confirmar', { email, token, password });
      setToken(data.token);
      setUsuario(data.usuario);
      // Recarga completa para que AuthProvider tome la sesión recién guardada.
      window.location.hash = '#/';
      window.location.reload();
    } catch (err) {
      setError(err.message || 'No se pudo crear la cuenta.');
      setCargando(false);
    }
  }

  return (
    <div className="login-screen">
      <div className="login-card">
        <div className="login-brand">
          <div className="login-brand-mark"><img src={fptLogo} alt="Fitness Para Todos" /></div>
          <h1>Elige tu contraseña</h1>
          <p>{email}</p>
        </div>
        {!token || !email ? (
          <>
            <div className="alert alert-error">El enlace no es válido.</div>
            <Link to="/registro" className="btn btn-primary btn-block">Solicitar uno nuevo</Link>
          </>
        ) : (
          <>
            {error && <div className="alert alert-error">{error}</div>}
            <form onSubmit={handleSubmit}>
              <div className="field">
                <label htmlFor="p1">Contraseña (mínimo 8 caracteres)</label>
                <input id="p1" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="p2">Confirma la contraseña</label>
                <input id="p2" type="password" autoComplete="new-password" value={password2} onChange={(e) => setPassword2(e.target.value)} />
              </div>
              <button type="submit" className="btn btn-primary btn-block" disabled={cargando}>
                {cargando ? 'Creando cuenta…' : 'Crear mi cuenta'}
              </button>
            </form>
            {error && <p style={{ textAlign: 'center', marginTop: 16, fontSize: 13 }}><Link to="/registro">Solicitar un enlace nuevo</Link></p>}
          </>
        )}
      </div>
    </div>
  );
}
