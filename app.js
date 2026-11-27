// Quality+ Training · Control de bonos
// Paso 2: inicio de sesión · Paso 3: clientes y bonos
'use strict';

// ---------- Ajustes del gimnasio ----------
const BONOS_RAPIDOS = [4, 8, 12];   // botones rápidos al crear un bono
const DIAS_CADUCIDAD = 45;          // los bonos caducan 45 días después de la compra
const ZONA = 'Europe/Madrid';

const { SUPABASE_URL, SUPABASE_KEY } = window.QUALITY_CONFIG;
const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

const $ = (id) => document.getElementById(id);
const estado = { clientes: [], clienteActual: null };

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
  const m = location.hash.match(/^#\/cliente\/(\d+)$/);
  return m ? { vista: 'cliente', id: Number(m[1]) } : { vista: 'clientes' };
}

async function pintar() {
  if ($('pantalla-app').hidden) return;
  const ruta = rutaActual();
  $('menu').hidden = true;
  $('boton-atras').hidden = ruta.vista !== 'cliente';
  $('titulo-barra').textContent = ruta.vista === 'cliente' ? 'Ficha del cliente' : 'Clientes';
  const contenido = $('contenido');
  contenido.replaceChildren(h('p', { class: 'suave cargando' }, 'Cargando…'));
  try {
    if (ruta.vista === 'cliente') await pintarFichaCliente(ruta.id);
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
  const [clientes, bonos] = await Promise.all([
    db.from('clientes').select('id, nombre, apellidos, activo').order('apellidos').order('nombre'),
    db.from('resumen_bonos').select('cliente_id, sesiones_restantes').eq('estado', 'Activo'),
  ]);
  if (clientes.error) throw clientes.error;
  if (bonos.error) throw bonos.error;

  const restantes = new Map();
  bonos.data.forEach((b) => restantes.set(b.cliente_id, (restantes.get(b.cliente_id) || 0) + b.sesiones_restantes));
  estado.clientes = clientes.data.map((c) => ({ ...c, restantes: restantes.get(c.id) || 0 }));

  const lista = h('div', { class: 'lista', id: 'lista-clientes' });
  const buscador = h('input', {
    type: 'search', class: 'buscador', placeholder: 'Buscar cliente…', 'aria-label': 'Buscar cliente',
    oninput: () => rellenarLista(lista, buscador.value),
  });

  $('contenido').replaceChildren(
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
    return $('contenido').replaceChildren(h('div', { class: 'tarjeta' },
      h('p', null, 'Este cliente no existe.'),
      h('button', { class: 'boton secundario', onclick: () => { location.hash = '#/'; } }, 'Volver a la lista')));
  }
  estado.clienteActual = c;

  const activos = bonos.data.filter((b) => b.estado === 'Activo');
  const restantes = activos.reduce((s, b) => s + b.sesiones_restantes, 0);

  $('contenido').replaceChildren(
    h('div', { class: 'tarjeta ficha' },
      h('div', { class: 'ficha-cabecera' },
        h('div', null,
          h('h2', { id: 'ficha-nombre' }, nombreCompleto(c)),
          h('p', { class: 'suave' }, c.activo ? 'Cliente activo' : 'Dado de baja')),
        h('button', { class: 'boton secundario pequeño', onclick: () => abrirDialogoCliente(c) }, 'Editar')),
      h('div', { class: 'kpis' },
        h('div', { class: 'kpi' }, h('b', { id: 'ficha-restantes' }, String(restantes)), h('span', null, 'sesiones restantes')),
        h('div', { class: 'kpi' }, h('b', null, String(activos.length)), h('span', null, activos.length === 1 ? 'bono activo' : 'bonos activos'))),
      c.activo
        ? h('button', { class: 'boton', id: 'boton-nuevo-bono', onclick: () => abrirDialogoBono(c) }, '+ Nuevo bono')
        : h('p', { class: 'advertencia' }, 'Para añadir bonos, vuelve a marcarlo como activo en «Editar».'),
      h('p', { class: 'suave pequeño' }, 'El botón «Registrar sesión» llega en el siguiente paso.')),
    h('p', { class: 'grupo' }, 'BONOS'),
    bonos.data.length
      ? h('div', { class: 'lista-bonos' }, bonos.data.map(tarjetaBono))
      : h('div', { class: 'vacio' }, 'Este cliente todavía no tiene bonos.'),
  );
}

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
