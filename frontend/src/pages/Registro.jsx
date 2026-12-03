import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import fptLogo from '../assets/fpt-logo-full.png';

// Autorregistro: paso 1 (captura nombre + correo @fpt.com.mx). El paso 2 es RegistroConfirmar.
export default function Registro() {
  const [nombre, setNombre] = useState('');
  const [email, setEmail] = useState('');
  const [area, setArea] = useState('');
  const [error, setError] = useState('');
  const [enviado, setEnviado] = useState('');
  const [cargando, setCargando] = useState(false);

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    const correo = email.trim().toLowerCase();
    if (!nombre.trim() || !correo) {
      setError('Escribe tu nombre completo y tu correo.');
      return;
    }
    if (!correo.endsWith('@fpt.com.mx')) {
      setError('Solo se permiten correos corporativos @fpt.com.mx.');
      return;
    }
    setCargando(true);
    try {
      const data = await api.post('/auth/registro', { nombre: nombre.trim(), email: correo, area: area.trim() || null });
      setEnviado(data?.mensaje || 'Revisa tu correo para confirmar tu cuenta.');
    } catch (err) {
      setError(err.message || 'No se pudo enviar la solicitud.');
    } finally {
      setCargando(false);
    }
  }

  return (
    <div className="login-screen">
      <div className="login-card">
        <div className="login-brand">
          <div className="login-brand-mark"><img src={fptLogo} alt="Fitness Para Todos" /></div>
          <h1>Crear cuenta</h1>
          <p>Con tu correo corporativo @fpt.com.mx</p>
        </div>

        {enviado ? (
          <>
            <div className="alert alert-success">{enviado}</div>
            <Link to="/login" className="btn btn-primary btn-block">Volver a iniciar sesión</Link>
          </>
        ) : (
          <>
            {error && <div className="alert alert-error">{error}</div>}
            <form onSubmit={handleSubmit}>
              <div className="field">
                <label htmlFor="nombre">Nombre completo</label>
                <input id="nombre" value={nombre} onChange={(e) => setNombre(e.target.value)} autoComplete="name" />
              </div>
              <div className="field">
                <label htmlFor="email">Correo corporativo</label>
                <input id="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)}
                  autoComplete="username" placeholder="nombre@fpt.com.mx" />
              </div>
              <div className="field">
                <label htmlFor="area">Área o club (opcional)</label>
                <input id="area" value={area} onChange={(e) => setArea(e.target.value)} />
              </div>
              <button type="submit" className="btn btn-primary btn-block" disabled={cargando}>
                {cargando ? 'Enviando…' : 'Enviarme el enlace de confirmación'}
              </button>
              <p style={{ fontSize: 12, color: 'var(--color-text-muted)', margin: '12px 0 0' }}>
                Te enviaremos un enlace para confirmar tu correo y elegir tu contraseña. Tu cuenta se crea con rol
                de solicitante; un administrador puede cambiarlo después.
              </p>
            </form>
            <p style={{ textAlign: 'center', marginTop: 16, fontSize: 13 }}>
              ¿Ya tienes cuenta? <Link to="/login">Inicia sesión</Link>
            </p>
          </>
        )}
      </div>
    </div>
  );
}
