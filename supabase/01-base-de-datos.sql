-- =====================================================================
-- QUALITY+ TRAINING · Control de bonos · Paso 1: base de datos
-- Pegar entero en Supabase → SQL Editor → Run.
-- =====================================================================

-- ---------- Tablas ----------

-- Entrenadores: cada fila es una cuenta de acceso (creada desde Supabase → Authentication).
create table entrenadores (
  id uuid primary key references auth.users(id) on delete restrict,
  nombre text not null check (length(trim(nombre)) > 0),
  activo boolean not null default true,
  creado_en timestamptz not null default now()
);

create table clientes (
  id bigint generated always as identity primary key,
  nombre text not null check (length(trim(nombre)) > 0),
  apellidos text not null check (length(trim(apellidos)) > 0),
  activo boolean not null default true,
  creado_en timestamptz not null default now(),
  creado_por uuid references auth.users(id) default auth.uid()
);

create table bonos (
  id bigint generated always as identity primary key,
  cliente_id bigint not null references clientes(id) on delete restrict,
  tipo text not null check (length(trim(tipo)) > 0),
  sesiones_totales int not null check (sesiones_totales between 1 and 200),
  fecha_compra date not null default (now() at time zone 'Europe/Madrid')::date,
  fecha_caducidad date check (fecha_caducidad is null or fecha_caducidad >= fecha_compra),
  creado_en timestamptz not null default now(),
  creado_por uuid references auth.users(id) default auth.uid()
);

-- Cada sesión descontada. Nunca se borra: si fue un error, se anula.
create table usos (
  id bigint generated always as identity primary key,
  bono_id bigint not null references bonos(id) on delete restrict,
  usado_en timestamptz not null default now(),
  registrado_por uuid references auth.users(id) default auth.uid(),
  anulado boolean not null default false,
  anulado_en timestamptz,
  anulado_por uuid references auth.users(id),
  motivo_anulacion text,
  check (anulado = (anulado_en is not null)),
  check (not anulado or length(trim(coalesce(motivo_anulacion, ''))) > 0)
);

create index on bonos (cliente_id);
create index on usos (bono_id);

-- ---------- Comprobaciones ----------

-- ¿Quien hace la petición es un entrenador con la cuenta activa?
create function es_entrenador_activo() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from entrenadores where id = auth.uid() and activo);
$$;

-- Al corregir un bono, no se puede dejar con menos sesiones de las ya usadas.
create function comprobar_total_bono() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.sesiones_totales < (select count(*) from usos where bono_id = new.id and not anulado) then
    raise exception 'Este bono ya tiene más sesiones usadas que el total que intentas poner.' using errcode = 'P0001';
  end if;
  return new;
end $$;

create trigger bono_total_valido before update of sesiones_totales on bonos
for each row execute function comprobar_total_bono();

-- ---------- Resumen (sesiones calculadas al momento, nunca guardadas) ----------

create view resumen_bonos with (security_invoker = true) as
select
  b.id as bono_id,
  c.id as cliente_id,
  c.nombre,
  c.apellidos,
  b.tipo,
  b.sesiones_totales,
  count(u.id) filter (where not u.anulado) as sesiones_usadas,
  b.sesiones_totales - count(u.id) filter (where not u.anulado) as sesiones_restantes,
  b.fecha_compra,
  b.fecha_caducidad,
  case
    when b.sesiones_totales - count(u.id) filter (where not u.anulado) <= 0 then 'Agotado'
    when b.fecha_caducidad < (now() at time zone 'Europe/Madrid')::date then 'Caducado'
    else 'Activo'
  end as estado
from bonos b
join clientes c on c.id = b.cliente_id
left join usos u on u.bono_id = b.id
group by b.id, c.id;

-- ---------- Acciones (la única forma de registrar o anular sesiones) ----------

-- Registra una sesión del cliente en su bono activo más antiguo.
create function registrar_sesion(p_cliente_id bigint) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  v_bono_id bigint;
  v_uso_id bigint;
begin
  if not es_entrenador_activo() then
    raise exception 'No tienes permiso para registrar sesiones.' using errcode = 'P0001';
  end if;
  if not exists (select 1 from clientes where id = p_cliente_id and activo) then
    raise exception 'El cliente no existe o está dado de baja.' using errcode = 'P0001';
  end if;

  -- Bloquea los bonos del cliente: si dos entrenadores pulsan a la vez, el segundo espera.
  perform 1 from bonos where cliente_id = p_cliente_id for update;

  select b.id into v_bono_id
  from bonos b
  where b.cliente_id = p_cliente_id
    and (b.fecha_caducidad is null or b.fecha_caducidad >= (now() at time zone 'Europe/Madrid')::date)
    and b.sesiones_totales > (select count(*) from usos u where u.bono_id = b.id and not u.anulado)
  order by b.fecha_compra, b.id
  limit 1;

  if v_bono_id is null then
    raise exception 'Este cliente no tiene sesiones disponibles.' using errcode = 'P0001';
  end if;

  insert into usos (bono_id, registrado_por) values (v_bono_id, auth.uid())
  returning id into v_uso_id;
  return v_uso_id;
end $$;

-- Anula una sesión registrada por error. No la borra: deja constancia de quién, cuándo y por qué.
create function anular_sesion(p_uso_id bigint, p_motivo text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_anulado boolean;
begin
  if not es_entrenador_activo() then
    raise exception 'No tienes permiso para anular sesiones.' using errcode = 'P0001';
  end if;
  if length(trim(coalesce(p_motivo, ''))) = 0 then
    raise exception 'Indica el motivo de la anulación.' using errcode = 'P0001';
  end if;

  select anulado into v_anulado from usos where id = p_uso_id for update;
  if not found then
    raise exception 'Esa sesión no existe.' using errcode = 'P0001';
  end if;
  if v_anulado then
    raise exception 'Esta sesión ya estaba anulada.' using errcode = 'P0001';
  end if;

  update usos
  set anulado = true, anulado_en = now(), anulado_por = auth.uid(), motivo_anulacion = trim(p_motivo)
  where id = p_uso_id;
end $$;

-- Solo los usuarios con sesión iniciada pueden llamar a estas funciones.
revoke execute on function es_entrenador_activo(), registrar_sesion(bigint), anular_sesion(bigint, text) from public, anon;
grant execute on function es_entrenador_activo(), registrar_sesion(bigint), anular_sesion(bigint, text) to authenticated;

-- ---------- Permisos de la API ----------
-- El proyecto se crea SIN dar acceso automático a las tablas, así que lo damos aquí,
-- solo a usuarios con sesión iniciada y solo lo necesario. Nadie sin sesión (anon) tiene acceso.
revoke all on entrenadores, clientes, bonos, usos, resumen_bonos from anon;
grant select                 on entrenadores, usos, resumen_bonos to authenticated;
grant select, insert, update on clientes, bonos                   to authenticated;

-- ---------- Seguridad por filas ----------
-- Por defecto todo queda bloqueado; solo se abre lo justo a entrenadores activos.

alter table entrenadores enable row level security;
alter table clientes     enable row level security;
alter table bonos        enable row level security;
alter table usos         enable row level security;

create policy "Entrenadores ven el equipo"   on entrenadores for select to authenticated using (es_entrenador_activo());

create policy "Entrenadores ven clientes"    on clientes for select to authenticated using (es_entrenador_activo());
create policy "Entrenadores crean clientes"  on clientes for insert to authenticated with check (es_entrenador_activo());
create policy "Entrenadores editan clientes" on clientes for update to authenticated using (es_entrenador_activo()) with check (es_entrenador_activo());

create policy "Entrenadores ven bonos"       on bonos for select to authenticated using (es_entrenador_activo());
create policy "Entrenadores crean bonos"     on bonos for insert to authenticated with check (es_entrenador_activo());
create policy "Entrenadores corrigen bonos"  on bonos for update to authenticated using (es_entrenador_activo()) with check (es_entrenador_activo());

create policy "Entrenadores ven sesiones"    on usos for select to authenticated using (es_entrenador_activo());
-- Sin políticas de insertar/modificar en usos: solo se cambian con registrar_sesion y anular_sesion.
-- Sin políticas de borrar en ninguna tabla: desde la app no se borra nada.
