# Registro de decisiones — DS-FS-20261119-jxjo

Inicio: 15:08:26 · Fin de la Parte 1: no registrado · Fin: no registrado

## Supuestos

| #    | Supuesto                                                                                                                                   | Por qué lo asumí                                                                                                       | Qué cambiaría si es falso                                                                                                 |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| S-01 | El entorno de evaluación es local y Node 22 está disponible.                                                                               | La carpeta no contiene proyecto y el equipo tiene Node 22.                                                             | Cambiar al stack habitual antes de implementar y volver a medir.                                                          |
| S-02 | Los límites mensuales se calculan con el calendario de Colombia (UTC-5).                                                                   | El banco opera en Colombia y los datos están en UTC.                                                                   | Ajustar límites de periodo y pruebas a la zona definida por el negocio.                                                   |
| S-03 | El acumulado de una cuenta exenta suma el monto de todos sus débitos del mes, incluso traslados entre cuentas propias.                     | El enunciado habla de débitos acumulados y la consulta de referencia suma transferencias por origen.                   | Confirmar regla tributaria y modificar consulta/pruebas si esos traslados no consumen cupo.                               |
| S-04 | El origen y destino deben ser cuentas distintas.                                                                                           | El glosario describe transferir hacia “otra cuenta”.                                                                   | Definir resultado contractual si se permiten auto-transferencias.                                                         |
| S-05 | Cada ejecución se vincula a un id aleatorio opaco de cotización, válido por 120 s y mantenido en memoria del servidor.                     | El débito no puede diferir del total que el cliente confirmó y la cotización no debe guardar efectos persistentes.     | Cambiar a almacenamiento temporal distribuido si se ejecuta en varias instancias, conservando el contrato opaco y el TTL. |
| S-06 | Las transferencias sembradas se registran con `gmf = 0` y `total = monto`, aunque la regla del propio código daría GMF en T-4 (≈ $10.276). | El enunciado no da GMF histórico y los saldos iniciales ya son datos dados; el cupo se calcula con montos, no con GMF. | Recalcular el GMF histórico con la regla y ajustar `total_debitado` de la semilla.                                        |

## Decisiones

### D-01 Stack y forma de despliegue

- **Tema:** stack / arquitectura
- **Contexto:** carpeta vacía, límite de 120 minutos y Node 22 disponible.
- **Alternativas consideradas:** React + API separada (ecosistema amplio, más configuración); Node nativo + HTML/CSS/JS en mismo origen (menos dependencias, menos abstracciones); stack personal del evaluado (preferible si se conoce, pero no está indicado).
- **Decisión:** Node 22, módulos ES, HTTP nativo, `node:sqlite` y cliente web nativo en un solo proceso.
- **Por qué:** reduce instalación y permite concentrar el tiempo en reglas de negocio y evidencia.
- **Consecuencias y trade-offs:** arranque rápido y superficie pequeña; `node:sqlite` es experimental en esta versión de Node y la UI no tiene tipos estáticos. SQLite es para la demostración local, no una recomendación de producción del banco.
- **Dónde se ve:** `ARQUITECTURA.md`, `package.json` y código del servidor/cliente.

### D-02 Separación por capas

- **Tema:** arquitectura / mantenibilidad
- **Contexto:** se evalúan servidor, interfaz, reglas financieras y extensión futura.
- **Alternativas consideradas:** lógica mezclada en rutas (menos archivos, más acoplamiento); capas de controlador, caso de uso, dominio y repositorio (más explícitas, algo más de estructura).
- **Decisión:** separar transporte, coordinación de casos de uso, reglas puras de dominio y adaptador de repositorio SQLite; el servicio usa el repositorio para consultas/mutaciones SQL.
- **Por qué:** el cálculo de GMF debe ser probado independientemente y reutilizado por cotización y ejecución.
- **Consecuencias y trade-offs:** reglas más testeables y SQL aislado; es una separación ligera y no incluye clases de entidades/ORM ni puertos formalizados con interfaces de TypeScript.
- **Dónde se ve:** `src/transfer-service.js`, `src/repositories/sqlite-transfer-repository.js`, `src/domain/` y `ARQUITECTURA.md`.

### D-03 Acumulado GMF con resumen diario

- **Tema:** datos / rendimiento
- **Contexto:** GMF exento depende del acumulado mensual; la tabla de referencia tiene 38,2 millones de filas y la consulta v1 transforma la columna de fecha.
- **Alternativas consideradas:** `TO_CHAR` por fila (no aprovecha índice); suma por rango en índice compuesto (sin duplicación, pero costosa con un mes de 200.000 filas); resumen diario actualizado transaccionalmente (lectura pequeña, requiere consistencia/reconciliación).
- **Decisión:** resumir débitos aplicados por cuenta y fecha Colombia mediante trigger dentro de la transacción; consultar el resumen para el mes.
- **Por qué:** el primer benchmark dio p95 1.143,2 ms con 200.000 movimientos y 50 solicitudes simultáneas, sobre el objetivo. Tres corridas el 4-dic-2026 en Node 22.23.5/Windows dieron mediana p95 146,6 ms en cotización (rango 132,5-171,2) y 34,4 ms en ejecución (rango 31,3-38,1).
- **Consecuencias y trade-offs:** el trigger mantiene consistencia atómica; el resumen es estado derivado y requiere reconciliación ante cargas externas o cambios/deletes. Un ledger productivo debe definir backfills y reconciliación.
- **Dónde se ve:** `src/db.js`, `src/transfer-service.js`, `scripts/bench.js` e `INCIDENTE.md`.

### D-04 Cotización confirmable

- **Tema:** seguridad / diseño
- **Contexto:** el débito no puede diferir del total que el cliente confirmó.
- **Alternativas consideradas:** recalcular y cobrar el valor nuevo (simple, viola requisito); enviar únicamente monto/cuentas (fácil de alterar y no vincula cotización); token autocontenido firmado (integridad, pero su contenido base64 deja datos financieros legibles); id aleatorio opaco en memoria del proceso (sin escritura persistente, pero se invalida con reinicio y no se comparte entre instancias).
- **Decisión:** usar id aleatorio opaco con TTL de 120 s y claims en memoria del servidor; revalidar usuario, cuentas, monto y costo vigente dentro de la transacción y rechazar la cotización desactualizada.
- **Por qué:** conserva integridad del total frente a cambios de saldo y operaciones concurrentes.
- **Consecuencias y trade-offs:** no se escribe en SQLite al cotizar; tras reinicio o en otra instancia, el cliente debe solicitar nueva cotización. Un min-heap de expiraciones evita recorrer todas las cotizaciones por request. La tabla de hashes consumidos requiere retención; no se guarda el contenido financiero en el navegador.
- **Dónde se ve:** `src/db.js`, `src/transfer-service.js`; tests de cotización vencida, opaca y desactualizada en `test/transfer-service.test.js`.

### D-05 Idempotencia independiente del request id

- **Tema:** seguridad / concurrencia
- **Contexto:** el canal reintenta a los 3 s usando un nuevo id; la v1 aplicó ambos intentos y generó dobles débitos.
- **Alternativas consideradas:** deduplicar por request id (falla si el retry cambia id); bloquear reintentos en cliente (no protege otros canales); clave idempotente estable y única en base de datos (requiere contrato adicional, protege repetición entre canales).
- **Decisión:** exigir `Idempotency-Key` por intento lógico, reutilizarla al reintentar y guardar resultado único con transferencia en la misma transacción.
- **Por qué:** la identidad del transporte no representa la intención de pago.
- **Consecuencias y trade-offs:** se amplía el contrato propuesto; las claves deben tener alcance, vigencia y política de colisión documentados.
- **Dónde se ve:** API, esquema, `client.test.js` y `http.test.js`; se prueba el reintento con la misma clave y dos peticiones HTTP paralelas. El servicio síncrono en un proceso las serializa, no prueba carreras entre procesos/instancias.

### D-06 Transacción serializable a nivel de cuenta

- **Tema:** datos / concurrencia
- **Contexto:** varios canales pueden debitar la misma cuenta simultáneamente.
- **Alternativas consideradas:** leer saldo antes de transacción (permite sobregiro por carrera); transacción de escritura corta con actualizaciones condicionadas y restricciones (serializa escrituras SQLite, mantiene atomicidad); bloqueo distribuido externo (más complejidad y no necesario para demo local).
- **Decisión:** validar y actualizar ambas cuentas, registrar movimiento y guardar idempotencia en una sola transacción de escritura; abortar si no se actualizan exactamente las cuentas esperadas.
- **Por qué:** no permitir saldo negativo, crédito sin débito ni débito sin registro.
- **Consecuencias y trade-offs:** contención de escritura en SQLite; medir 50 concurrentes y documentar el límite de esta base para producción.
- **Dónde se ve:** `src/transfer-service.js` (ejecución dentro de `BEGIN IMMEDIATE`); tests de saldo obsoleto y HTTP paralelas/rollback en `test/`. El adaptador SQLite síncrono de un proceso no demuestra exclusión distribuida.

### D-07 Datos sensibles y autenticación simulada

- **Tema:** seguridad / privacidad
- **Contexto:** la prueba prohíbe cuentas/documentos completos en logs, URL y errores, y no exige IdP real.
- **Alternativas consideradas:** documento del cliente enviado por formulario (fácil de falsificar y expone PII); identidad simulada por token de desarrollo (acotada y sustituible); integración real OIDC (más realista, fuera de alcance).
- **Decisión:** token de desarrollo mapeado a titular en middleware; nunca tomar identidad del body ni registrar secretos/PII.
- **Por qué:** permite probar autorización sin fingir seguridad de producción ni exponer datos innecesarios.
- **Consecuencias y trade-offs:** el token demo no es identidad segura y está en el JS del cliente; cualquiera que abra la página actúa como Marta. `principal_hash` usa HMAC-SHA-256 con `PRINCIPAL_HASH_SECRET`; la clave local es solo de desarrollo y producción exige definir la variable.
- **Dónde se ve:** `src/transfer-service.js`, cliente y `README.md`.

### D-08 Decisiones de interfaz

- **Tema:** diseño / accesibilidad
- **Contexto:** 23 % de usuarios supera 60 años; 12 % usa lector de pantalla o ampliador; una parte tarda más de 2 minutos.
- **Alternativas consideradas:** pantalla compacta de un paso (menos interacciones, difícil revisar costo); flujo de captura, cotización visible y confirmación explícita (paso adicional, reduce ambigüedad); almacenar/encolar una operación offline (retoma fácil, viola política de datos); usar sistema de diseño institucional (no se entregaron assets/tokens verificables).
- **Decisión:** formulario de dos pasos con etiquetas persistentes, tokens CSS locales, resumen de costo antes de confirmar y errores asociados. Requiere conexión para cotizar/ejecutar; ante offline informa al usuario sin guardar ni encolar datos transaccionales.
- **Por qué:** prioriza claridad, accesibilidad y consentimiento informado.
- **Consecuencias y trade-offs:** no se recupera el formulario tras recarga; la cotización expira y se vuelve a consultar. No se integra un design system IAS no proporcionado. Errores de campo y pistas se asocian con `aria-invalid`/`aria-describedby`; axe valida también el estado de error. Los pares de contraste principales medidos superan 4,5:1 (mínimo 4,78:1). El evaluado reporta pruebas manuales en Chrome, Firefox (Mozilla) y Edge; las capturas compartidas no identifican navegador, versión ni casos por navegador. La revisión manual con lector/ampliador sigue pendiente.
- **Dónde se ve:** HTML/CSS/JS, pruebas de interfaz y revisión automática de accesibilidad.

### D-09 Evidencia de rendimiento

- **Tema:** pruebas / operación
- **Contexto:** p95 requerido ≤800 ms con 50 concurrentes y 200.000 o más movimientos.
- **Alternativas consideradas:** afirmar que está optimizado (sin evidencia); benchmark reproducible con semilla y concurrencia controlada (toma tiempo, ofrece medición verificable); carga externa distribuida (no necesaria para corte local).
- **Decisión:** añadir script reproducible (`scripts/bench.js`) que mide cotización y ejecución con concurrencia 50, y documentar entorno y resultado.
- **Por qué:** el rendimiento es un requisito explícito y la consulta lenta fue causa del incidente.
- **Consecuencias y trade-offs:** el resultado local no representa producción y varía entre corridas; se reportan mediana y rango para evitar presentar una sola cifra como estable. SQLite no demuestra capacidad de producción.
- **Dónde se ve:** script de benchmark y `README.md`.

### D-10 Cotización de un solo uso

- **Tema:** seguridad / datos
- **Contexto:** la ejecución comparaba solo el saldo con el valor cotizado. Si el saldo volvía exactamente a ese valor (por ejemplo, por un abono igual al total), una segunda ejecución con otra clave debitaba de nuevo lo que el cliente confirmó una vez. Esto se reprodujo sobre el código anterior.
- **Alternativas consideradas:** confiar en la comparación de saldo (ya falla con un abono exacto); guardar la cotización en tabla con estado y uso (control explícito, un registro más); añadir columna única a `transferencias` (sin tabla adicional, pero acopla el uso de la cotización a la transferencia y exige migrar bases existentes).
- **Decisión:** tabla `cotizaciones_usadas` con clave primaria por hash SHA-256 del token; se verifica e inserta dentro de la misma transacción del débito. Una segunda ejecución responde 409 `COTIZACION_YA_USADA`.
- **Por qué:** el débito no puede repetirse con la misma confirmación; la tabla nueva no necesita migración porque se crea con `CREATE TABLE IF NOT EXISTS`.
- **Consecuencias y trade-offs:** la tabla crece con cada ejecución y no se purga; el hash evita guardar el token completo. La reejecución con la misma clave sigue devolviendo el resultado anterior porque esa comprobación ocurre antes.
- **Dónde se ve:** `src/db.js`, `src/transfer-service.js`, prueba «una cotización no se puede ejecutar dos veces…» en `test/transfer-service.test.js`.

### D-11 Aviso de inactividad y protección de confirmación pendiente

- **Tema:** diseño / accesibilidad
- **Contexto:** la política del banco exige cerrar la sesión transaccional tras 120 s sin actividad. El estudio de uso dice que la mediana de los mayores de 60 es 3 min 10 s y que el 31 % tarda más de 2 min.
- **Alternativas consideradas:** cierre sin aviso (cumple la política literal, falla WCAG 2.2.1 y expulsa a la mayoría del público objetivo); aviso antes del cierre con opción de seguir (cumple 2.2.1 y la política); desactivar el cierre (incumple la política).
- **Decisión:** mantener los 120 s, avisar 30 s antes con opción accesible para continuar y bloquear al vencer. Si el resultado de una confirmación quedó incierto, conservar clave/cuerpo en memoria y advertir revisar movimientos antes de volver a transferir.
- **Por qué:** la política es del banco; la implementación actual no es suficiente para WCAG 2.2.1 AA ni para el público descrito.
- **Consecuencias y trade-offs:** al expirar no se persiste información ni se reintenta automáticamente; el usuario debe verificar movimientos. El temporizador solo bloquea el cliente del prototipo; no existe sesión server-side que expire. Producción debe revocar/expirar token y sesión en servidor.
- **Dónde se ve:** `public/app.js` (`expireSession`, temporizador) y `public/index.html`.

### D-12 Herramientas y modelos de IA

- **Tema:** proceso
- **Contexto:** el enunciado permite asistentes de IA, pero exige sustentación individual sin asistencia.
- **Alternativas consideradas:** no usar asistencia; usar modelos para apoyo de implementación; complementar con revisión externa. La asistencia acelera exploración, pero puede introducir errores y no sustituye comprensión.
- **Decisión:** el evaluado reporta Claude y Fusion como modelos usados. La auditoría compartida por el evaluado indica que Claude Code también realizó ediciones puntuales en servicio, base de datos, pruebas, HTML y documentación, además de revisión.
- **Por qué:** el apoyo se contrastó con pruebas automatizadas; las decisiones técnicas y el código deben poder explicarse y defenderse personalmente.
- **Consecuencias y trade-offs:** versiones, selector y asignación exacta de cambios por herramienta no quedaron registrados ni pueden verificarse desde Git; el evaluado debe validar personalmente todo lo entregado. No se incluyen conversaciones de IA.
- **Dónde se ve:** artefactos y pruebas del repositorio; la participación de Claude Code se registra según la auditoría aportada por el evaluado, no como autoría línea por línea.

### D-13 Extensiones al contrato de API propuesto

- **Tema:** diseño / seguridad / integración
- **Contexto:** el contrato inicial no incluye un identificador de cotización en la ejecución ni una clave idempotente; tampoco define errores para falta de autenticación, cotización vencida o conflicto de clave.
- **Alternativas consideradas:** respetar el contrato literalmente y recalcular al ejecutar (no garantiza que el total debitado sea el confirmado); deduplicar solo por request id (el canal cambia ese id en el retry); ampliar el contrato con cotización vinculada, clave idempotente estable y errores explícitos.
- **Decisión:** la cotización devuelve `cotizacionId` opaco y `expiraEn`; ejecución requiere `cotizacionId` y el encabezado `Idempotency-Key`. Se añade `401 NO_AUTORIZADO` cuando falta identidad y `409` para cotización vencida/desactualizada, clave reutilizada con otra huella o cotización ya consumida. Se conservan `403 CUENTA_NO_AUTORIZADA`, `404`, `422` y la forma de error `{ codigo, mensaje }` del enunciado.
- **Por qué:** `cotizacionId` vincula la confirmación al monto/GMF mostrado; `Idempotency-Key` identifica la intención a través de reintentos aunque cambie el request id. `401` distingue falta de autenticación de un principal autenticado sin acceso (`403`); `409` expresa conflicto con el estado/cotización.
- **Consecuencias y trade-offs:** el cliente debe enviar los campos/cabeceras nuevos y manejar errores adicionales; `401/409` son extensiones incompatibles con un cliente que implemente solo el contrato inicial. La UI está fijada a `/v1`: no hay negociación ni matriz de compatibilidad hacia atrás/adelante. La cotización es efímera en memoria y se pierde al reiniciar o cambiar de instancia.
- **Dónde se ve:** `src/server.js`, `src/transfer-service.js`, `public/app.js` y `test/http.test.js`.

### D-14 Calidad y verificación continua

- **Tema:** pruebas / proceso
- **Contexto:** la entrega exige pruebas con un solo comando; el proyecto no tenía linter, formateador ni integración continua.
- **Alternativas consideradas:** revisión manual únicamente (rápida pero inconsistente); ESLint/Prettier y workflow CI con checks repetibles (requiere configuración); snapshots visuales con Playwright (mayor cobertura, pero no se logró un runner de navegador funcional en el entorno).
- **Decisión:** agregar `npm run lint`, `npm run format:check` y GitHub Actions para `npm test`, lint, formato y axe. No añadir snapshots visuales sin un runner validado.
- **Por qué:** fija gates repetibles por PR/push y evita afirmar cobertura visual que no se ejecutó.
- **Consecuencias y trade-offs:** CI verifica reglas, pruebas DOM/HTTP y axe; no demuestra layout visual real, lector de pantalla ni compatibilidad end-to-end entre navegadores.
- **Dónde se ve:** `eslint.config.js`, `.prettierrc.json`, `package.json` y `.github/workflows/ci.yml`.

### D-14 Calidad y verificación continua

- **Tema:** pruebas / proceso
- **Contexto:** la entrega exige pruebas con un solo comando y cambios pequeños verificables; no existían linter, formateador ni CI.
- **Alternativas consideradas:** revisión manual únicamente (rápida pero inconsistente); ESLint/Prettier y workflow CI con checks repetibles (requiere configuración y disciplina al guardar); pruebas de screenshot con Playwright (mayor cobertura visual, pero los navegadores no quedaron operativos en este entorno).
- **Decisión:** agregar `npm run lint`, `npm run format:check` y GitHub Actions para `npm test`, lint, formato y axe. No añadir visual regression snapshot sin un runner de navegador que funcione.
- **Por qué:** convierte los gates locales en verificaciones repetibles por PR/main y evita reportar falsos resultados visuales.
- **Consecuencias y trade-offs:** CI verifica unit/integration/a11y automatizada, no compatibilidad real de Chrome/Edge/Firefox ni interacción de lector de pantalla. El benchmark no forma parte del workflow por duración/variabilidad.
- **Dónde se ve:** `eslint.config.js`, `.prettierrc.json`, `package.json` y `.github/workflows/ci.yml`.

### D-14 Calidad y verificación continua

- **Tema:** pruebas / proceso
- **Contexto:** la entrega exige pruebas con un solo comando; no existían linter, formateador ni CI.
- **Alternativas consideradas:** revisión manual únicamente (rápida pero inconsistente); ESLint/Prettier y workflow CI con checks repetibles (requiere configuración); snapshots visuales con Playwright (mayor cobertura, pero no se logró un runner de navegador funcional en el entorno).
- **Decisión:** agregar `npm run lint`, `npm run format:check` y GitHub Actions para `npm test`, lint, formato y axe. No añadir snapshots visuales sin un runner validado.
- **Por qué:** fija gates de calidad repetibles en cada push/PR y evita afirmar cobertura visual que no se ejecutó.
- **Consecuencias y trade-offs:** CI verifica reglas, tests DOM/HTTP y axe; no demuestra layout visual real, lector de pantalla ni compatibilidad navegador end-to-end.
- **Dónde se ve:** `eslint.config.js`, `.prettierrc.json`, `package.json` y `.github/workflows/ci.yml`.

## Lo que dejé fuera y por qué

- Proveedor real de identidad, despliegue cloud y acceso a sistemas bancarios: expresamente fuera del reto.
- Microservicios, cola, caché distribuida y agregados materializados genéricos: elevan complejidad sin ser necesarios para demostrar el corte; reconsiderar con mediciones de producción. La única excepción es el resumen diario por cuenta de D-03.
- Persistencia de formulario en navegador: prohibida por la política del banco.
- Flujo de reversión financiera: no descrito por el contrato; registrar como evolución, no inventar comportamiento.
- No se reescribió el commit inicial de backend, aunque agrupa varias piezas: la rama `main` ya estaba publicada. Se agregaron commits correctivos pequeños posteriores en vez de forzar una reescritura del historial remoto.

## Si tuviera más tiempo

Implementar un máximo configurable de cotizaciones activas por titular y rate limit por principal; probar ráfagas y memoria acotada. Probar con PostgreSQL y carga distribuida, fortalecer control de sesión/CSRF/CSP según el despliegue, confirmar reglas tributarias de borde con negocio, ampliar pruebas multicanal y realizar pruebas manuales con lector de pantalla y ampliador.
