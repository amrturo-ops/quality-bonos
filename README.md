# Quality+ Training · Control de bonos

App web (instalable en móvil y tablet) para llevar las sesiones usadas y restantes de los bonos de cada cliente.

- **Interfaz:** HTML, CSS y JavaScript, sin frameworks. Publicada con GitHub Pages.
- **Datos:** Supabase (región UE). Las reglas de seguridad están en `supabase/01-base-de-datos.sql`.
- **Clave en `config.js`:** es la clave *publishable* de Supabase, pública por diseño. La protección de los datos la dan las reglas de la base de datos (RLS). Nunca subir aquí la clave `secret` ni la `service_role`.

En este repositorio no hay datos de clientes.
