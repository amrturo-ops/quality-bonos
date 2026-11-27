# Instalar la sincronización con Google Calendar

Se hace **una sola vez**, desde un **ordenador**, con la cuenta de Google **dueña del calendario compartido** del gimnasio.

## Antes de empezar (en Supabase)

1. **Authentication → Users → Add user → Create new user**
   - Correo: uno que no sea de ningún entrenador, por ejemplo `calendario@tudominio.com` (no hace falta que exista de verdad).
   - Contraseña: larga y aleatoria. Guárdala; solo se usará en el paso 4.
   - Marca **Auto confirm user**.
2. **SQL Editor** (consulta nueva) → cambia el correo y ejecuta:
   ```sql
   insert into entrenadores (id, nombre)
   select id, 'Calendario' from auth.users where email = 'calendario@tudominio.com';
   ```

## En Google

1. Entra en **script.google.com** → **Nuevo proyecto**. Llámalo «Quality+ Calendar».
2. Borra el contenido de `Código.gs`, pega el de `Codigo.gs` y guarda.
3. A la izquierda, **Servicios (+)** → **Google Calendar API** → **Añadir**.
4. **Configuración del proyecto** (rueda):
   - **Zona horaria:** `(GMT+01:00) Madrid`.
   - **Propiedades del script → Añadir propiedad**, una por una:

     | Propiedad | Valor |
     |---|---|
     | `SUPABASE_URL` | `https://bpkjlooxjybskpytbtxn.supabase.co` |
     | `SUPABASE_KEY` | la clave `sb_publishable_…` |
     | `CALENDARIO_ID` | Google Calendar → configuración del calendario compartido → «Integrar el calendario» → **ID del calendario** |
     | `CUENTA_EMAIL` | el correo de la cuenta Calendario |
     | `CUENTA_PASSWORD` | su contraseña |
5. En `Codigo.gs`, cambia `FECHA_INICIO` al día en que empezáis a usarlo (las citas anteriores no se descuentan).
6. Arriba, elige la función **`probarConexion`** → **Ejecutar**. Google pedirá permisos y avisará de que la app «no está verificada»: es normal en un script propio → *Configuración avanzada* → *Ir a Quality+ Calendar* → *Permitir*.
   Abajo debe salir: `✔ Calendario accesible` y `✔ Sesión iniciada en la app`.
7. Elige **`instalarRevisionAutomatica`** → **Ejecutar**. Desde ese momento revisa el calendario cada 10 minutos.
8. **Activar las reservas desde la app:**
   - Arriba a la derecha: **Implementar → Nueva implementación**.
   - En el engranaje de «Seleccionar tipo», elige **Aplicación web**.
   - Descripción: `Reservas`. **Ejecutar como: Yo**. **Quién tiene acceso: Cualquier usuario**.
   - **Implementar** → copia la **URL de la aplicación web** (termina en `/exec`) y pásasela a quien mantiene la app, que la pondrá en `config.js` (`SCRIPT_URL`).

   «Cualquier usuario» es necesario porque la app no inicia sesión en Google. No es una puerta abierta: en cada petición el script comprueba con Supabase que quien reserva es un entrenador activo con la sesión iniciada en la app; si no, no hace nada.

### Si algún día se cambia el código del script

Pega el código nuevo, guarda y luego **Implementar → Gestionar implementaciones → ✏️ → Versión: Nueva versión → Implementar**. La URL no cambia. (La revisión automática usa siempre el código guardado; las reservas, la última versión implementada.)

## Normas para los entrenadores

- Lo más cómodo es **reservar y cancelar desde la ficha del cliente en la app**: crea la cita en el calendario compartido con el título correcto.
- Si se crea a mano en Google Calendar, el título debe ser **`IND - C12 Nombre Apellidos`** (el código está en la ficha; el botón «Copiar título» lo copia entero).
- La sesión se descuenta sola **al terminar la cita**.
- **Cancelar** = **borrar la cita**. Con 24 h o más de antelación no descuenta; con menos, descuenta como «cancelación tardía».
- Si se descuenta algo por error (por ejemplo, una cita borrada por equivocación), se **anula** en la app con su motivo.
- Las citas que no se puedan descontar aparecen en la app en **Incidencias de Calendar**.

## Si algo falla

Google envía un correo al dueño del script cuando una revisión falla, y lo reintenta en la siguiente. Los registros se ven en script.google.com → *Ejecuciones*.
