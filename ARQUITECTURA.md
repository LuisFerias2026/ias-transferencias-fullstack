# Arquitectura propuesta

## Objetivo y límites

Construir un único corte vertical full-stack para cotizar y ejecutar transferencias entre cuentas del banco, mostrar la confirmación al cliente y dejar evidencia verificable de reglas, seguridad, rendimiento y decisiones. La solución es local y demostrativa; no incluye despliegue cloud ni un proveedor real de identidad.

## Stack y forma de despliegue

- Node.js 22, módulos ES y JavaScript.
- Servidor HTTP con módulos nativos de Node para reducir dependencias y mantener una sola ejecución.
- SQLite mediante `node:sqlite`; la API y la interfaz se sirven desde el mismo origen.
- Interfaz HTML, CSS y JavaScript accesible, sin framework para este formulario acotado.
- Pruebas con `node:test`; pruebas HTTP de integración y verificaciones automatizadas de interfaz/accesibilidad según las dependencias disponibles.

La selección se basa en que la carpeta no trae proyecto previo y el entorno tiene Node 22 con SQLite integrado. Si este no es el stack habitual del evaluado, debe sustituirse antes de avanzar, registrando la decisión en `DECISIONES.md`.

## Componentes y dependencias

```text
Navegador
  ├─ formulario accesible, validación y temporizador de inactividad
  └─ cliente HTTP: cotización -> confirmación -> resultado
            │ mismo origen; no persiste datos transaccionales
            ▼
Servidor HTTP
  ├─ middleware: autenticación simulada, validación, no-cache y errores seguros
  ├─ API: POST /v1/transferencias/cotizacion
  │       POST /v1/transferencias
  ├─ servicios de aplicación: cotizar y ejecutar
  ├─ dominio: GMF y validación de datos
  ├─ puerto/repositorio de transferencias
  └─ adaptador SQLite: sentencias preparadas y persistencia
            │ transacción atómica en el servicio de aplicación
            ▼
SQLite (WAL) + scripts de esquema, datos de ejemplo y carga de rendimiento
```

El flujo es navegador -> servidor HTTP -> servicio de aplicación -> reglas de dominio y repositorio -> SQLite. `gmf.js` y `validation.js` mantienen reglas puras; `transfer-service.js` coordina casos de uso/transacciones, y `repositories/sqlite-transfer-repository.js` concentra consultas y mutaciones SQL. Es una separación ligera inspirada en puertos/adaptadores, no un framework hexagonal completo.

## Modelo de datos

- `cuentas`: número (11 dígitos), tipo, titular, tipo y número de documento, saldo entero, estado y bandera de exención.
- `transferencias`: id, cuentas origen/destino, monto, GMF, total debitado, descripción, fecha UTC/Colombia, estado y clave idempotente.
- `debitos_diarios`: resumen por cuenta y fecha Colombia, actualizado por trigger en la misma transacción de cada movimiento aplicado.
- `cotizaciones_usadas`: hash de cada cotización consumida, con clave primaria para impedir su reutilización.
- Cuenta y Transferencia se representan como tablas/filas relacionales y DTOs; no hay clases de entidad ni ORM en este corte.
- Índice para movimientos por origen y fecha (`cuenta_origen`, `fecha_hora`); índice único para clave idempotente.
- Los datos de prueba se cargan con script repetible. La generación de 200.000 o más movimientos de rendimiento se mantiene separada de la semilla funcional.

Montos se almacenan como enteros en pesos. El acumulado mensual consulta el resumen diario por fecha Colombia; el resumen se actualiza atómicamente a partir de cada transferencia aplicada.

## Flujos

### Cotización

1. Resolver el titular autenticado desde una identidad simulada; nunca aceptar el titular desde el cuerpo.
2. Validar formato, monto, cuentas distintas, existencia, autorización y estado operativo.
3. Determinar GMF con reglas de dominio y consultar acumulado mensual por rango indexable.
4. Verificar saldo para monto + GMF.
5. Devolver totales, saldo proyectado, titular abreviado y cuenta enmascarada; generar un id aleatorio opaco de corta vigencia y guardar sus datos solo en el servidor.

La cotización no modifica saldos ni escribe en SQLite; mantiene sus claims temporalmente en memoria del proceso. Las expiraciones se limpian con un min-heap: cada nueva cotización cuesta O(log n), y retirar expiradas cuesta O(log n) por elemento retirado, no se recorre el mapa completo en el hot path. La ejecución debe comprobar que la cotización presentada corresponde al usuario, a las cuentas y al monto confirmados, y que sigue vigente. Si una operación concurrente cambia el GMF o el saldo, se rechaza como cotización vencida/desactualizada y se solicita cotizar de nuevo: nunca se debita un total distinto al confirmado.

### Ejecución

1. Recibir clave idempotente estable, igual en el reintento aunque cambie el id de transporte.
2. Abrir transacción de escritura; buscar resultado previo por clave idempotente.
3. Validar cotización y reglas con estado actual bajo exclusión de escritura.
4. Verificar que la cotización no haya sido consumida y marcarla como usada dentro de la transacción.
5. Debitar origen, acreditar destino y guardar transferencia/resultado en la misma transacción.
6. Confirmar y devolver el resultado guardado. Cualquier fallo revierte todos los cambios.

La clave idempotente tiene restricción única en base de datos. Una repetición devuelve el mismo resultado sin ejecutar otro débito. Un `req` de observabilidad no sustituye esta clave.

## Reglas financieras

- Traslado entre cuentas con el mismo documento: GMF cero.
- Cuenta exenta elegible: persona natural, cuenta de ahorros marcada exenta. El cupo mensual es `350 * 52.374 = 18.330.900` pesos.
- Para movimientos gravables desde esa cuenta, calcular la parte que excede el cupo con el acumulado mensual anterior; aplicar 0,4 % y redondeo comercial al peso. Los movimientos se cuentan por monto transferido, no por GMF.
- Cuenta no exenta: GMF del 0,4 % sobre el monto transferido, redondeado al peso.
- GMF se calcula sobre el monto, el total debitado es monto + GMF y el destino recibe solo el monto.
- El cálculo de periodo usa el calendario colombiano. El tratamiento de traslados entre cuentas propias dentro del acumulado de 350 UVT se registra como supuesto verificable, dado que el enunciado no lo especifica inequívocamente.

## Seguridad, privacidad y accesibilidad

- Autenticación simulada por token de desarrollo asociado a un titular; `principal_hash` usa HMAC-SHA-256 con `PRINCIPAL_HASH_SECRET`. En producción la clave debe inyectarse desde un gestor seguro y se integraría OIDC/OAuth corporativo, validando emisor, audiencia, firma, expiración y scopes.
- Nunca registrar documento, cuenta completa, token, cotización ni cuerpo sensible; errores externos usan códigos/mensajes seguros.
- Enmascarar cuentas en la UI salvo durante digitación. Respuestas sin datos personales innecesarios.
- No escribir datos de transferencia en `localStorage`, `sessionStorage`, URL, service worker ni caché HTTP. Configurar `Cache-Control: no-store`.
- Los claims de cotización viven en memoria por hasta 120 s; el cliente debe volver a cotizar después de reinicio o si la ejecución llega a otra instancia.
- Formularios con etiquetas, foco visible, errores asociados al campo, región viva, operación completa por teclado y contraste/tamaño legible.
- No se proporcionó un sistema de diseño IAS ni sus tokens/assets; la interfaz define variables CSS locales y usa controles HTML nativos, por lo que no afirma conformidad con un sistema institucional.
- Las transferencias requieren conexión al servidor. En offline se muestra un error claro; no se almacena ni encola información financiera porque la política prohíbe persistirla en el navegador.
- El cliente consume solo el contrato `/v1`; no hay negociación de versiones ni compatibilidad probada con versiones anteriores o futuras.
- Inactividad transaccional de 120 segundos: el prototipo solo simula el aviso a los 90 segundos y bloqueo en el cliente; el bearer de demostración no es una sesión que el servidor pueda revocar. En producción, el IdP/API deben expirar o revocar sesión/token también en servidor. Si una ejecución pudo aplicarse pero no llegó respuesta, conservar su clave idempotente en memoria y pedir al usuario que consulte movimientos antes de intentar otra.

## Rendimiento y concurrencia

- Índices alineados con filtros y rangos de fecha; consultas preparadas; nada de `TO_CHAR(fecha_hora, ...)` en filtros.
- Resumen diario para evitar sumar cientos de miles de movimientos en cada cotización, actualizado dentro de la transacción financiera.
- Transacción corta y atómica; no hacer llamadas externas dentro de ella.
- Medir p95 en cotización/ejecución con 50 clientes concurrentes y al menos 200.000 movimientos.
- El 4 de diciembre de 2026, en Node 22.23.5/Windows, tres corridas con 200.000 movimientos, 50 concurrentes y 250 solicitudes por endpoint dieron p95 cotización 132,5-171,2 ms (mediana 146,6 ms) y ejecución 31,3-38,1 ms (mediana 34,4 ms). Todas quedaron bajo 800 ms; la dispersión depende del equipo/carga. SQLite demuestra el corte, no capacidad final para 650.000 inserciones diarias.

## Pruebas y entregables

- Unitarias de límites, estados, autorización, traslado mismo titular, exención, cruce de cupo, redondeo y saldo.
- Integración HTTP/SQLite: cotizar, ejecutar, rechazo, atomicidad e idempotencia. Dos peticiones `fetch` paralelas pasan por un servicio síncrono en un proceso y no prueban carreras entre procesos/instancias; producción requiere prueba multiconexión contra DB compartida.
- Cliente: flujo de cotización/confirmación y error del servidor; revisión automatizada de accesibilidad.
- Rendimiento reproducible y un único comando documentado para ejecutar la suite.
- Documentación obligatoria: `README.md`, `DECISIONES.md`, `INCIDENTE.md`, `RIESGOS.md`, `GUIA-EXTENSION.md`; este documento complementa el mapa técnico.

## No objetivos

Autenticación real, despliegue cloud, proveedores bancarios, microservicios, colas, alta fidelidad visual y entidades/endpoints adicionales no solicitados.
