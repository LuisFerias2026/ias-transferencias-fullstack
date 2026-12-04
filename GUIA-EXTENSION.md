# Guía de extensión: tope diario por cliente

## Objetivo y contrato funcional

Agregar un límite configurable de **$30.000.000 por cliente por día**, aplicado en API y mostrado en la interfaz. Propuesta para mantener el corte coherente:

- El límite suma el monto transferido, no GMF, entre todas las cuentas y canales del cliente.
- El día se interpreta en calendario Colombia (UTC-5).
- Una transferencia que excede el saldo diario disponible se rechaza completa; no se permite débito parcial.
- La API es autoritativa. La validación de interfaz solo anticipa el resultado.
- Idempotencia se comprueba antes de volver a consumir cupo: un retry de la misma intención no cuenta dos veces.

Estos puntos deben confirmarse o registrarse como supuestos antes de cambiar el comportamiento.

## Diseño

1. En `src/db.js`, crea una migración `schema_meta` versión 2 que añade `cliente_id` a `cuentas` y `transferencias`, y una tabla `debitos_clientes_diarios(cliente_id, fecha_colombia, monto_total)` con clave primaria compuesta. No reutilices `documento` como id de agrupación ni lo registres.
2. Deriva `cliente_id` desde el principal autenticado en `authenticate` de `src/transfer-service.js`. Define el override configurable por cliente en la tabla de límites o configuración del servidor; el valor enviado por navegador nunca es autoritativo.
3. En la migración de `src/db.js`, crea índice `(cliente_id, fecha_colombia)` y un trigger de transferencia aplicada que actualice `debitos_clientes_diarios` en la misma transacción. Haz backfill desde `transferencias` y documenta reconciliación.
4. Añade la regla pura en `src/domain/daily-limit.js`; `src/transfer-service.js` coordina el caso de uso y `src/repositories/sqlite-transfer-repository.js` consulta el acumulado por id interno y fecha Colombia.
5. Valida el límite en `quoteTransfer` y vuelve a validarlo en `executeTransfer` dentro de `BEGIN IMMEDIATE`, antes del débito. La clave idempotente debe resolverse primero; una repetición no vuelve a consumir cupo.
6. Extiende la respuesta de `quoteTransfer` con límite, acumulado y disponible diario; presenta esos valores en `public/app.js` y `public/index.html`, sin persistencia de navegador.
7. Añade pruebas a `test/daily-limit.test.js`, `test/transfer-service.test.js`, `test/http.test.js` y `test/client.test.js`. Extiende `scripts/bench.js` para medir la consulta/resumen con 200.000 filas.
8. Actualiza `README.md`, `ARQUITECTURA.md`, `DECISIONES.md`, `RIESGOS.md` y esta guía. Prueba migración desde esquema versión 1 y desde una base con datos existentes.

## Secuencia de trabajo para quien implementa

1. Actualizar modelo y migración sin perder transferencias existentes; decidir cómo asignar `cliente_id` a los datos históricos.
2. Añadir repositorio/consulta indexada del acumulado diario con límites de zona horaria.
3. Añadir regla de dominio pura que reciba acumulado, límite y monto.
4. Integrar la regla en cotización y ejecución. La ejecución debe hacer la verificación bajo la misma transacción que registra el movimiento.
5. Extender respuesta del endpoint, tipos/validación del cliente y resumen de confirmación.
6. Actualizar `README.md`, `DECISIONES.md` y contrato de errores si se agrega un código de exceso del límite.

## Pruebas necesarias

- Acumulado cero, justo bajo el límite, exactamente en el límite y un peso por encima.
- Una transferencia que cruza el límite se rechaza completa.
- Dos cuentas del mismo titular comparten cupo; dos clientes distintos no.
- La frontera de día se calcula en Colombia, no por fecha UTC.
- Cambiar la configuración cambia la regla sin modificar código del cliente.
- Dos solicitudes concurrentes que individualmente caben pero juntas exceden el tope: como máximo una se aplica.
- Retry con la misma clave idempotente devuelve el mismo resultado y no vuelve a sumar.
- La UI muestra disponible y error de servidor sin filtrar documento/cuenta.

## Revisión antes de cerrar

- Índice usado confirmado con `EXPLAIN QUERY PLAN`.
- Tests del servidor y cliente pasan en el comando único del README.
- Benchmark reejecutado; comparar p95 con el requisito de 800 ms.
- Accesibilidad automatizada y recorrido por teclado reejecutados.
- Decisiones, migración, rollback y limitaciones quedan explicados para la sustentación.
