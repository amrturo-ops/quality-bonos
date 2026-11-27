/**
 * QUALITY+ TRAINING · Sincronización Google Calendar → app de bonos
 *
 * Cada 10 minutos revisa el calendario compartido y, para cada cita con título «IND - C12 Nombre»:
 *   · Cita que ya ha terminado                          → descuenta 1 sesión
 *   · Cita BORRADA con menos de 24 h de antelación       → descuenta 1 sesión (cancelación tardía)
 *   · Cita borrada con 24 h o más de antelación          → no descuenta
 * Lo que no pueda descontar aparece en la app, en «Incidencias de Calendar».
 *
 * Además, publicado como «Aplicación web», permite a la app reservar, ver y cancelar citas
 * (ver la sección RESERVAS DESDE LA APP).
 *
 * Requisitos (ver instrucciones):
 *   1. Servicio avanzado «Google Calendar API» activado (Servicios → +).
 *   2. Propiedades del script: SUPABASE_URL, SUPABASE_KEY, CALENDARIO_ID, CUENTA_EMAIL, CUENTA_PASSWORD.
 */

// ===================== CONFIGURACIÓN =====================
const CONFIG = {
  // Las citas que empezaron ANTES de esta fecha se ignoran (año, mes 1-12, día).
  FECHA_INICIO: [2026, 12, 1],
  HORAS_CANCELACION_TARDIA: 24,   // borrar con menos antelación que esto descuenta
  PREFIJO: 'IND',                 // solo cuentan las citas cuyo título empieza así
  DIAS_A_REVISAR: 3,              // margen hacia atrás, por si alguna revisión falla
  MINUTOS_ENTRE_REVISIONES: 10,
  ZONA: 'Europe/Madrid',
  DIAS_PROXIMAS_CITAS: 60,        // cuántos días hacia delante muestra la app
  MAX_REPETICIONES: 12,           // máximo de semanas al reservar una cita semanal
};
// =========================================================

/** Crea (una sola vez) la revisión automática. Ejecutar a mano tras instalar. */
function instalarRevisionAutomatica() {
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === 'procesarCitas')
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('procesarCitas').timeBased().everyMinutes(CONFIG.MINUTOS_ENTRE_REVISIONES).create();
  Logger.log('Revisión automática activada cada %s minutos.', CONFIG.MINUTOS_ENTRE_REVISIONES);
}

/** Comprueba la configuración sin descontar nada. Ejecutar a mano para probar. */
function probarConexion() {
  const ajustes = leerAjustes_();
  Calendar.Events.list(ajustes.CALENDARIO_ID, { maxResults: 1 });
  Logger.log('✔ Calendario accesible.');
  iniciarSesion_(ajustes);
  Logger.log('✔ Sesión iniciada en la app con la cuenta %s.', ajustes.CUENTA_EMAIL);
}

/** Proceso principal (lo ejecuta la revisión automática). */
function procesarCitas() {
  const bloqueo = LockService.getScriptLock();
  if (!bloqueo.tryLock(30 * 1000)) return;
  try {
    const ajustes = leerAjustes_();
    const ahora = new Date();
    const inicioSistema = new Date(CONFIG.FECHA_INICIO[0], CONFIG.FECHA_INICIO[1] - 1, CONFIG.FECHA_INICIO[2]);
    const desde = new Date(Math.max(ahora.getTime() - CONFIG.DIAS_A_REVISAR * 86400000, inicioSistema.getTime()));
    const hasta = new Date(ahora.getTime() + (CONFIG.HORAS_CANCELACION_TARDIA + 1) * 3600000);

    const pendientes = leerCitas_(ajustes.CALENDARIO_ID, desde, hasta)
      .map((cita) => clasificarCita_(cita, ahora, inicioSistema))
      .filter(Boolean);

    // Se inicia sesión siempre: además mantiene activo el proyecto gratuito de Supabase.
    const token = iniciarSesion_(ajustes);
    const resumen = {};
    const errores = [];
    pendientes.forEach((p) => {
      try {
        const resultado = llamarRpc_(ajustes, token, 'registrar_sesion_cita', {
          p_cita_clave: p.clave,
          p_cita_inicio: p.inicio.toISOString(),
          p_titulo: p.titulo,
          p_cliente_id: p.clienteId,
          p_origen: p.origen,
        });
        resumen[resultado] = (resumen[resultado] || 0) + 1;
      } catch (e) {
        errores.push(p.titulo + ': ' + e.message); // una cita con problemas no bloquea las demás
      }
    });
    Logger.log('Citas revisadas: %s · %s', pendientes.length, JSON.stringify(resumen));
    // Si hubo errores, se lanza al final: Google avisa por correo al dueño del script y se reintenta en la siguiente revisión.
    if (errores.length) throw new Error('No se pudieron procesar ' + errores.length + ' cita(s):\n' + errores.join('\n'));
  } finally {
    bloqueo.releaseLock();
  }
}

// ===================== LÓGICA =====================

/**
 * Decide qué hacer con una cita. Devuelve null si no hay que hacer nada,
 * o { clave, inicio, titulo, clienteId, origen }.
 */
function clasificarCita_(cita, ahora, inicioSistema) {
  const titulo = String(cita.titulo || '').trim();
  if (!titulo.toUpperCase().startsWith(CONFIG.PREFIJO)) return null;     // no es entrenamiento individual
  if (!cita.inicio) return null;                                          // evento de todo el día
  if (cita.inicio < inicioSistema) return null;                           // anterior a la puesta en marcha

  let origen;
  if (cita.borrada) {
    const horasDeAntelacion = (cita.inicio - cita.borradaEn) / 3600000;
    if (horasDeAntelacion >= CONFIG.HORAS_CANCELACION_TARDIA) return null; // cancelada a tiempo: no descuenta
    origen = 'cancelacion_tardia';
  } else {
    if (!cita.fin || cita.fin > ahora) return null;                       // todavía no ha terminado
    origen = 'cita';
  }
  return { clave: cita.id, inicio: cita.inicio, titulo: titulo, clienteId: extraerCodigoCliente_(titulo), origen: origen };
}

/** "IND - C12 Juan Pérez" → 12. Admite variaciones de espacios, guiones y mayúsculas. */
function extraerCodigoCliente_(titulo) {
  const m = /^IND\s*[-–—:]?\s*C(\d+)\b/i.exec(titulo);
  return m ? Number(m[1]) : null;
}

/**
 * Lee las citas del calendario, INCLUIDAS las borradas. Cada repetición de una cita periódica
 * llega por separado, con un ID propio que no cambia aunque se mueva de hora.
 */
function leerCitas_(calendarioId, desde, hasta) {
  const citas = [];
  const titulosSerie = {}; // las repeticiones borradas no traen título: se toma de la serie
  let pagina;
  do {
    const r = Calendar.Events.list(calendarioId, {
      timeMin: desde.toISOString(), timeMax: hasta.toISOString(),
      singleEvents: true, showDeleted: true, maxResults: 2500, pageToken: pagina,
    });
    (r.items || []).forEach((ev) => {
      let titulo = ev.summary;
      if (!titulo && ev.recurringEventId) {
        if (!(ev.recurringEventId in titulosSerie)) {
          try { titulosSerie[ev.recurringEventId] = Calendar.Events.get(calendarioId, ev.recurringEventId).summary || ''; }
          catch (e) { titulosSerie[ev.recurringEventId] = ''; }
        }
        titulo = titulosSerie[ev.recurringEventId];
      }
      const inicio = (ev.start && ev.start.dateTime) || (ev.originalStartTime && ev.originalStartTime.dateTime);
      citas.push({
        id: ev.id,
        titulo: titulo,
        inicio: inicio ? new Date(inicio) : null,
        fin: ev.end && ev.end.dateTime ? new Date(ev.end.dateTime) : null,
        borrada: ev.status === 'cancelled',
        borradaEn: ev.updated ? new Date(ev.updated) : null,
      });
    });
    pagina = r.nextPageToken;
  } while (pagina);
  return citas;
}

// ===================== CONEXIÓN CON LA APP (Supabase) =====================

function leerAjustes_() {
  const p = PropertiesService.getScriptProperties().getProperties();
  const faltan = ['SUPABASE_URL', 'SUPABASE_KEY', 'CALENDARIO_ID', 'CUENTA_EMAIL', 'CUENTA_PASSWORD'].filter((k) => !p[k]);
  if (faltan.length) throw new Error('Faltan propiedades del script: ' + faltan.join(', '));
  p.SUPABASE_URL = p.SUPABASE_URL.replace(/\/+$/, '');
  return p;
}

function iniciarSesion_(a) {
  const r = UrlFetchApp.fetch(a.SUPABASE_URL + '/auth/v1/token?grant_type=password', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { apikey: a.SUPABASE_KEY },
    payload: JSON.stringify({ email: a.CUENTA_EMAIL, password: a.CUENTA_PASSWORD }),
  });
  if (r.getResponseCode() !== 200) {
    throw new Error('No se pudo iniciar sesión con la cuenta Calendario (' + r.getResponseCode() + '): ' + r.getContentText());
  }
  return JSON.parse(r.getContentText()).access_token;
}

function llamarRpc_(a, token, funcion, parametros) {
  const r = UrlFetchApp.fetch(a.SUPABASE_URL + '/rest/v1/rpc/' + funcion, {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { apikey: a.SUPABASE_KEY, Authorization: 'Bearer ' + token },
    payload: JSON.stringify(parametros),
  });
  if (r.getResponseCode() >= 300) {
    throw new Error('Error de la app al registrar una cita (' + r.getResponseCode() + '): ' + r.getContentText());
  }
  return JSON.parse(r.getContentText());
}

// ===================== RESERVAS DESDE LA APP =====================
// La app envía { accion, token, ... }. El token es el de la sesión del entrenador en la app:
// se comprueba con Supabase en cada petición, así que solo entrenadores activos pueden reservar.

function doPost(e) {
  let respuesta;
  try {
    const datos = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const ajustes = leerAjustes_();
    const entrenador = comprobarEntrenador_(ajustes, datos.token);
    const acciones = { listar: listarCitas_, reservar: reservarCitas_, cancelar: cancelarCita_ };
    if (!acciones[datos.accion]) throw new ErrorUsuario_('Acción no válida.');
    respuesta = Object.assign({ ok: true }, acciones[datos.accion](ajustes, datos, entrenador));
  } catch (error) {
    if (!(error instanceof ErrorUsuario_)) console.error(error);
    respuesta = { ok: false, error: error instanceof ErrorUsuario_ ? error.message
      : 'No se ha podido completar en Google Calendar. Inténtalo de nuevo y, si se repite, avisa a quien gestiona la app.' };
  }
  return ContentService.createTextOutput(JSON.stringify(respuesta)).setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return ContentService.createTextOutput(JSON.stringify({ ok: true, servicio: 'Quality+ Calendar' }))
    .setMimeType(ContentService.MimeType.JSON);
}

/** Error con un mensaje pensado para mostrarse tal cual al entrenador. */
function ErrorUsuario_(mensaje) { this.message = mensaje; }
ErrorUsuario_.prototype = Object.create(Error.prototype);

/** Verifica el token con Supabase y que la cuenta es un entrenador activo. Devuelve su nombre. */
function comprobarEntrenador_(a, token) {
  if (!token) throw new ErrorUsuario_('Tu sesión ha caducado. Vuelve a entrar en la app.');
  const cabeceras = { apikey: a.SUPABASE_KEY, Authorization: 'Bearer ' + token };
  const usuario = UrlFetchApp.fetch(a.SUPABASE_URL + '/auth/v1/user', { method: 'get', headers: cabeceras, muteHttpExceptions: true });
  if (usuario.getResponseCode() !== 200) throw new ErrorUsuario_('Tu sesión ha caducado. Vuelve a entrar en la app.');
  const id = JSON.parse(usuario.getContentText()).id;
  const yo = UrlFetchApp.fetch(a.SUPABASE_URL + '/rest/v1/entrenadores?select=nombre,activo&id=eq.' + encodeURIComponent(id), {
    method: 'get', headers: cabeceras, muteHttpExceptions: true,
  });
  if (yo.getResponseCode() !== 200) throw new Error('Supabase respondió ' + yo.getResponseCode());
  const filas = JSON.parse(yo.getContentText() || '[]');
  if (!filas.length || !filas[0].activo) throw new ErrorUsuario_('Tu cuenta no tiene permiso para reservar citas.');
  return { nombre: filas[0].nombre, token: token };
}

/** Lee un cliente con el token del entrenador (respeta las reglas de seguridad de la app). */
function leerCliente_(a, entrenador, clienteId) {
  if (!Number.isInteger(clienteId) || clienteId < 1) throw new ErrorUsuario_('Cliente no válido.');
  const r = UrlFetchApp.fetch(a.SUPABASE_URL + '/rest/v1/clientes?select=id,nombre,apellidos,activo&id=eq.' + clienteId, {
    method: 'get', headers: { apikey: a.SUPABASE_KEY, Authorization: 'Bearer ' + entrenador.token }, muteHttpExceptions: true,
  });
  const filas = r.getResponseCode() === 200 ? JSON.parse(r.getContentText()) : [];
  if (!filas.length) throw new ErrorUsuario_('Este cliente no existe.');
  return filas[0];
}

function tituloCita_(c) { return CONFIG.PREFIJO + ' - C' + c.id + ' ' + c.nombre + ' ' + c.apellidos; }

/** Próximas citas (y las de hoy) de un cliente. */
function listarCitas_(a, datos) {
  const clienteId = Number(datos.cliente_id);
  const ahora = new Date();
  const desde = new Date(ahora.getTime() - 12 * 3600000);
  const hasta = new Date(ahora.getTime() + CONFIG.DIAS_PROXIMAS_CITAS * 86400000);
  const r = Calendar.Events.list(a.CALENDARIO_ID, {
    timeMin: desde.toISOString(), timeMax: hasta.toISOString(), singleEvents: true, orderBy: 'startTime',
    q: 'C' + clienteId, maxResults: 250,
  });
  const citas = (r.items || [])
    .filter((ev) => ev.status !== 'cancelled' && ev.start && ev.start.dateTime)
    .filter((ev) => String(ev.summary || '').trim().toUpperCase().startsWith(CONFIG.PREFIJO)
      && extraerCodigoCliente_(String(ev.summary).trim()) === clienteId)
    .filter((ev) => new Date(ev.end.dateTime) > ahora)
    .map((ev) => ({ id: ev.id, inicio: ev.start.dateTime, fin: ev.end.dateTime, titulo: ev.summary }));
  return { citas: citas };
}

/** Crea una cita, o una por semana si se pide repetir. */
function reservarCitas_(a, datos, entrenador) {
  const cliente = leerCliente_(a, entrenador, Number(datos.cliente_id));
  if (!cliente.activo) throw new ErrorUsuario_('Este cliente está dado de baja.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(datos.fecha || '') || !/^\d{2}:\d{2}$/.test(datos.hora || '')) {
    throw new ErrorUsuario_('Fecha u hora no válidas.');
  }
  const duracion = Number(datos.duracion);
  if (!Number.isInteger(duracion) || duracion < 15 || duracion > 240) throw new ErrorUsuario_('La duración debe estar entre 15 y 240 minutos.');
  const repeticiones = Number(datos.repeticiones || 1);
  if (!Number.isInteger(repeticiones) || repeticiones < 1 || repeticiones > CONFIG.MAX_REPETICIONES) {
    throw new ErrorUsuario_('Se pueden reservar entre 1 y ' + CONFIG.MAX_REPETICIONES + ' semanas.');
  }
  const primera = Utilities.parseDate(datos.fecha + ' ' + datos.hora, CONFIG.ZONA, 'yyyy-MM-dd HH:mm');
  if (primera.getTime() < Date.now() - 5 * 60000) throw new ErrorUsuario_('No se pueden reservar citas en el pasado.');

  const titulo = tituloCita_(cliente);
  const creadas = [];
  for (let i = 0; i < repeticiones; i++) {
    // Se suma la semana en hora de Madrid, para que el cambio de hora no la desplace.
    const dia = Utilities.formatDate(new Date(primera.getTime() + i * 7 * 86400000 + 12 * 3600000), CONFIG.ZONA, 'yyyy-MM-dd');
    const inicio = Utilities.parseDate(dia + ' ' + datos.hora, CONFIG.ZONA, 'yyyy-MM-dd HH:mm');
    const fin = new Date(inicio.getTime() + duracion * 60000);
    const ev = Calendar.Events.insert({
      summary: titulo,
      description: 'Reservada desde la app por ' + entrenador.nombre + '.',
      start: { dateTime: inicio.toISOString(), timeZone: CONFIG.ZONA },
      end: { dateTime: fin.toISOString(), timeZone: CONFIG.ZONA },
    }, a.CALENDARIO_ID);
    creadas.push({ id: ev.id, inicio: inicio.toISOString(), fin: fin.toISOString(), titulo: titulo });
  }
  return { creadas: creadas };
}

/** Borra una cita del calendario. La regla de las 24 h la aplica la revisión automática. */
function cancelarCita_(a, datos) {
  if (!datos.cita_id) throw new ErrorUsuario_('Cita no válida.');
  let ev;
  try { ev = Calendar.Events.get(a.CALENDARIO_ID, datos.cita_id); }
  catch (e) { throw new ErrorUsuario_('Esta cita ya no existe en el calendario.'); }
  if (ev.status === 'cancelled') throw new ErrorUsuario_('Esta cita ya estaba cancelada.');
  if (!String(ev.summary || '').trim().toUpperCase().startsWith(CONFIG.PREFIJO)) {
    throw new ErrorUsuario_('Solo se pueden cancelar desde la app las citas de entrenamiento individual.');
  }
  if (ev.end && ev.end.dateTime && new Date(ev.end.dateTime) <= new Date()) {
    throw new ErrorUsuario_('Esta cita ya ha terminado; no se puede cancelar.');
  }
  Calendar.Events.remove(a.CALENDARIO_ID, datos.cita_id);
  return { cancelada: datos.cita_id };
}
