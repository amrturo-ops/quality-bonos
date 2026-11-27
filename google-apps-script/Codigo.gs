/**
 * QUALITY+ TRAINING · Sincronización Google Calendar → app de bonos
 *
 * Cada 10 minutos revisa el calendario compartido y, para cada cita con título «IND - C12 Nombre»:
 *   · Cita que ya ha terminado                          → descuenta 1 sesión
 *   · Cita BORRADA con menos de 24 h de antelación       → descuenta 1 sesión (cancelación tardía)
 *   · Cita borrada con 24 h o más de antelación          → no descuenta
 * Lo que no pueda descontar aparece en la app, en «Incidencias de Calendar».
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
