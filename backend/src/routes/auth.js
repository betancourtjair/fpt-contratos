const express = require('express');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { query } = require('../db');
const asyncHandler = require('../utils/asyncHandler');
const { badRequest, unauthorized, traducirErrorPostgres } = require('../utils/errors');
const { requireAuth, requireRole } = require('../middleware/auth');
const { enviarCorreo } = require('../email');
const { ROLES_NIVEL_ADMIN } = require('../utils/roles');

const router = express.Router();

const ROLES_VALIDOS = ['super_admin', 'admin', 'juridico', 'cabeza_juridico', 'aprobador', 'solicitante', 'ceo', 'cfo', 'operaciones', 'lectura'];
// Igual que en usuarios.js: CEO/CFO/Cabeza de Jurídico son un "puesto" y, como super_admin, solo
// un super_admin puede asignarlos (los pasos de flujo ya identifican a la persona fija por id,
// no por rol).
const ROLES_SOLO_SUPER_ADMIN = ['super_admin', 'ceo', 'cfo', 'cabeza_juridico'];

// URL del sitio para incluir en el correo de bienvenida. Configurable vía env (Render);
// si no se define, cae al dominio propio de FPT Contratos.
const FRONTEND_URL = process.env.FRONTEND_URL || 'https://contratos.fpt.com.mx/';

function firmarToken(usuario) {
  return jwt.sign(
    { id: usuario.id, email: usuario.email, nombre: usuario.nombre, rol: usuario.rol },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '8h' }
  );
}

function serializarUsuario(row) {
  if (!row) return null;
  const { password_hash, ...resto } = row;
  return resto;
}

// POST /api/auth/login
router.post(
  '/login',
  asyncHandler(async (req, res) => {
    const { email, password } = req.body || {};
    if (!email || !password) throw badRequest('email y password son requeridos.');

    const { rows } = await query('SELECT * FROM usuarios WHERE email = $1', [String(email).toLowerCase()]);
    const usuario = rows[0];
    if (!usuario) throw unauthorized('Credenciales inválidas.');
    if (!usuario.activo) throw unauthorized('El usuario está desactivado.');

    const passwordOk = await bcrypt.compare(password, usuario.password_hash);
    if (!passwordOk) throw unauthorized('Credenciales inválidas.');

    const token = firmarToken(usuario);
    res.json({ token, usuario: serializarUsuario(usuario) });
  })
);

// ---------------------------------------------------------------------------
// Autorregistro (publico) con correo @fpt.com.mx.
// Flujo: la persona captura nombre + correo -> se le manda un enlace de verificacion (1 hora) ->
// al abrirlo define su contrasena y SOLO ENTONCES se crea la cuenta, siempre con rol
// "solicitante" (un admin/super_admin lo cambia despues en Administracion > Usuarios). Asi nadie
// puede darse de alta con un correo que no es suyo, y ninguna contrasena viaja por correo.
// ---------------------------------------------------------------------------
const DOMINIO_REGISTRO = '@fpt.com.mx';
const REGISTRO_VIGENCIA_MIN = 60;
const REGISTRO_REENVIO_SEG = 60;

let tablaRegistroLista = null;
function asegurarTablaRegistro() {
  if (!tablaRegistroLista) {
    tablaRegistroLista = query(`CREATE TABLE IF NOT EXISTS registro_pendientes (
      email TEXT PRIMARY KEY,
      nombre TEXT NOT NULL,
      area TEXT,
      token_hash TEXT NOT NULL,
      expira_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`).catch((err) => {
      tablaRegistroLista = null;
      throw err;
    });
  }
  return tablaRegistroLista;
}

const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

// Limite simple por IP (en memoria) para que el endpoint publico no sirva para mandar correos en masa.
const intentosPorIp = new Map();
function limitarPorIp(req, max = 10, ventanaMs = 15 * 60 * 1000) {
  const ip = req.ip || 'x';
  const ahora = Date.now();
  const lista = (intentosPorIp.get(ip) || []).filter((t) => ahora - t < ventanaMs);
  if (lista.length >= max) throw badRequest('Demasiados intentos. Espera unos minutos e intentalo de nuevo.');
  lista.push(ahora);
  intentosPorIp.set(ip, lista);
}

const MENSAJE_REGISTRO_OK =
  'Si el correo es valido, te enviamos un enlace para confirmar tu cuenta. Revisa tu bandeja (y spam); el enlace vence en 1 hora.';

// POST /api/auth/registro  { nombre, email, area? }
router.post(
  '/registro',
  asyncHandler(async (req, res) => {
    limitarPorIp(req);
    const { nombre, email, area } = req.body || {};
    const correo = String(email || '').trim().toLowerCase();
    const nombreLimpio = String(nombre || '').trim().replace(/\s+/g, ' ');
    if (!nombreLimpio || nombreLimpio.length < 3) throw badRequest('Escribe tu nombre completo.');
    if (!/^[a-z0-9._%+-]+@fpt\.com\.mx$/.test(correo)) {
      throw badRequest(`Solo se permiten correos corporativos (${DOMINIO_REGISTRO}).`);
    }

    await asegurarTablaRegistro();

    // Respuesta identica exista o no la cuenta, para no revelar que correos estan registrados.
    const { rows: existentes } = await query('SELECT id FROM usuarios WHERE email = $1', [correo]);
    if (existentes[0]) return res.json({ mensaje: MENSAJE_REGISTRO_OK });

    const { rows: previos } = await query(
      'SELECT EXTRACT(EPOCH FROM (now() - created_at)) AS seg FROM registro_pendientes WHERE email = $1',
      [correo]
    );
    if (previos[0] && Number(previos[0].seg) < REGISTRO_REENVIO_SEG) {
      throw badRequest('Ya enviamos un enlace hace un momento. Espera un minuto antes de pedir otro.');
    }

    const token = crypto.randomBytes(32).toString('hex');
    await query(
      `INSERT INTO registro_pendientes (email, nombre, area, token_hash, expira_at, created_at)
       VALUES ($1, $2, $3, $4, now() + ($5 || ' minutes')::interval, now())
       ON CONFLICT (email) DO UPDATE
         SET nombre = EXCLUDED.nombre, area = EXCLUDED.area, token_hash = EXCLUDED.token_hash,
             expira_at = EXCLUDED.expira_at, created_at = now()`,
      [correo, nombreLimpio, area ? String(area).trim() : null, hashToken(token), String(REGISTRO_VIGENCIA_MIN)]
    );

    const base = FRONTEND_URL.replace(/#.*$/, '').replace(/\/?$/, '/');
    const enlace = `${base}#/registro/confirmar?token=${token}&email=${encodeURIComponent(correo)}`;
    try {
      await enviarCorreo(
        correo,
        'Confirma tu cuenta de FPT Contratos',
        `<p style="margin:0 0 16px;">Hola ${nombreLimpio.replace(/[<>&]/g, '')}, recibimos una solicitud para crear tu cuenta en <b>FPT Contratos</b>.</p>
         <p style="margin:0 0 20px;">Confirma tu correo y elige tu contrasena con el siguiente boton. El enlace vence en ${REGISTRO_VIGENCIA_MIN} minutos.</p>
         <table role="presentation" cellpadding="0" cellspacing="0" border="0">
           <tr>
             <td style="border-radius:6px; background:#592c82;">
               <a href="${enlace}" style="display:inline-block; padding:12px 24px; color:#ffffff; font-weight:bold; text-decoration:none; font-size:14px;">Confirmar mi cuenta</a>
             </td>
           </tr>
         </table>
         <p style="margin:20px 0 0; font-size:12px; color:#666;">Si no fuiste tu, ignora este correo: no se creara ninguna cuenta.</p>`
      );
    } catch (err) {
      console.error('Error enviando correo de verificacion de registro:', err);
      throw badRequest('No se pudo enviar el correo de verificacion. Intentalo de nuevo en unos minutos.');
    }

    res.json({ mensaje: MENSAJE_REGISTRO_OK });
  })
);

// POST /api/auth/registro/confirmar  { email, token, password }  -> crea la cuenta (rol solicitante) e inicia sesion
router.post(
  '/registro/confirmar',
  asyncHandler(async (req, res) => {
    limitarPorIp(req, 20);
    const { email, token, password } = req.body || {};
    const correo = String(email || '').trim().toLowerCase();
    if (!correo || !token || !password) throw badRequest('email, token y password son requeridos.');
    if (String(password).length < 8) throw badRequest('La contrasena debe tener al menos 8 caracteres.');

    await asegurarTablaRegistro();
    const { rows } = await query(
      'SELECT * FROM registro_pendientes WHERE email = $1 AND token_hash = $2 AND expira_at > now()',
      [correo, hashToken(token)]
    );
    const pendiente = rows[0];
    if (!pendiente) throw badRequest('El enlace no es valido o ya vencio. Solicita uno nuevo desde "Crear cuenta".');

    const passwordHash = await bcrypt.hash(String(password), 10);
    let usuario;
    try {
      const { rows: creado } = await query(
        `INSERT INTO usuarios (email, nombre, password_hash, rol, area, debe_cambiar_password)
         VALUES ($1, $2, $3, 'solicitante', $4, false)
         RETURNING *`,
        [correo, pendiente.nombre, passwordHash, pendiente.area]
      );
      usuario = creado[0];
    } catch (err) {
      const traducido = traducirErrorPostgres(err);
      if (traducido) throw traducido;
      throw err;
    }
    await query('DELETE FROM registro_pendientes WHERE email = $1', [correo]);

    res.status(201).json({ token: firmarToken(usuario), usuario: serializarUsuario(usuario) });
  })
);

// POST /api/auth/register - solo super_admin/admin puede crear usuarios
router.post(
  '/register',
  requireAuth,
  requireRole(...ROLES_NIVEL_ADMIN),
  asyncHandler(async (req, res) => {
    const { email, nombre, password, rol, area, jefeDirectoId } = req.body || {};
    if (!email || !nombre || !password) {
      throw badRequest('email, nombre y password son requeridos.');
    }
    const rolFinal = rol || 'solicitante';
    if (!ROLES_VALIDOS.includes(rolFinal)) {
      throw badRequest(`rol inválido. Valores permitidos: ${ROLES_VALIDOS.join(', ')}.`);
    }
    // Solo super_admin puede crear otro super_admin, o un CEO/CFO.
    if (ROLES_SOLO_SUPER_ADMIN.includes(rolFinal) && req.usuario.rol !== 'super_admin') {
      throw badRequest(`Solo un super_admin puede crear un usuario con rol ${rolFinal}.`);
    }
    // Requerido desde el alta (no solo para solicitantes: cualquier persona puede algún día pedir
    // un contrato, y así no queda en blanco por descuido). "null" explícito es una respuesta
    // válida — significa "no tiene jefe directo" (dirección general) — lo que no se acepta es que
    // el campo falte por completo; eso sí sería omitirlo sin querer. El flujo de autorización solo
    // lo necesita para quien de hecho levante un contrato (ver flujoEngine.resolverJefeDirecto),
    // pero pedirlo siempre evita tener que acordarse de completarlo después.
    if (jefeDirectoId === undefined) {
      throw badRequest('jefeDirectoId es requerido (usa null si esta persona no tiene jefe directo).');
    }
    if (jefeDirectoId !== null && typeof jefeDirectoId !== 'string') {
      throw badRequest('jefeDirectoId debe ser el id de un usuario, o null.');
    }
    // Por default se exige cambiar la contraseña en el primer login; el checkbox del alta
    // permite desmarcarlo (p.ej. para una cuenta de servicio).
    const debeCambiarPassword = req.body?.debeCambiarPassword !== false;

    const passwordHash = await bcrypt.hash(password, 10);

    let usuarioCreado;
    try {
      const { rows } = await query(
        `INSERT INTO usuarios (email, nombre, password_hash, rol, area, jefe_directo_id, debe_cambiar_password)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING *`,
        [String(email).toLowerCase(), nombre, passwordHash, rolFinal, area || null, jefeDirectoId || null, debeCambiarPassword]
      );
      usuarioCreado = rows[0];
    } catch (err) {
      const traducido = traducirErrorPostgres(err);
      if (traducido) throw traducido;
      throw err;
    }

    // Correo de bienvenida con el URL del sitio y las credenciales. Fuera del try/catch de
    // la inserción: un fallo de correo nunca debe impedir que el usuario quede creado.
    try {
      await enviarCorreo(
        usuarioCreado.email,
        'Acceso a FPT Contratos',
        `<p style="margin:0 0 16px;">Se creó una cuenta para ti en <b>FPT Contratos</b>, la plataforma de gestión de contratos de Fitness Para Todos.</p>
         <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background:#f6f2fa; border-radius:8px; margin:0 0 20px;">
           <tr>
             <td style="padding:16px 18px; font-size:14px; line-height:1.8;">
               <b>Usuario (correo):</b> ${usuarioCreado.email}<br/>
               <b>Contraseña temporal:</b> ${password}
             </td>
           </tr>
         </table>
         ${debeCambiarPassword ? '<p style="margin:0 0 20px;">Al iniciar sesión por primera vez se te pedirá cambiar esta contraseña.</p>' : ''}
         <table role="presentation" cellpadding="0" cellspacing="0" border="0">
           <tr>
             <td style="border-radius:6px; background:#592c82;">
               <a href="${FRONTEND_URL}" style="display:inline-block; padding:12px 24px; color:#ffffff; font-weight:bold; text-decoration:none; font-size:14px;">Ir a FPT Contratos</a>
             </td>
           </tr>
         </table>`
      );
    } catch (err) {
      console.error('Error enviando correo de bienvenida al usuario nuevo:', err);
    }

    res.status(201).json({ usuario: serializarUsuario(usuarioCreado) });
  })
);

// POST /api/auth/cambiar-password - el propio usuario cambia su contraseña
// (usado tanto para el cambio forzoso del primer login como para un cambio voluntario).
router.post(
  '/cambiar-password',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { passwordActual, passwordNueva } = req.body || {};
    if (!passwordActual || !passwordNueva) {
      throw badRequest('passwordActual y passwordNueva son requeridos.');
    }
    if (String(passwordNueva).length < 8) {
      throw badRequest('La nueva contraseña debe tener al menos 8 caracteres.');
    }

    const { rows } = await query('SELECT * FROM usuarios WHERE id = $1', [req.usuario.id]);
    const usuario = rows[0];
    if (!usuario) throw unauthorized('El usuario ya no existe.');

    const passwordOk = await bcrypt.compare(passwordActual, usuario.password_hash);
    if (!passwordOk) throw badRequest('La contraseña actual no es correcta.');

    const nuevoHash = await bcrypt.hash(passwordNueva, 10);
    const { rows: actualizado } = await query(
      `UPDATE usuarios SET password_hash = $1, debe_cambiar_password = false, updated_at = now()
       WHERE id = $2 RETURNING *`,
      [nuevoHash, usuario.id]
    );
    res.json({ usuario: serializarUsuario(actualizado[0]) });
  })
);

// GET /api/auth/me
router.get(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { rows } = await query('SELECT * FROM usuarios WHERE id = $1', [req.usuario.id]);
    if (!rows[0]) throw unauthorized('El usuario ya no existe.');
    res.json({ usuario: serializarUsuario(rows[0]) });
  })
);

module.exports = router;
