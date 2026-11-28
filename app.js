// Quality+ Training · Control de bonos
// Paso 2: inicio de sesión · Paso 3: clientes y bonos · Paso 4: registrar y anular sesiones · Paso 5: Google Calendar · Paso 6: reservas · Paso 7: copia en Excel
'use strict';

// ---------- Ajustes del gimnasio ----------
const BONOS_RAPIDOS = [4, 8, 12];   // botones rápidos al crear un bono
const DIAS_CADUCIDAD = 45;          // los bonos caducan 45 días después de la compra
const ZONA = 'Europe/Madrid';

const { SUPABASE_URL, SUPABASE_KEY, SCRIPT_URL } = window.QUALITY_CONFIG;
const DURACIONES = [30, 45, 60, 90];      // minutos; 60 por defecto
const HORAS_CANCELACION_TARDIA = 24;
const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

const $ = (id) => document.getElementById(id);
const estado = { clientes: [], clienteActual: null, entrenadores: new Map() };

// =====================================================================
// Utilidades
// =====================================================================

/** Crea elementos de forma segura: el texto nunca se interpreta como HTML. */
function h(etiqueta, props, ...hijos) {
  const el = document.createElement(etiqueta);
  for (const [clave, valor] of Object.entries(props || {})) {
    if (valor === false || valor == null) continue;
    if (clave === 'class') el.className = valor;
    else if (clave.startsWith('on')) el.addEventListener(clave.slice(2), valor);
    else el.setAttribute(clave, valor === true ? '' : valor);
  }
  hijos.flat().forEach((hijo) => {
    if (hijo == null || hijo === false) return;
    el.append(hijo instanceof Node ? hijo : String(hijo));
  });
  return el;
}

function hoy() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: ZONA }).format(new Date()); // AAAA-MM-DD
}
function sumarDias(fechaIso, dias) {
  const d = new Date(fechaIso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}
function diasHasta(fechaIso) {
  return Math.round((new Date(fechaIso + 'T00:00:00Z') - new Date(hoy() + 'T00:00:00Z')) / 86400000);
}
function fechaCorta(fechaIso) {
  if (!fechaIso) return '—';
  const [a, m, d] = fechaIso.split('-');
  return `${d}/${m}/${a}`;
}
function nombreCompleto(c) { return `${c.nombre} ${c.apellidos}`; }
function iniciales(c) { return (c.nombre[0] + (c.apellidos[0] || '')).toUpperCase(); }
function sinAcentos(texto) {
  return texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}
/** "maría  josé" → "María José" */
function capitalizar(texto) {
  return texto.trim().replace(/\s+/g, ' ').toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_, sep, letra) => sep + letra.toUpperCase());
}

/** Sustituye el contenido principal, ignorando los elementos vacíos (null). */
function pintarContenido(...hijos) {
  $('contenido').replaceChildren(...hijos.filter((x) => x != null && x !== false));
}

function mostrarError(elemento, mensaje) {
  elemento.textContent = mensaje || '';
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
  if (error?.code === 'P0001' && error.message) return error.message; // mensajes propios de la base de datos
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
  if (texto.includes('jwt') || error?.code === 'PGRST301') return 'Tu sesión ha caducado. Vuelve a entrar.';
  if (error?.code === '23514') return 'Algún dato no es válido. Revisa los campos.';
  if (error?.code === '42501' || texto.includes('row-level security') || texto.includes('permission denied')) {
    return 'No tienes permiso para hacer esto.';
  }
  console.error(error);
  return 'Ha ocurrido un problema. Inténtalo de nuevo y, si se repite, avisa a quien gestiona la app.';
}

// =====================================================================
// Sesión
// =====================================================================

function mostrarPantalla(id) {
  ['pantalla-carga', 'pantalla-login', 'pantalla-app'].forEach((p) => { $(p).hidden = p !== id; });
}

/** Comprueba que la cuenta con sesión iniciada es un entrenador activo. Devuelve su nombre o null. */
async function obtenerEntrenador(usuario) {
  const { data, error } = await db.from('entrenadores')
    .select('nombre, activo').eq('id', usuario.id).maybeSingle();
  if (error) throw error;
  return data && data.activo ? data.nombre : null;
}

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
    const equipo = await db.from('entrenadores').select('id, nombre');
    if (!equipo.error) estado.entrenadores = new Map(equipo.data.map((e) => [e.id, e.nombre]));
    mostrarPantalla('pantalla-app');
    pintar();
  } catch (error) {
    mostrarPantalla('pantalla-login');
    mostrarError($('login-error'), mensajeDeError(error));
  }
}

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

$('boton-menu').addEventListener('click', () => { $('menu').hidden = !$('menu').hidden; });

$('boton-salir').addEventListener('click', async () => {
  await db.auth.signOut();
  $('menu').hidden = true;
  mostrarError($('login-error'), '');
  history.replaceState(null, '', location.pathname);
  mostrarPantalla('pantalla-login');
});

$('boton-cambiar-pass').addEventListener('click', () => {
  $('form-pass').reset();
  mostrarError($('pass-error'), '');
  $('menu').hidden = true;
  $('dialogo-pass').showModal();
});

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

// Los botones "Cancelar" cierran su diálogo.
document.querySelectorAll('[data-cerrar]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));

db.auth.onAuthStateChange((evento) => {
  if (evento === 'SIGNED_OUT') mostrarPantalla('pantalla-login');
});

// =====================================================================
// Navegación: #/ = lista de clientes · #/cliente/12 = ficha del cliente
// =====================================================================

function rutaActual() {
  if (location.hash === '#/incidencias') return { vista: 'incidencias' };
  const m = location.hash.match(/^#\/cliente\/(\d+)$/);
  return m ? { vista: 'cliente', id: Number(m[1]) } : { vista: 'clientes' };
}
const TITULOS = { clientes: 'Clientes', cliente: 'Ficha del cliente', incidencias: 'Incidencias de Calendar' };

async function pintar() {
  if ($('pantalla-app').hidden) return;
  const ruta = rutaActual();
  $('menu').hidden = true;
  $('boton-atras').hidden = ruta.vista === 'clientes';
  $('titulo-barra').textContent = TITULOS[ruta.vista];
  const contenido = $('contenido');
  contenido.replaceChildren(h('p', { class: 'suave cargando' }, 'Cargando…'));
  try {
    if (ruta.vista === 'cliente') await pintarFichaCliente(ruta.id);
    else if (ruta.vista === 'incidencias') await pintarIncidencias();
    else await pintarListaClientes();
  } catch (error) {
    contenido.replaceChildren(h('div', { class: 'tarjeta' },
      h('p', { class: 'error' }, mensajeDeError(error)),
      h('button', { class: 'boton secundario', onclick: pintar }, 'Reintentar')));
  }
}

window.addEventListener('hashchange', pintar);
$('boton-atras').addEventListener('click', () => { location.hash = '#/'; });

// =====================================================================
// Lista de clientes
// =====================================================================

async function pintarListaClientes() {
  const [clientes, bonos, pendientes] = await Promise.all([
    db.from('clientes').select('id, nombre, apellidos, activo').order('apellidos').order('nombre'),
    db.from('resumen_bonos').select('cliente_id, sesiones_restantes').eq('estado', 'Activo'),
    db.from('incidencias').select('id', { count: 'exact', head: true }).eq('resuelta', false),
  ]);
  if (clientes.error) throw clientes.error;
  if (bonos.error) throw bonos.error;
  const numIncidencias = pendientes.error ? 0 : (pendientes.count || 0); // si falla, no bloquea la lista

  const restantes = new Map();
  bonos.data.forEach((b) => restantes.set(b.cliente_id, (restantes.get(b.cliente_id) || 0) + b.sesiones_restantes));
  estado.clientes = clientes.data.map((c) => ({ ...c, restantes: restantes.get(c.id) || 0 }));

  const lista = h('div', { class: 'lista', id: 'lista-clientes' });
  const buscador = h('input', {
    type: 'search', class: 'buscador', placeholder: 'Buscar cliente…', 'aria-label': 'Buscar cliente',
    oninput: () => rellenarLista(lista, buscador.value),
  });

  pintarContenido(
    numIncidencias ? h('button', { class: 'banda-incidencias', id: 'aviso-incidencias', onclick: () => { location.hash = '#/incidencias'; } },
      `⚠ ${numIncidencias} ${numIncidencias === 1 ? 'cita de Calendar no se ha podido descontar' : 'citas de Calendar no se han podido descontar'}. Revisar →`) : null,
    h('div', { class: 'cabecera-lista' }, buscador,
      h('button', { class: 'boton', id: 'boton-nuevo-cliente', onclick: () => abrirDialogoCliente(null) }, '+ Nuevo cliente')),
    lista,
  );
  rellenarLista(lista, '');
}

function rellenarLista(lista, filtro) {
  // Cada palabra buscada tiene que aparecer en el nombre o apellidos, en cualquier orden y sin importar tildes.
  const palabras = sinAcentos(filtro).split(' ').filter(Boolean);
  const visibles = estado.clientes.filter((c) => {
    const nombre = sinAcentos(nombreCompleto(c));
    return palabras.every((p) => nombre.includes(p));
  });

  if (!estado.clientes.length) {
    return lista.replaceChildren(h('div', { class: 'vacio' }, 'Todavía no hay clientes. Pulsa «+ Nuevo cliente» para dar de alta el primero.'));
  }
  if (!visibles.length) return lista.replaceChildren(h('div', { class: 'vacio' }, 'Ningún cliente coincide con la búsqueda.'));

  const activos = visibles.filter((c) => c.activo);
  const bajas = visibles.filter((c) => !c.activo);
  const filas = activos.map(filaCliente);
  if (bajas.length) filas.push(h('p', { class: 'grupo' }, 'DADOS DE BAJA'), ...bajas.map(filaCliente));
  lista.replaceChildren(...filas);
}

function filaCliente(c) {
  const n = c.restantes;
  const tono = !c.activo || n === 0 ? 'gris' : n <= 1 ? 'rojo' : n <= 2 ? 'naranja' : '';
  return h('button', { class: 'fila-cliente', onclick: () => { location.hash = `#/cliente/${c.id}`; } },
    h('span', { class: `avatar ${tono}` }, iniciales(c)),
    h('span', { class: 'fila-texto' },
      h('b', null, nombreCompleto(c)),
      h('small', null, !c.activo ? 'Dado de baja' : n === 0 ? 'Sin bono activo' : 'Bono activo')),
    h('span', { class: `numero ${tono}` }, String(n), h('small', null, n === 1 ? 'restante' : 'restantes')));
}

// =====================================================================
// Ficha del cliente
// =====================================================================

async function pintarFichaCliente(id) {
  const [cliente, bonos] = await Promise.all([
    db.from('clientes').select('id, nombre, apellidos, activo').eq('id', id).maybeSingle(),
    db.from('resumen_bonos').select('*').eq('cliente_id', id).order('fecha_compra', { ascending: false }).order('bono_id', { ascending: false }),
  ]);
  if (cliente.error) throw cliente.error;
  if (bonos.error) throw bonos.error;
  const c = cliente.data;
  if (!c) {
    return pintarContenido(h('div', { class: 'tarjeta' },
      h('p', null, 'Este cliente no existe.'),
      h('button', { class: 'boton secundario', onclick: () => { location.hash = '#/'; } }, 'Volver a la lista')));
  }

  // Historial de sesiones de todos sus bonos (las 100 más recientes).
  const idsBonos = bonos.data.map((b) => b.bono_id);
  let usos = [];
  if (idsBonos.length) {
    const r = await db.from('usos')
      .select('id, bono_id, usado_en, registrado_por, anulado, anulado_en, anulado_por, motivo_anulacion, origen, cita_clave')
      .in('bono_id', idsBonos).order('usado_en', { ascending: false }).limit(100);
    if (r.error) throw r.error;
    usos = r.data;
  }

  const activos = bonos.data.filter((b) => b.estado === 'Activo');
  const restantes = activos.reduce((s, b) => s + b.sesiones_restantes, 0);
  estado.clienteActual = { ...c, restantes, bonos: bonos.data, usos };

  pintarContenido(
    h('div', { class: 'tarjeta ficha' },
      h('div', { class: 'ficha-cabecera' },
        h('div', null,
          h('h2', { id: 'ficha-nombre' }, nombreCompleto(c)),
          h('p', { class: 'suave' }, c.activo ? 'Cliente activo' : 'Dado de baja'),
          h('p', { class: 'codigo-cliente' }, 'Código para Calendar: ', h('b', { id: 'ficha-codigo' }, `C${c.id}`),
            h('button', { class: 'boton-copiar', 'aria-label': 'Copiar título de cita', onclick: () => copiarTitulo(c) }, 'Copiar título'))),
        h('button', { class: 'boton secundario pequeño', onclick: () => abrirDialogoCliente(c) }, 'Editar')),
      h('div', { class: 'kpis' },
        h('div', { class: `kpi${restantes === 1 ? ' kpi-rojo' : ''}` }, h('b', { id: 'ficha-restantes' }, String(restantes)), h('span', null, restantes === 1 ? 'sesión restante' : 'sesiones restantes')),
        h('div', { class: 'kpi' }, h('b', null, String(activos.length)), h('span', null, activos.length === 1 ? 'bono activo' : 'bonos activos'))),
      avisoFicha(c, restantes),
      c.activo && SCRIPT_URL
        ? h('button', { class: 'boton grande', id: 'boton-reservar', onclick: abrirDialogoReservar }, '📅 Reservar cita')
        : null,
      c.activo && restantes > 0
        ? h('button', { class: `boton${SCRIPT_URL ? ' secundario' : ' grande'}`, id: 'boton-registrar', onclick: abrirDialogoRegistrar }, '✓ Registrar sesión')
        : null,
      c.activo
        ? h('button', { class: `boton${restantes > 0 ? ' secundario' : ''}`, id: 'boton-nuevo-bono', onclick: () => abrirDialogoBono(c) }, '+ Nuevo bono')
        : null),
    SCRIPT_URL ? h('p', { class: 'grupo' }, 'PRÓXIMAS CITAS') : null,
    SCRIPT_URL ? h('div', { id: 'proximas-citas' }, h('p', { class: 'suave cargando' }, 'Cargando citas…')) : null,
    h('p', { class: 'grupo' }, 'BONOS'),
    bonos.data.length
      ? h('div', { class: 'lista-bonos' }, bonos.data.map(tarjetaBono))
      : h('div', { class: 'vacio' }, 'Este cliente todavía no tiene bonos.'),
    h('p', { class: 'grupo' }, 'HISTORIAL DE SESIONES'),
    usos.length
      ? h('div', { class: 'lista', id: 'historial' }, usos.map((u) => filaUso(u, bonos.data)))
      : h('div', { class: 'vacio' }, 'Todavía no hay sesiones registradas.'),
  );
  if (SCRIPT_URL) cargarProximasCitas(c.id);
}

function avisoFicha(c, restantes) {
  if (!c.activo) return h('p', { class: 'advertencia' }, 'Cliente dado de baja. Para registrar sesiones o añadir bonos, vuelve a marcarlo como activo en «Editar».');
  if (restantes === 0) return h('p', { class: 'advertencia', id: 'aviso-sin-sesiones' }, 'No tiene sesiones disponibles. Añade un bono nuevo para poder registrar sesiones.');
  if (restantes === 1) return h('p', { class: 'advertencia', id: 'aviso-ultima' }, '⚠ Le queda 1 sesión. Buen momento para ofrecerle la renovación.');
  return null;
}

function nombreEntrenador(id) { return estado.entrenadores.get(id) || 'otro entrenador'; }

function fechaHora(iso) {
  return new Intl.DateTimeFormat('es-ES', { timeZone: ZONA, weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    .format(new Date(iso));
}
function diaDe(iso) { return new Intl.DateTimeFormat('en-CA', { timeZone: ZONA }).format(new Date(iso)); }
function horaDe(iso) { return new Intl.DateTimeFormat('es-ES', { timeZone: ZONA, hour: '2-digit', minute: '2-digit' }).format(new Date(iso)); }

function filaUso(u, bonos) {
  const bono = bonos.find((b) => b.bono_id === u.bono_id);
  const origen = u.origen === 'cita' ? 'Cita de Calendar'
    : u.origen === 'cancelacion_tardia' ? 'Cancelación tardía (Calendar)'
    : `${nombreEntrenador(u.registrado_por)}${u.cita_clave ? ' · enlazada a su cita' : ''}`;
  const detalle = `${bono ? bono.tipo : 'Bono'} · ${origen}`;
  if (u.anulado) {
    return h('div', { class: 'fila-uso anulada', 'data-uso': u.id },
      h('div', { class: 'fila-texto' },
        h('s', null, fechaHora(u.usado_en)),
        h('small', null, detalle),
        h('small', { class: 'motivo' }, `Anulada por ${nombreEntrenador(u.anulado_por)} el ${fechaHora(u.anulado_en)}: «${u.motivo_anulacion}»`)),
      h('span', { class: 'pastilla' }, 'Anulada'));
  }
  return h('div', { class: 'fila-uso', 'data-uso': u.id },
    h('div', { class: 'fila-texto' }, h('b', null, fechaHora(u.usado_en)), h('small', null, detalle)),
    h('button', { class: 'boton secundario pequeño', onclick: () => abrirDialogoAnular(u) }, 'Anular'));
}

/** Copia el título que hay que poner a la cita en Google Calendar. */
async function copiarTitulo(c) {
  const titulo = `IND - C${c.id} ${nombreCompleto(c)}`;
  try {
    await navigator.clipboard.writeText(titulo);
    avisar(`Copiado: ${titulo}`);
  } catch {
    avisar(`Título para la cita: ${titulo}`);
  }
}

// =====================================================================
// Citas en Google Calendar (a través del script de Google)
// =====================================================================

/** Llama al script de Google con el token de la sesión; el script comprueba que es un entrenador activo. */
async function llamarScript(accion, datos) {
  const { data: { session } } = await db.auth.getSession();
  if (!session) throw new Error('jwt expired');
  let respuesta;
  try {
    const r = await fetch(SCRIPT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // evita la comprobación previa que Google no admite
      body: JSON.stringify({ accion, token: session.access_token, ...datos }),
    });
    respuesta = await r.json();
  } catch (error) {
    if (!navigator.onLine) throw new Error('failed to fetch');
    throw { code: 'P0001', message: 'No se ha podido contactar con Google Calendar. Inténtalo de nuevo en un momento.' };
  }
  if (!respuesta.ok) throw { code: 'P0001', message: respuesta.error };
  return respuesta;
}

async function cargarProximasCitas(clienteId) {
  const caja = $('proximas-citas');
  try {
    const { citas } = await llamarScript('listar', { cliente_id: clienteId });
    if (estado.clienteActual?.id !== clienteId || !caja.isConnected) return; // se cambió de pantalla
    estado.clienteActual.citas = citas;
    caja.replaceChildren(citas.length
      ? h('div', { class: 'lista', id: 'lista-citas' }, citas.map(filaCita))
      : h('div', { class: 'vacio' }, 'No tiene citas reservadas.'));
    actualizarAvisoReservas();
  } catch (error) {
    if (caja.isConnected) {
      caja.replaceChildren(h('div', { class: 'vacio' }, h('p', { class: 'error' }, mensajeDeError(error)),
        h('button', { class: 'boton secundario pequeño', onclick: () => cargarProximasCitas(clienteId) }, 'Reintentar')));
    }
  }
}

function horasHasta(iso) { return (new Date(iso) - Date.now()) / 3600000; }

function filaCita(cita) {
  const enCurso = new Date(cita.inicio) <= new Date();
  return h('div', { class: 'fila-uso', 'data-cita': cita.id },
    h('div', { class: 'fila-texto' },
      h('b', null, fechaHora(cita.inicio)),
      h('small', null, enCurso ? 'En curso' : `Hasta las ${horaDe(cita.fin)}`)),
    enCurso ? null : h('button', { class: 'boton secundario pequeño', onclick: () => abrirDialogoCancelarCita(cita) }, 'Cancelar'));
}

// ---- Reservar ----
let duracionElegida = 60;

function abrirDialogoReservar() {
  const c = estado.clienteActual;
  $('form-reservar').reset();
  $('reservar-cliente').textContent = `Para ${nombreCompleto(c)} · en el calendario compartido`;
  $('reservar-fecha').min = hoy();
  $('reservar-fecha').value = hoy();
  const ahora = new Date(new Date().toLocaleString('en-US', { timeZone: ZONA }));
  const siguiente = Math.min(ahora.getHours() + 1, 23);
  $('reservar-hora').value = `${String(siguiente).padStart(2, '0')}:00`;
  duracionElegida = 60;
  $('reservar-duraciones').replaceChildren(...DURACIONES.map((m) =>
    h('button', { type: 'button', class: `chip${m === duracionElegida ? ' elegido' : ''}`, 'data-min': m, onclick: () => elegirDuracion(m) }, `${m} min`)));
  $('reservar-semanas').replaceChildren(...Array.from({ length: 11 }, (_, i) => h('option', { value: i + 2 }, `${i + 2} semanas`)));
  $('reservar-semanas').value = '4';
  $('reservar-semanas-fila').hidden = true;
  mostrarError($('reservar-error'), '');
  actualizarResumenReserva();
  $('dialogo-reservar').showModal();
}

function elegirDuracion(m) {
  duracionElegida = m;
  document.querySelectorAll('#reservar-duraciones .chip').forEach((ch) => ch.classList.toggle('elegido', Number(ch.dataset.min) === m));
  actualizarResumenReserva();
}

function repeticionesElegidas() { return $('reservar-repetir').checked ? Number($('reservar-semanas').value) : 1; }

function actualizarResumenReserva() {
  const fecha = $('reservar-fecha').value, hora = $('reservar-hora').value, n = repeticionesElegidas();
  $('reservar-semanas-fila').hidden = !$('reservar-repetir').checked;
  if (!fecha || !hora) { $('reservar-resumen').textContent = ''; return; }
  const dia = new Intl.DateTimeFormat('es-ES', { weekday: 'long', timeZone: 'UTC' }).format(new Date(fecha + 'T12:00:00Z'));
  $('reservar-resumen').textContent = n === 1
    ? `${dia[0].toUpperCase() + dia.slice(1)} ${fechaCorta(fecha)} a las ${hora}, ${duracionElegida} min.`
    : `Cada ${dia} a las ${hora}, ${duracionElegida} min, durante ${n} semanas (del ${fechaCorta(fecha)} al ${fechaCorta(sumarDias(fecha, 7 * (n - 1)))}).`;
  actualizarAvisoReservas();
}

/** Avisa si el cliente reserva más citas de las sesiones que le quedan. */
function actualizarAvisoReservas() {
  const c = estado.clienteActual;
  if (!c || !$('dialogo-reservar').open) return;
  const reservadas = (c.citas || []).length;
  const libres = c.restantes - reservadas;
  const n = repeticionesElegidas();
  const sinSesion = n - Math.max(libres, 0);
  const cuales = sinSesion === n
    ? (n === 1 ? 'Esta cita no tendrá' : `Estas ${n} citas no tendrán`)
    : (sinSesion === 1 ? '1 de estas citas no tendrá' : `${sinSesion} de estas citas no tendrán`);
  mostrarError($('reservar-aviso'), sinSesion > 0
    ? `Le quedan ${c.restantes} ${c.restantes === 1 ? 'sesión' : 'sesiones'} y ya tiene ${reservadas} ${reservadas === 1 ? 'cita reservada' : 'citas reservadas'}. `
      + `${cuales} sesión salvo que compre otro bono.`
    : '');
}

['reservar-fecha', 'reservar-hora', 'reservar-repetir', 'reservar-semanas'].forEach((id) =>
  $(id).addEventListener('input', actualizarResumenReserva));
$('reservar-repetir').addEventListener('change', actualizarResumenReserva);

$('form-reservar').addEventListener('submit', async (evento) => {
  evento.preventDefault();
  const fecha = $('reservar-fecha').value, hora = $('reservar-hora').value;
  const error = $('reservar-error');
  if (!fecha || !hora) return mostrarError(error, 'Elige el día y la hora.');
  if (fecha < hoy() || (fecha === hoy() && hora < horaDe(new Date().toISOString()))) {
    return mostrarError(error, 'No se pueden reservar citas en el pasado.');
  }
  const boton = $('reservar-confirmar');
  if (boton.disabled) return;
  boton.disabled = true; boton.textContent = 'Reservando…';
  mostrarError(error, '');
  try {
    const { creadas } = await llamarScript('reservar', {
      cliente_id: estado.clienteActual.id, fecha, hora, duracion: duracionElegida, repeticiones: repeticionesElegidas(),
    });
    $('dialogo-reservar').close();
    avisar(creadas.length === 1 ? `Cita reservada: ${fechaHora(creadas[0].inicio)}.` : `${creadas.length} citas reservadas.`);
    cargarProximasCitas(estado.clienteActual.id);
  } catch (fallo) {
    mostrarError(error, mensajeDeError(fallo));
  } finally {
    boton.disabled = false; boton.textContent = 'Reservar';
  }
});

// ---- Cancelar ----
let citaCancelando = null;

function abrirDialogoCancelarCita(cita) {
  citaCancelando = cita;
  $('cancelar-cita-texto').replaceChildren('Se borrará del calendario la cita del ', h('b', null, fechaHora(cita.inicio)), '.');
  const tarde = horasHasta(cita.inicio) < HORAS_CANCELACION_TARDIA;
  mostrarError($('cancelar-cita-aviso'), tarde
    ? `Faltan menos de ${HORAS_CANCELACION_TARDIA} horas: se descontará 1 sesión como cancelación tardía.`
    : '');
  $('cancelar-cita-aviso').classList.toggle('aviso-fuerte', tarde);
  mostrarError($('cancelar-cita-error'), '');
  $('dialogo-cancelar-cita').showModal();
}

$('form-cancelar-cita').addEventListener('submit', async (evento) => {
  evento.preventDefault();
  const boton = $('cancelar-cita-confirmar');
  if (boton.disabled) return;
  boton.disabled = true;
  try {
    await llamarScript('cancelar', { cita_id: citaCancelando.id });
    $('dialogo-cancelar-cita').close();
    avisar('Cita cancelada.');
    cargarProximasCitas(estado.clienteActual.id);
  } catch (fallo) {
    mostrarError($('cancelar-cita-error'), mensajeDeError(fallo));
  } finally {
    boton.disabled = false;
  }
});

// =====================================================================
// Copia de seguridad: exportar todo a Excel
// =====================================================================

/** Lee todas las filas de una tabla, de 1000 en 1000 (límite de Supabase por petición). */
async function leerTodo(tabla, columnas, orden) {
  const filas = [];
  for (let desde = 0; ; desde += 1000) {
    const { data, error } = await db.from(tabla).select(columnas).order(orden).range(desde, desde + 999);
    if (error) throw error;
    filas.push(...data);
    if (data.length < 1000) return filas;
  }
}

/** Carga la librería de Excel solo cuando hace falta (es grande). */
function cargarLibreriaExcel() {
  if (window.XLSX) return Promise.resolve();
  return new Promise((resolver, rechazar) => {
    const script = document.createElement('script');
    script.src = 'vendor/xlsx-0.18.5.min.js';
    script.onload = resolver;
    script.onerror = () => rechazar(new Error('failed to fetch'));
    document.head.append(script);
  });
}

const fechaLocal = (iso) => (iso ? new Date(iso) : null);                  // fecha y hora (se ve en hora de España)
const soloFecha = (f) => (f ? new Date(`${f}T00:00:00`) : null);          // AAAA-MM-DD → fecha de Excel
const siNo = (v) => (v ? 'Sí' : 'No');
const ORIGENES = { manual: 'Manual (app)', cita: 'Cita de Calendar', cancelacion_tardia: 'Cancelación tardía (Calendar)' };

async function exportarCopia() {
  const boton = $('boton-exportar');
  if (boton.disabled) return;
  boton.disabled = true; boton.textContent = 'Preparando copia…';
  try {
    const [, clientes, bonos, usos, incidencias] = await Promise.all([
      cargarLibreriaExcel(),
      leerTodo('clientes', 'id, nombre, apellidos, activo, creado_en', 'id'),
      leerTodo('resumen_bonos', '*', 'bono_id'),
      leerTodo('usos', 'id, bono_id, usado_en, registrado_por, origen, anulado, anulado_en, anulado_por, motivo_anulacion', 'id'),
      leerTodo('incidencias', '*', 'id').catch(() => []),
    ]);
    const bonoPorId = new Map(bonos.map((b) => [b.bono_id, b]));
    const XLSX = window.XLSX;
    const libro = XLSX.utils.book_new();
    const hoja = (nombre, filas, anchos, formatoFecha = 'dd/mm/yyyy hh:mm') => {
      const h = XLSX.utils.json_to_sheet(filas, { cellDates: true, dateNF: formatoFecha });
      h['!cols'] = anchos.map((w) => ({ wch: w }));
      XLSX.utils.book_append_sheet(libro, h, nombre);
    };

    hoja('Clientes', clientes.map((c) => ({
      'Código': `C${c.id}`, 'Nombre': c.nombre, 'Apellidos': c.apellidos, 'Activo': siNo(c.activo), 'Alta': fechaLocal(c.creado_en),
    })), [8, 18, 26, 8, 18]);

    hoja('Bonos', bonos.map((b) => ({
      'Bono': b.bono_id, 'Código cliente': `C${b.cliente_id}`, 'Cliente': `${b.nombre} ${b.apellidos}`, 'Tipo': b.tipo,
      'Sesiones': b.sesiones_totales, 'Usadas': b.sesiones_usadas, 'Restantes': b.sesiones_restantes,
      'Compra': soloFecha(b.fecha_compra), 'Caducidad': soloFecha(b.fecha_caducidad), 'Estado': b.estado,
    })), [7, 14, 28, 14, 9, 8, 10, 12, 12, 10], 'dd/mm/yyyy');

    hoja('Sesiones', usos.map((u) => {
      const b = bonoPorId.get(u.bono_id);
      return {
        'Sesión': u.id, 'Fecha y hora': fechaLocal(u.usado_en), 'Código cliente': b ? `C${b.cliente_id}` : '',
        'Cliente': b ? `${b.nombre} ${b.apellidos}` : '', 'Bono': u.bono_id, 'Origen': ORIGENES[u.origen] || u.origen,
        'Registrada por': nombreEntrenador(u.registrado_por), 'Anulada': siNo(u.anulado),
        'Anulada por': u.anulado ? nombreEntrenador(u.anulado_por) : '', 'Fecha anulación': fechaLocal(u.anulado_en),
        'Motivo anulación': u.motivo_anulacion || '',
      };
    }), [8, 18, 14, 28, 7, 26, 16, 9, 16, 18, 30]);

    hoja('Incidencias', incidencias.map((i) => ({
      'Detectada': fechaLocal(i.detectada_en), 'Cita': fechaLocal(i.cita_inicio), 'Título': i.titulo, 'Motivo': i.motivo,
      'Resuelta': siNo(i.resuelta), 'Resuelta por': i.resuelta ? nombreEntrenador(i.resuelta_por) : '', 'Nota': i.nota || '',
    })), [18, 18, 30, 50, 9, 16, 30]);

    hoja('Info', [
      { 'Dato': 'Copia de', 'Valor': 'Quality+ Training · Control de bonos' },
      { 'Dato': 'Fecha de la copia', 'Valor': new Date() },
      { 'Dato': 'Hecha por', 'Valor': $('nombre-entrenador').textContent },
      { 'Dato': 'Clientes / bonos / sesiones', 'Valor': `${clientes.length} / ${bonos.length} / ${usos.length}` },
      { 'Dato': 'Aviso', 'Valor': 'Contiene datos personales de clientes. Guárdala en un sitio privado (no la envíes por WhatsApp ni la dejes en un ordenador compartido).' },
    ], [28, 90]);

    XLSX.writeFile(libro, `quality-bonos-copia-${hoy()}.xlsx`, { cellDates: true });
    try { localStorage.setItem('ultimaCopia', new Date().toISOString()); } catch { /* sin almacenamiento: no pasa nada */ }
    mostrarUltimaCopia();
    avisar('Copia descargada.');
  } catch (error) {
    avisar(mensajeDeError(error));
  } finally {
    boton.disabled = false; boton.textContent = 'Exportar copia (Excel)';
  }
}

function mostrarUltimaCopia() {
  let ultima = null;
  try { ultima = localStorage.getItem('ultimaCopia'); } catch { /* sin almacenamiento */ }
  if (!ultima) { $('ultima-copia').textContent = 'Aún no se ha hecho ninguna copia desde este dispositivo.'; return; }
  const dias = Math.floor((Date.now() - new Date(ultima)) / 86400000);
  $('ultima-copia').textContent = `Última copia desde este dispositivo: ${fechaHora(ultima)}${dias >= 7 ? ` (hace ${dias} días: conviene hacer otra)` : ''}.`;
}

$('boton-exportar').addEventListener('click', exportarCopia);
$('boton-menu').addEventListener('click', mostrarUltimaCopia);

// =====================================================================
// Incidencias de Calendar
// =====================================================================

async function pintarIncidencias() {
  const [pendientes, resueltas] = await Promise.all([
    db.from('incidencias').select('*').eq('resuelta', false).order('cita_inicio', { ascending: false }),
    db.from('incidencias').select('*').eq('resuelta', true).order('resuelta_en', { ascending: false }).limit(20),
  ]);
  if (pendientes.error) throw pendientes.error;
  if (resueltas.error) throw resueltas.error;

  pintarContenido(
    h('div', { class: 'tarjeta' },
      h('p', { class: 'pequeño' }, 'Citas de Google Calendar que el sistema no ha podido descontar. Para resolverlas: abre la ficha del cliente, registra la sesión a mano si corresponde y después marca la incidencia como resuelta.'),
      h('p', { class: 'suave pequeño' }, 'Corregir el título de una cita que ya está aquí no hace que se descuente: hay que registrarla a mano.')),
    h('p', { class: 'grupo' }, `PENDIENTES (${pendientes.data.length})`),
    pendientes.data.length
      ? h('div', { class: 'lista', id: 'lista-incidencias' }, pendientes.data.map(filaIncidencia))
      : h('div', { class: 'vacio' }, '✓ No hay incidencias pendientes.'),
    resueltas.data.length ? h('p', { class: 'grupo' }, 'RESUELTAS RECIENTEMENTE') : null,
    resueltas.data.length ? h('div', { class: 'lista' }, resueltas.data.map(filaIncidencia)) : null,
  );
}

function filaIncidencia(i) {
  return h('div', { class: `fila-uso${i.resuelta ? ' anulada' : ''}`, 'data-incidencia': i.id },
    h('div', { class: 'fila-texto' },
      h('b', null, i.titulo || '(sin título)'),
      h('small', null, `Cita del ${fechaHora(i.cita_inicio)}`),
      h('small', { class: i.resuelta ? '' : 'texto-naranja' }, i.motivo),
      i.resuelta ? h('small', { class: 'motivo' }, `Resuelta por ${nombreEntrenador(i.resuelta_por)} el ${fechaHora(i.resuelta_en)}${i.nota ? `: «${i.nota}»` : ''}`) : null),
    i.resuelta ? null : h('button', { class: 'boton secundario pequeño', onclick: () => abrirDialogoResolver(i) }, 'Resuelta'));
}

let incidenciaResolviendo = null;
function abrirDialogoResolver(i) {
  incidenciaResolviendo = i;
  $('form-resolver').reset();
  $('resolver-texto').textContent = `${i.titulo} · ${fechaHora(i.cita_inicio)}`;
  mostrarError($('resolver-error'), '');
  $('dialogo-resolver').showModal();
}

$('form-resolver').addEventListener('submit', async (evento) => {
  evento.preventDefault();
  const boton = $('resolver-confirmar');
  if (boton.disabled) return;
  boton.disabled = true;
  try {
    const { error } = await db.rpc('resolver_incidencia', { p_id: incidenciaResolviendo.id, p_nota: $('resolver-nota').value });
    if (error) throw error;
    $('dialogo-resolver').close();
    avisar('Incidencia resuelta.');
    await pintar();
  } catch (error) {
    mostrarError($('resolver-error'), mensajeDeError(error));
  } finally {
    boton.disabled = false;
  }
});

$('boton-incidencias').addEventListener('click', () => { $('menu').hidden = true; location.hash = '#/incidencias'; });

// =====================================================================
// Registrar y anular sesiones
// =====================================================================

function abrirDialogoRegistrar() {
  const c = estado.clienteActual;
  // El bono del que se descontará: el activo más antiguo (la base de datos aplica la misma regla).
  const bono = c.bonos.filter((b) => b.estado === 'Activo')
    .sort((a, b) => (a.fecha_compra < b.fecha_compra ? -1 : a.fecha_compra > b.fecha_compra ? 1 : a.bono_id - b.bono_id))[0];
  $('registrar-texto').replaceChildren(
    'Se descontará 1 sesión a ', h('b', null, nombreCompleto(c)),
    ` del bono de ${bono.tipo} (comprado el ${fechaCorta(bono.fecha_compra)}). Le quedarán `,
    h('b', null, String(c.restantes - 1)), '.');
  const deHoy = c.usos.filter((u) => !u.anulado && diaDe(u.usado_en) === hoy());
  mostrarError($('registrar-aviso'), deHoy.length
    ? `Atención: hoy ya tiene ${deHoy.length === 1 ? 'una sesión registrada' : `${deHoy.length} sesiones registradas`} (a las ${deHoy.map((u) => horaDe(u.usado_en)).join(', ')}). Comprueba que no sea un duplicado.`
    : '');
  mostrarError($('registrar-error'), '');
  $('dialogo-registrar').showModal();
}

$('form-registrar').addEventListener('submit', async (evento) => {
  evento.preventDefault();
  const boton = $('registrar-confirmar');
  if (boton.disabled) return; // evita dobles toques
  boton.disabled = true; boton.textContent = 'Registrando…';
  try {
    const { error } = await db.rpc('registrar_sesion', { p_cliente_id: estado.clienteActual.id });
    if (error) throw error;
    $('dialogo-registrar').close();
    const quedan = estado.clienteActual.restantes - 1;
    avisar(quedan === 0 ? 'Sesión registrada. Ya no le quedan sesiones.'
      : quedan === 1 ? 'Sesión registrada. ⚠ Le queda 1 sesión.' : `Sesión registrada. Le quedan ${quedan}.`);
    await pintar();
  } catch (error) {
    mostrarError($('registrar-error'), mensajeDeError(error));
  } finally {
    boton.disabled = false; boton.textContent = 'Sí, registrar';
  }
});

let usoAnulando = null;
$('anular-motivo').addEventListener('input', () => mostrarError($('anular-error'), ''));
const MOTIVOS_RAPIDOS = ['Registrada por error', 'Cliente equivocado', 'Registrada dos veces'];

function abrirDialogoAnular(uso) {
  usoAnulando = uso;
  $('form-anular').reset();
  $('anular-texto').textContent = `Sesión del ${fechaHora(uso.usado_en)}, registrada por ${nombreEntrenador(uso.registrado_por)}.`;
  $('anular-motivos').replaceChildren(...MOTIVOS_RAPIDOS.map((m) =>
    h('button', { type: 'button', class: 'chip chip-texto', onclick: () => { $('anular-motivo').value = m; mostrarError($('anular-error'), ''); } }, m)));
  mostrarError($('anular-error'), '');
  $('dialogo-anular').showModal();
}

$('form-anular').addEventListener('submit', async (evento) => {
  evento.preventDefault();
  const motivo = $('anular-motivo').value.trim();
  if (!motivo) return mostrarError($('anular-error'), 'Escribe o elige el motivo de la anulación.');
  const boton = $('anular-confirmar');
  if (boton.disabled) return;
  boton.disabled = true;
  try {
    const { error } = await db.rpc('anular_sesion', { p_uso_id: usoAnulando.id, p_motivo: motivo });
    if (error) throw error;
    $('dialogo-anular').close();
    avisar('Sesión anulada. Se ha devuelto al bono.');
    await pintar();
  } catch (error) {
    mostrarError($('anular-error'), mensajeDeError(error));
  } finally {
    boton.disabled = false;
  }
});

function tarjetaBono(b) {
  const porcentaje = Math.min(100, Math.round((b.sesiones_usadas / b.sesiones_totales) * 100));
  const clase = { Activo: 'activo', Agotado: 'agotado', Caducado: 'caducado' }[b.estado] || '';
  let caducidad = '';
  if (b.fecha_caducidad) {
    const dias = diasHasta(b.fecha_caducidad);
    caducidad = b.estado === 'Activo'
      ? (dias === 0 ? ' · Caduca hoy' : ` · Caduca el ${fechaCorta(b.fecha_caducidad)} (${dias} ${dias === 1 ? 'día' : 'días'})`)
      : ` · Caducidad ${fechaCorta(b.fecha_caducidad)}`;
  }
  const avisoCaducidad = b.estado === 'Activo' && b.fecha_caducidad && diasHasta(b.fecha_caducidad) <= 7;
  return h('div', { class: `tarjeta-bono ${clase}` },
    h('div', { class: 'bono-arriba' }, h('b', null, b.tipo), h('span', { class: `pastilla ${clase}` }, b.estado)),
    h('div', { class: 'barra-progreso' }, h('div', { style: `width:${porcentaje}%` })),
    h('p', { class: 'pequeño' }, h('b', null, `${b.sesiones_restantes} de ${b.sesiones_totales}`), ' restantes · ', `${b.sesiones_usadas} usadas`),
    h('p', { class: `suave pequeño${avisoCaducidad ? ' texto-naranja' : ''}` }, `Comprado el ${fechaCorta(b.fecha_compra)}${caducidad}`));
}

// =====================================================================
// Alta y edición de clientes
// =====================================================================

let clienteEditando = null;   // null = cliente nuevo
let duplicadoAceptado = false;

function abrirDialogoCliente(cliente) {
  clienteEditando = cliente;
  duplicadoAceptado = false;
  $('form-cliente').reset();
  $('cliente-titulo').textContent = cliente ? 'Editar cliente' : 'Nuevo cliente';
  $('cliente-nombre').value = cliente ? cliente.nombre : '';
  $('cliente-apellidos').value = cliente ? cliente.apellidos : '';
  $('cliente-activo-fila').hidden = !cliente;
  $('cliente-activo').checked = cliente ? cliente.activo : true;
  $('cliente-guardar').textContent = 'Guardar';
  mostrarError($('cliente-error'), '');
  mostrarError($('cliente-aviso'), '');
  $('dialogo-cliente').showModal();
}

$('form-cliente').addEventListener('input', (e) => {
  if (e.target.type === 'text' && duplicadoAceptado) {
    duplicadoAceptado = false;
    $('cliente-guardar').textContent = 'Guardar';
    mostrarError($('cliente-aviso'), '');
  }
});

$('form-cliente').addEventListener('submit', async (evento) => {
  evento.preventDefault();
  const nombre = capitalizar($('cliente-nombre').value);
  const apellidos = capitalizar($('cliente-apellidos').value);
  const error = $('cliente-error');
  mostrarError(error, '');
  if (!nombre) return mostrarError(error, 'Escribe el nombre.');
  if (!apellidos) return mostrarError(error, 'Escribe los apellidos.');

  // Aviso si ya existe otro cliente con el mismo nombre y apellidos.
  // Al editar, solo se comprueba si se ha cambiado el nombre.
  const clave = sinAcentos(`${nombre} ${apellidos}`);
  const nombreCambiado = !clienteEditando || sinAcentos(nombreCompleto(clienteEditando)) !== clave;
  const repetido = nombreCambiado
    && estado.clientes.find((c) => c.id !== clienteEditando?.id && sinAcentos(nombreCompleto(c)) === clave);
  if (repetido && !duplicadoAceptado) {
    duplicadoAceptado = true;
    $('cliente-guardar').textContent = 'Guardar igualmente';
    return mostrarError($('cliente-aviso'),
      `Ya hay un cliente llamado ${nombreCompleto(repetido)}. Si es otra persona, añade algo para distinguirlos (por ejemplo, el segundo apellido) o pulsa «Guardar igualmente».`);
  }

  const boton = $('cliente-guardar');
  boton.disabled = true;
  try {
    if (clienteEditando) {
      const { error: fallo } = await db.from('clientes')
        .update({ nombre, apellidos, activo: $('cliente-activo').checked }).eq('id', clienteEditando.id);
      if (fallo) throw fallo;
      $('dialogo-cliente').close();
      avisar('Cliente actualizado.');
      pintar();
    } else {
      const { data, error: fallo } = await db.from('clientes').insert({ nombre, apellidos }).select('id').single();
      if (fallo) throw fallo;
      $('dialogo-cliente').close();
      avisar('Cliente dado de alta.');
      location.hash = `#/cliente/${data.id}`;
    }
  } catch (fallo) {
    mostrarError(error, mensajeDeError(fallo));
  } finally {
    boton.disabled = false;
  }
});

// =====================================================================
// Alta de bonos
// =====================================================================

let caducidadTocada = false;

function abrirDialogoBono(cliente) {
  $('form-bono').reset();
  caducidadTocada = false;
  $('bono-cliente').textContent = `Para ${nombreCompleto(cliente)}`;
  $('bono-compra').value = hoy();
  $('bono-caducidad').value = sumarDias(hoy(), DIAS_CADUCIDAD);
  $('bono-rapidos').replaceChildren(...BONOS_RAPIDOS.map((n) =>
    h('button', { type: 'button', class: 'chip', 'data-sesiones': n, onclick: () => elegirSesiones(n) }, `${n} sesiones`)));
  mostrarError($('bono-error'), '');
  $('dialogo-bono').showModal();
}

function elegirSesiones(n) {
  $('bono-sesiones').value = n;
  marcarChip();
}
function marcarChip() {
  const valor = $('bono-sesiones').value;
  document.querySelectorAll('#bono-rapidos .chip').forEach((chip) => {
    chip.classList.toggle('elegido', chip.dataset.sesiones === valor);
  });
}
$('bono-sesiones').addEventListener('input', marcarChip);
$('bono-caducidad').addEventListener('input', () => { caducidadTocada = true; });
$('bono-compra').addEventListener('change', () => {
  if (!caducidadTocada && $('bono-compra').value) {
    $('bono-caducidad').value = sumarDias($('bono-compra').value, DIAS_CADUCIDAD);
  }
});

$('form-bono').addEventListener('submit', async (evento) => {
  evento.preventDefault();
  const error = $('bono-error');
  const sesiones = Number($('bono-sesiones').value);
  const compra = $('bono-compra').value;
  const caducidad = $('bono-caducidad').value || null;
  mostrarError(error, '');
  if (!Number.isInteger(sesiones) || sesiones < 1 || sesiones > 200) {
    return mostrarError(error, 'Elige un bono o escribe un número de sesiones entre 1 y 200.');
  }
  if (!compra) return mostrarError(error, 'Indica la fecha de compra.');
  if (compra > hoy()) return mostrarError(error, 'La fecha de compra no puede ser futura.');
  if (caducidad && caducidad < compra) return mostrarError(error, 'La caducidad no puede ser anterior a la compra.');

  const boton = $('bono-guardar');
  boton.disabled = true;
  try {
    const { error: fallo } = await db.from('bonos').insert({
      cliente_id: estado.clienteActual.id,
      tipo: `${sesiones} sesiones`,
      sesiones_totales: sesiones,
      fecha_compra: compra,
      fecha_caducidad: caducidad,
    });
    if (fallo) throw fallo;
    $('dialogo-bono').close();
    avisar('Bono añadido.');
    pintar();
  } catch (fallo) {
    mostrarError(error, mensajeDeError(fallo));
  } finally {
    boton.disabled = false;
  }
});

comprobarSesion();
