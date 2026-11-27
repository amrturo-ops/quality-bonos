-- =====================================================================
-- QUALITY+ TRAINING · Control de bonos · Paso 5: sincronización con Google Calendar
-- Ejecutar UNA vez, después de 01-base-de-datos.sql (Supabase → SQL Editor → Run).
-- =====================================================================

-- ---------- Sesiones: de dónde vienen ----------
-- origen: 'manual' (botón de la app), 'cita' (cita realizada en Calendar),
--         'cancelacion_tardia' (cita borrada con menos de 24 h de antelación)
alter table usos add column origen text not null default 'manual'
  check (origen in ('manual', 'cita', 'cancelacion_tardia'));
-- Identificador de la cita de Calendar (ID del evento + hora de inicio). Una cita solo cuenta una vez.
alter table usos add column cita_clave text unique;

-- ---------- Incidencias: citas que el sistema no ha podido descontar ----------
create table incidencias (
  id bigint generated always as identity primary key,
  detectada_en timestamptz not null default now(),
  cita_clave text not null unique,
  cita_inicio timestamptz not null,
  titulo text not null,
  motivo text not null,
  resuelta boolean not null default false,
  resuelta_en timestamptz,
  resuelta_por uuid references auth.users(id),
  nota text,
  check (resuelta = (resuelta_en is not null))
);

alter table incidencias enable row level security;
grant select on incidencias to authenticated;
create policy "Entrenadores ven incidencias" on incidencias for select to authenticated using (es_entrenador_activo());

-- ---------- Registrar una sesión a partir de una cita de Calendar ----------
-- Lo llama el script de Google con la cuenta «Calendario». Devuelve qué ha hecho:
--   'registrada'   → se ha descontado una sesión
--   'enlazada'     → ya había una sesión manual ese día; se enlaza con la cita sin descontar otra
--   'incidencia'   → no se ha podido descontar; queda en Incidencias
--   'ya_procesada' → esta cita ya se trató antes (no hace nada)
create function registrar_sesion_cita(
  p_cita_clave text,
  p_cita_inicio timestamptz,
  p_titulo text,
  p_cliente_id bigint,        -- null si el título no tiene un código válido
  p_origen text               -- 'cita' o 'cancelacion_tardia'
) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_dia date := (p_cita_inicio at time zone 'Europe/Madrid')::date;
  v_bono_id bigint;
  v_manual_id bigint;
  v_motivo text;
begin
  if not es_entrenador_activo() then
    raise exception 'No tienes permiso para registrar sesiones.' using errcode = 'P0001';
  end if;
  if p_origen not in ('cita', 'cancelacion_tardia') then
    raise exception 'Origen no válido.' using errcode = 'P0001';
  end if;

  -- Evita que dos revisiones a la vez traten la misma cita.
  perform pg_advisory_xact_lock(hashtext(p_cita_clave));
  if exists (select 1 from usos where cita_clave = p_cita_clave)
     or exists (select 1 from incidencias where cita_clave = p_cita_clave) then
    return 'ya_procesada';
  end if;

  if p_cliente_id is null then
    v_motivo := 'El título no tiene un código de cliente válido (formato: IND - C12 Nombre).';
  elsif not exists (select 1 from clientes where id = p_cliente_id) then
    v_motivo := format('No existe ningún cliente con el código C%s.', p_cliente_id);
  elsif not exists (select 1 from clientes where id = p_cliente_id and activo) then
    v_motivo := format('El cliente C%s está dado de baja.', p_cliente_id);
  end if;

  if v_motivo is null then
    perform 1 from bonos where cliente_id = p_cliente_id for update;

    -- Si ese día ya se registró a mano una sesión sin cita, se enlaza en vez de descontar otra.
    if p_origen = 'cita' then
      select u.id into v_manual_id
      from usos u join bonos b on b.id = u.bono_id
      where b.cliente_id = p_cliente_id and u.origen = 'manual' and u.cita_clave is null and not u.anulado
        and (u.usado_en at time zone 'Europe/Madrid')::date = v_dia
      order by u.usado_en
      limit 1;
      if v_manual_id is not null then
        update usos set cita_clave = p_cita_clave where id = v_manual_id;
        return 'enlazada';
      end if;
    end if;

    -- Bono activo más antiguo en la fecha de la cita.
    select b.id into v_bono_id
    from bonos b
    where b.cliente_id = p_cliente_id
      and (b.fecha_caducidad is null or b.fecha_caducidad >= v_dia)
      and b.sesiones_totales > (select count(*) from usos u where u.bono_id = b.id and not u.anulado)
    order by b.fecha_compra, b.id
    limit 1;

    if v_bono_id is null then
      v_motivo := format('El cliente C%s no tiene sesiones disponibles en su bono.', p_cliente_id);
    end if;
  end if;

  if v_motivo is not null then
    insert into incidencias (cita_clave, cita_inicio, titulo, motivo)
    values (p_cita_clave, p_cita_inicio, left(coalesce(p_titulo, ''), 200),
            case when p_origen = 'cancelacion_tardia' then 'Cancelación tardía. ' else '' end || v_motivo);
    return 'incidencia';
  end if;

  insert into usos (bono_id, usado_en, registrado_por, origen, cita_clave)
  values (v_bono_id, p_cita_inicio, auth.uid(), p_origen, p_cita_clave);
  return 'registrada';
end $$;

-- ---------- Marcar una incidencia como resuelta ----------
create function resolver_incidencia(p_id bigint, p_nota text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not es_entrenador_activo() then
    raise exception 'No tienes permiso.' using errcode = 'P0001';
  end if;
  update incidencias
  set resuelta = true, resuelta_en = now(), resuelta_por = auth.uid(), nota = nullif(trim(coalesce(p_nota, '')), '')
  where id = p_id and not resuelta;
  if not found then
    raise exception 'Esta incidencia no existe o ya estaba resuelta.' using errcode = 'P0001';
  end if;
end $$;

revoke execute on function registrar_sesion_cita(text, timestamptz, text, bigint, text), resolver_incidencia(bigint, text) from public, anon;
grant execute on function registrar_sesion_cita(text, timestamptz, text, bigint, text), resolver_incidencia(bigint, text) to authenticated;
