# Guía de sustentación — DS-FS-20261119-jxjo

Guía de preparación, no libreto para leer. La sustentación debe reflejar lo que el evaluado entiende y puede modificar sin asistencia.

## Estructura de 30 minutos

| Tiempo    | Tema                       | Qué demostrar                                                                                               |
| --------- | -------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 0-3 min   | Problema de negocio        | Transferencia confirmada por el cliente, GMF conocido antes de confirmar y doble débito de la v1.           |
| 3-7 min   | Arquitectura               | Cliente -> API -> reglas -> SQLite; distinguir cotización sin escritura de ejecución transaccional.         |
| 7-13 min  | Reglas financieras         | Exención, mismo titular, cruce 350 UVT, zona horaria Colombia, saldo y monto confirmado.                    |
| 13-19 min | Idempotencia y atomicidad  | Retry con misma clave, huella de solicitud, cotización de un solo uso, rollback de débito/crédito/registro. |
| 19-23 min | Rendimiento                | Resumen diario, trigger transaccional, índice/rango y medición repetida.                                    |
| 23-26 min | Seguridad y accesibilidad  | HMAC del principal, id opaco, datos no cacheados, errores asociados, límites del token demo.                |
| 26-30 min | Cambio en vivo y preguntas | Reformular el cambio, localizar regla, implementar lo mínimo, probar y explicar el trade-off.               |

## Decisiones que debes poder defender

### Cotizaciones en memoria

La cotización no modifica saldos ni escribe en SQLite. El servidor guarda temporalmente sus claims en memoria por 120 segundos; el identificador aleatorio opaco no expone cuentas ni saldo. Un min-heap limpia expiraciones sin recorrer todo el mapa por solicitud.

Trade-off: un reinicio o una solicitud en otra instancia invalida esa cotización y obliga a cotizar de nuevo. No hay límite por titular ni rate limit, así que una ráfaga autenticada puede consumir memoria durante el TTL. Para varias instancias, usar almacenamiento temporal compartido con TTL, cuota por principal y rate limit. El límite por titular no está implementado.

### Idempotencia y huella

`Idempotency-Key` representa una intención; el id de transporte puede cambiar en el retry. La base guarda la clave asociada al principal y una huella de los datos/cotización: misma clave + misma huella devuelve la respuesta original; misma clave con otra huella se rechaza. `cotizaciones_usadas` evita reutilizar la misma confirmación con otra clave. Débito, crédito, trigger diario y registro quedan en una transacción.

La prueba manda dos peticiones HTTP paralelas, pero el servidor usa `DatabaseSync` y servicio síncrono en un solo proceso; no demuestra una carrera multiproceso ni varias instancias. La verificación de producción necesita varias conexiones/procesos contra la DB compartida.

### HMAC del principal

`principal_hash` se calcula con HMAC-SHA-256 y `PRINCIPAL_HASH_SECRET`, en vez de SHA-256 sin clave, para que una filtración de la tabla no permita probar documentos por diccionario sin conocer la clave. En producción, la clave debe ser aleatoria y venir de un gestor de secretos. La identidad demo en el cliente no es autenticación real.

### Resumen diario

La v1 sumaba una tabla grande con una función sobre la fecha. El corte actualiza `debitos_diarios` desde un trigger al insertar una transferencia aplicada; el trigger comparte la transacción financiera. La cotización suma días del resumen por cuenta y mes Colombia. El resumen es dato derivado: producción debe definir backfill, reconciliación y prueba con DB/carga representativas.

### Evidencia de rendimiento

Tres corridas locales del 4-dic-2026, Node 22.23.5/Windows, 200.000 movimientos, concurrencia 50 y 250 solicitudes por endpoint: p95 de cotización mediana 146,6 ms (rango 132,5-171,2); ejecución mediana 34,4 ms (rango 31,3-38,1). Todas bajo 800 ms, con variabilidad visible. No extrapolar a producción.

## Límites que debes declarar

- El inicio de la prueba quedó registrado como 15:08:26; no se registraron la hora de fin de la Parte 1 ni la hora de fin total. No se deben inventar.
- No se proporcionó un sistema de diseño IAS; se usaron tokens CSS locales y controles HTML nativos. La falta de modo offline es deliberada: no se almacenan ni encolan transferencias financieras.
- No hay pruebas automatizadas de screenshot/visual regression; axe valida el DOM/accesibilidad, no la fidelidad visual ni el render de cada navegador.
- El timeout de sesión solo bloquea la interfaz; no existe expiración server-side para el token demo.
- No se proporcionó un sistema de diseño IAS; se usaron tokens CSS locales. El flujo requiere conexión y no persiste/encola transferencias offline por la política de datos financieros.
- El cliente apunta al contrato `/v1`; no hay negociación ni compatibilidad probada con versiones anteriores o futuras.
- El evaluado reporta pruebas manuales en Chrome, Firefox (Mozilla) y Edge. Las capturas compartidas muestran el formulario y un resultado aplicado, pero no identifican navegador, versión ni casos por navegador.
- No se hizo prueba manual con lector de pantalla/ampliador; axe y cálculo de contraste no la sustituyen.
- Las pruebas HTTP paralelas no equivalen a concurrencia distribuida.
- El máximo de cotizaciones por titular y rate limit están pendientes.
- El commit inicial de backend es amplio; la historia ya publicada no se reescribió para evitar force-push.

## Cambio en vivo

1. Repite el cambio solicitado con tus palabras y aclara el criterio de aceptación.
2. Encuentra primero la regla de dominio y el punto de aplicación en API/cliente.
3. Escribe o adapta una prueba que falle antes del cambio.
4. Implementa el cambio mínimo, ejecuta la prueba y explica impacto, rollback y trade-offs.
5. Si el requisito no define un borde, declara el supuesto antes de codificarlo.
