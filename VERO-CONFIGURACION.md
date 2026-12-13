# VERO AI — configuración y límites del prototipo estático

Este documento explica cómo consultar y ejecutar localmente el prototipo estático de VERO AI desde la rama pública del repositorio. El prototipo sirve para revisar la interfaz y su flujo básico; no es una implementación de producción.

> **Alcance:** estas instrucciones no despliegan la aplicación, no configuran pagos, no conectan una base de datos y no solicitan credenciales reales. El README existente debe permanecer sin cambios.

## Ver los archivos de la rama pública

Una URL de rama de GitHub permite ver los archivos y su contenido en el navegador. No ejecuta la aplicación desde la vista de archivos ni desde una URL `raw.githubusercontent.com`. Para probar la interfaz, hay que descargar o clonar el repositorio y servir los archivos localmente.

## Ejecutar el prototipo localmente

1. Descarga o clona la rama pública del repositorio.
2. Entra en la carpeta que contiene los archivos estáticos del prototipo.
3. Ejecuta exactamente:

   ```bash
   python3 -m http.server 8000
   ```

4. Abre en el navegador:

   [http://localhost:8000](http://localhost:8000)

5. Para detener el servidor, vuelve a la terminal y pulsa `Ctrl+C`.

El servidor de Python anterior es un servidor local sencillo para archivos estáticos. No constituye un backend, no añade autenticación, no crea una API propia y no debe interpretarse como una configuración de producción.

## API pública de VERO Space

El endpoint REST público usado por el prototipo es:

```text
https://magmastudios-vero-3-0-models.hf.space/api/chat
```

La interfaz puede preparar una solicitud hacia ese proveedor cuando corresponde. El mensaje actual solo se envía después de que la persona dé su consentimiento explícito en la interfaz. El chat del prototipo se mantiene localmente en el navegador; el proveedor ascendente es independiente del repositorio y no se hace ninguna afirmación sobre cuánto tiempo conserva los datos enviados. No introduzcas información sensible, secretos, contraseñas, datos personales innecesarios ni información regulada.

### Modelos y opciones actuales

Los modelos seleccionables en el chat son **VERO Mini V3** y **V4 Expanded**. **VERO Spark está pausado**: no se puede seleccionar ni invocar mientras se prepara un modelo base más potente. Los chats locales antiguos que tengan Spark seleccionado cambian a un modelo activo sin perder sus mensajes.

- **Lite** es la opción predeterminada.
- **Normal** conserva el límite local reducido del prototipo.
- **Max** sigue habilitado y selecciona V4 Expanded; también solicita búsqueda web.

Las limitaciones de esta interfaz local no significan que existan cuotas seguras, límites garantizados o controles de uso del proveedor. La aplicación puede abrirse sin iniciar sesión. El hecho de que funcione localmente y sin login no proporciona aislamiento, garantía de privacidad, control de abuso, cuotas reservadas ni seguridad de producción.

## Supabase: todavía no está conectado

El prototipo actual **no está conectado a Supabase**. Por tanto, no hay historial en una base de datos, sincronización externa ni persistencia remota del chat implementada. No se debe añadir esa conexión sin una autorización posterior y explícita.

Si en el futuro se autoriza una integración, los valores necesarios serán exactamente:

1. **URL del proyecto de Supabase** (por ejemplo, el valor equivalente a `SUPABASE_URL`).
2. **Clave publicable `anon`** del proyecto (la clave pública destinada al cliente, por ejemplo, el valor equivalente a `SUPABASE_PUBLISHABLE_ANON_KEY`).

Esos valores deben entrar mediante una configuración local del entorno, un mecanismo de configuración del frontend expresamente aprobado o un backend autorizado, según el diseño final. La clave `anon` es publicable, pero su uso debe estar protegido por políticas correctas de acceso.

La futura integración también necesitaría, como mínimo:

- un backend apropiado para las operaciones que no deban ejecutarse directamente desde el navegador;
- **Row Level Security (RLS)** correctamente habilitado y probado en las tablas;
- reglas que impidan que una persona lea o modifique el historial de otra;
- configuración de redirecciones de autenticación (URLs permitidas y callback/redirect URI) si se incorpora login;
- una decisión explícita sobre qué datos se guardan, durante cuánto tiempo y quién puede acceder a ellos.

**Nunca** coloques una clave `service_role` ni ningún secreto de servidor en el frontend, en archivos estáticos, en variables expuestas al navegador o en un repositorio público. No uses una clave `service_role` como sustituto de RLS.

## Inicio de sesión de Hugging Face: trabajo futuro únicamente

El inicio de sesión con Hugging Face no está implementado. No hay una integración de producción ni tokens configurados en este prototipo.

Una implementación futura necesitaría, exactamente:

- el **OAuth application/client ID** de Hugging Face;
- un **secreto del servidor** asociado a esa aplicación OAuth;
- las **redirect URIs** autorizadas en la configuración de la aplicación y en el entorno donde se ejecute el backend.

El secreto del servidor y cualquier token deben permanecer del lado servidor, fuera del frontend estático y fuera del repositorio público. No pegues esos valores en HTML, JavaScript, CSS, README, issues, commits, variables públicas del navegador ni capturas de pantalla. No hay que generar ni pedir credenciales reales para ejecutar esta versión local.

## Lo que este prototipo no hace

- No despliega la aplicación en un hosting.
- No configura ni procesa pagos.
- No ofrece una cuenta de usuario ni un sistema de autenticación.
- No conecta Supabase ni guarda historial en una base de datos.
- No sincroniza conversaciones con servicios externos por iniciativa propia.
- No convierte la URL pública de GitHub en una aplicación ejecutable.
- No garantiza cuotas, disponibilidad, retención, privacidad o seguridad del proveedor de chat.
- No convierte un servidor local de archivos en un backend seguro.

## Valores necesarios si se aprueba una fase posterior

Para evitar ambigüedades, una futura fase de desarrollo necesitaría recibir o configurar solo estos elementos, según las funciones que se autoricen:

| Función futura | Valores necesarios | Dónde deben vivir |
|---|---|---|
| Supabase | URL del proyecto y clave publicable `anon` | Configuración autorizada del cliente y/o backend; con RLS habilitado |
| Supabase Auth | URLs de redirección permitidas y callback URI | Panel de Supabase y configuración del backend/cliente |
| Hugging Face OAuth | OAuth application/client ID, secreto del servidor y redirect URIs | Client ID según el flujo; secreto exclusivamente en el backend |
| Chat con proveedor externo | Endpoint y política de consentimiento/retención documentada | Código/configuración pública solo para datos no secretos; revisar el proveedor |

No son necesarios credenciales reales, secretos de servidor, tokens de Hugging Face, una clave `service_role`, datos de pago ni una base de datos para abrir el prototipo local actual.

## Nota de seguridad y cambios

Antes de activar cualquier almacenamiento, autenticación, sincronización, despliegue o pago, debe existir una autorización posterior y explícita que defina el alcance, los datos tratados, las políticas de acceso, las retenciones y el entorno de ejecución. Mientras esa autorización no exista, mantén el prototipo sin conexión a Supabase, sin OAuth de Hugging Face, sin secretos en el repositorio público y sin modificaciones al README.
