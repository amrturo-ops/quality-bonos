// Quality+ Training · Control de bonos · Paso 2: inicio de sesión
'use strict';

const { SUPABASE_URL, SUPABASE_KEY } = window.QUALITY_CONFIG;
const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

const $ = (id) => document.getElementById(id);
const pantallas = ['pantalla-carga', 'pantalla-login', 'pantalla-app'];

function mostrarPantalla(id) {
  pantallas.forEach((p) => { $(p).hidden = p !== id; });
}

function mostrarError(elemento, mensaje) {
  elemento.textContent = mensaje;
  elemento.hidden = !mensaje;
}

function avisar(mensaje) {
  const aviso = $('aviso');
  aviso.textContent = mensaje;
  aviso.hidden = false;
  clearTimeout(avisar.temporizador);
  avisar.temporizador = setTimeout(() => { aviso.hidden = true; }, 3000);
}

/** Traduce los errores técnicos a frases comprensibles. */
function mensajeDeError(error) {
  const texto = String(error?.message || error || '').toLowerCase();
  if (!navigator.onLine || texto.includes('failed to fetch') || texto.includes('network')) {
    return 'No hay conexión a internet. Compruébala e inténtalo de nuevo.';
  }
  if (texto.includes('invalid login credentials')) return 'Correo o contraseña incorrectos.';
  if (texto.includes('email not confirmed')) return 'Esta cuenta aún no está confirmada. Avisa a quien gestiona la app.';
  if (texto.includes('rate limit') || texto.includes('too many')) return 'Demasiados intentos. Espera unos minutos y vuelve a probar.';
  if (texto.includes('should be different')) return 'La nueva contraseña debe ser distinta de la actual.';
  if (texto.includes('password') && texto.includes('characters')) return 'La contraseña es demasiado corta.';
  if (texto.includes('weak')) return 'La contraseña es demasiado fácil. Usa una más larga o con números y símbolos.';
  console.error(error);
  return 'Ha ocurrido un problema. Inténtalo de nuevo y, si se repite, avisa a quien gestiona la app.';
}

/** Comprueba que la cuenta con sesión iniciada es un entrenador activo. Devuelve su nombre o null. */
async function obtenerEntrenador(usuario) {
  const { data, error } = await db.from('entrenadores')
    .select('nombre, activo').eq('id', usuario.id).maybeSingle();
  if (error) throw error;
  return data && data.activo ? data.nombre : null;
}

/** Decide qué pantalla mostrar según haya o no sesión válida. */
async function comprobarSesion() {
  const { data: { session } } = await db.auth.getSession();
  if (!session) return mostrarPantalla('pantalla-login');
  try {
    const nombre = await obtenerEntrenador(session.user);
    if (!nombre) {
      await db.auth.signOut();
      mostrarPantalla('pantalla-login');
      return mostrarError($('login-error'), 'Esta cuenta no tiene acceso a la app. Avisa a quien la gestiona.');
    }
    $('nombre-entrenador').textContent = nombre;
    $('saludo-nombre').textContent = nombre;
    mostrarPantalla('pantalla-app');
  } catch (error) {
    mostrarPantalla('pantalla-login');
    mostrarError($('login-error'), mensajeDeError(error));
  }
}

// ---------- Inicio de sesión ----------
$('form-login').addEventListener('submit', async (evento) => {
  evento.preventDefault();
  const email = $('login-email').value.trim();
  const password = $('login-pass').value;
  const error = $('login-error');
  if (!email || !password) return mostrarError(error, 'Escribe tu correo y tu contraseña.');

  const boton = $('login-boton');
  boton.disabled = true; boton.textContent = 'Entrando…';
  mostrarError(error, '');
  try {
    const { error: fallo } = await db.auth.signInWithPassword({ email, password });
    if (fallo) throw fallo;
    $('login-pass').value = '';
    await comprobarSesion();
  } catch (fallo) {
    mostrarError(error, mensajeDeError(fallo));
  } finally {
    boton.disabled = false; boton.textContent = 'Entrar';
  }
});

// ---------- Menú ----------
$('boton-menu').addEventListener('click', () => { $('menu').hidden = !$('menu').hidden; });

$('boton-salir').addEventListener('click', async () => {
  await db.auth.signOut();
  $('menu').hidden = true;
  mostrarError($('login-error'), '');
  mostrarPantalla('pantalla-login');
});

// ---------- Cambiar contraseña ----------
$('boton-cambiar-pass').addEventListener('click', () => {
  $('form-pass').reset();
  mostrarError($('pass-error'), '');
  $('menu').hidden = true;
  $('dialogo-pass').showModal();
});
$('pass-cancelar').addEventListener('click', () => $('dialogo-pass').close());

$('form-pass').addEventListener('submit', async (evento) => {
  evento.preventDefault();
  const nueva = $('pass-nueva').value;
  const error = $('pass-error');
  if (nueva.length < 8) return mostrarError(error, 'La contraseña debe tener al menos 8 caracteres.');
  if (nueva !== $('pass-repetida').value) return mostrarError(error, 'Las dos contraseñas no coinciden.');

  const boton = $('pass-guardar');
  boton.disabled = true;
  try {
    const { error: fallo } = await db.auth.updateUser({ password: nueva });
    if (fallo) throw fallo;
    $('dialogo-pass').close();
    avisar('Contraseña cambiada.');
  } catch (fallo) {
    mostrarError(error, mensajeDeError(fallo));
  } finally {
    boton.disabled = false;
  }
});

// Si la sesión caduca o se cierra en otra pestaña, volver al inicio de sesión.
db.auth.onAuthStateChange((evento) => {
  if (evento === 'SIGNED_OUT') mostrarPantalla('pantalla-login');
});

comprobarSesion();
