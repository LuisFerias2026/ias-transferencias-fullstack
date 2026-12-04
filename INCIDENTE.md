# Incidente v1 — dobles débitos del 30 de octubre

## Resumen

El incidente combina degradación de latencia en el servidor/base de datos con un reintento no idempotente en los canales. Un primer POST podía aplicar el débito y tardar más que los 3 segundos del cliente; el cliente descartaba la respuesta y enviaba otra solicitud con un `req` nuevo. Como el servidor trataba esa repetición como una nueva intención, aplicaba un segundo débito.

## Evidencia cronológica

Las marcas del registro están en UTC; la franja local del reclamo se interpreta en Colombia (UTC-5).

| Evidencia                                                                                           | Lectura                                                                                                         |
| --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| 16:30Z (11:30 COT): p95 1.180 ms, 2.950 transferencias/min, pool 31/50                              | Coincide con inicio de la franja de nómina y la latencia ya supera el timeout del canal en algunas solicitudes. |
| 17:00Z (12:00 COT): p95 3.870 ms, 3.720/min, pool 50/50                                             | Saturación del pool junto con degradación severa.                                                               |
| `a1c9`: POST 17:02:11.209Z; timeout a 17:02:14.209Z                                                 | El navegador reintenta justo al superar 3 s.                                                                    |
| `a1c9`: GMF tarda 2.376 ms; transferencia T-90311 aplicada; respuesta 201 descartada por el cliente | El timeout no canceló ni revirtió la operación del servidor.                                                    |
| `b77e`: mismo origen, destino y monto; GMF tarda 2.606 ms; T-90318 aplicada                         | Segundo `req` generó una segunda transferencia. Ambas respuestas contienen GMF $1.800 y total $451.800.         |
| `e912`/`f03b`: segundo par de requests; ambos terminan aplicados con monto y total iguales          | Repetición del patrón en otro caso.                                                                             |
| 20:30Z (15:30 COT): 214 reclamos por doble débito en web y app                                      | Confirma impacto multicanal, aunque el extracto no permite atribuir los 214 casos a una sola sesión.            |

La consulta indicada en el enunciado filtra con `TO_CHAR(fecha_hora, 'YYYY-MM')`, mientras la tabla de 38,2 millones de filas solo tiene índice de clave primaria. Transformar la columna de fecha dificulta usar un índice B-tree de fecha; la suma mensual se vuelve costosa. Hay una advertencia de consulta de 2.371 ms, espera de pool y crecimiento del p95. La franja de nómina multiplica por nueve las transferencias por minuto. Además, `validacion.rechazada req=c310 documento_titular=1036554210` muestra que la v1 escribió un documento completo en logs, un riesgo de privacidad separado del doble débito.

## Causa raíz y capas

1. **Persistencia/rendimiento:** cálculo del acumulado de GMF con un filtro mensual no indexable sobre una tabla grande; la consulta lenta prolonga ocupación de conexiones.
2. **API/consistencia:** la ejecución tiene efectos financieros, pero no deduplica una intención repetida. El id de request solo correlaciona un transporte y cambia en el retry.
3. **Cliente/canal:** el timeout de 3 s y el reintento automático son razonables para recuperar una respuesta perdida, pero no son seguros si el servidor no ofrece idempotencia. Descartar la respuesta no equivale a cancelar la operación.

La causa inmediata del doble débito es aceptar dos solicitudes como operaciones distintas. La lentitud explica por qué el canal reintenta, no es por sí sola suficiente para producir el doble débito.

## Hipótesis descartadas

- **Despliegue de textos del comprobante:** precede al incidente, pero el extracto no muestra relación causal ni cambio en la ejecución financiera.
- **Cuenta bloqueada:** `c310` es rechazada por `CUENTA_BLOQUEADA`; es una validación correcta y no explica los pares exitosos.
- **Error en el cálculo del GMF:** ambas ejecuciones duplicadas calculan el mismo GMF esperado. Puede haber otros riesgos tributarios, pero no causa el doble débito observado.
- **Tráfico de nómina como causa única:** eleva carga y latencia, pero solo se vuelve doble débito por la falta de deduplicación.

## Hallazgo adicional (no es causa del doble débito)

- La línea `validacion.rechazada req=c310 documento_titular=1036554210` escribe el documento completo en el registro de la v1. Es una exposición de datos personales en logs, independiente del doble débito; el corte no registra cuerpos ni datos del titular.

## Prevención en el corte

- Consultar un resumen diario por cuenta y fecha Colombia, actualizado atómicamente al insertar el movimiento; conservar índices de soporte y evitar funciones sobre la fecha.
- Usar clave de idempotencia estable para la intención de pago y guardarla con restricción única en la misma transacción de la transferencia.
- En el cliente, conservar la misma clave al reintentar; un nuevo id de transporte no crea una nueva operación.
- Aplicar débito, crédito, registro y resultado idempotente en una única transacción corta.
- Marcar la cotización consumida en la transacción para impedir que se use de nuevo con otra clave de idempotencia.
- Vincular ejecución con la cotización confirmada; si el total ya no es válido, requerir nueva confirmación.

## Verificación

- Simular que la operación se aplica pero se pierde la respuesta; reenviar con el mismo `Idempotency-Key` y comprobar que retorna el mismo id y solo hay un débito/crédito.
- Lanzar dos ejecuciones concurrentes con la misma clave; verificar una transferencia y un resultado común.
- Forzar error entre débito y crédito y comprobar rollback integral.
- Cargar 200.000 o más movimientos, ejecutar 50 clientes concurrentes y reportar p95, pool/esperas disponibles y plan de consulta.
- El extracto de 30 líneas sustenta el mecanismo, pero no permite afirmar una causalidad individual para los 214 reclamos sin trazas completas.
