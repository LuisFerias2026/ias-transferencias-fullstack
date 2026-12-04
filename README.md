# Transferencias entre cuentas — IAS Software

Corte vertical demostrativo para cotizar y ejecutar transferencias entre cuentas del mismo banco, con cálculo de GMF, protección frente a reintentos, interfaz accesible y análisis del incidente de la v1.

## Requisitos y ejecución

- Node.js 22.5 o superior.
- `npm install` instala las herramientas de pruebas.
- `npm run seed` crea `data/ias.sqlite` y carga las cuentas/transferencias de ejemplo.
- `npm start` inicia en `http://localhost:3000`.
- Token de desarrollo: `demo-marta`; las demás identidades de prueba están definidas en `src/transfer-service.js`. No es autenticación de producción.
- `npm test` ejecuta todas las pruebas unitarias, HTTP e interfaz.
- `npm run a11y` ejecuta axe-core contra el formulario (WCAG 2.0/2.1/2.2 A y AA).
- `npm run bench` genera 200.000 movimientos y mide 250 solicitudes por endpoint en lotes de 50 concurrentes.

La base de datos se crea en `data/ias.sqlite`; se cambia con `DB_PATH`. Cotizar no escribe en SQLite: el id opaco y sus claims viven en memoria del proceso durante 120 s; el min-heap limpia expiraciones sin recorrer el mapa entero. Tras reinicio o cambio de instancia, solicita otra cotización.

### Integración real de autenticación (no implementada)

La identidad se resuelve en `authenticate()` (`src/transfer-service.js`) a partir de `Authorization: Bearer`. En producción, sustituirlo por validación OIDC/OAuth (firma, emisor, audiencia, expiración y scopes) y resolver el `sub` a un id interno de cliente; nunca confiar en identidad enviada en el cuerpo. `principal_hash` usa HMAC-SHA-256; producción requiere `PRINCIPAL_HASH_SECRET` aleatoria y gestionada fuera del repositorio. El token `demo-marta` está en el JavaScript del cliente, así que cualquiera que abra la página actúa como esa titular.

## Alcance funcional

- `POST /v1/transferencias/cotizacion`: calcula GMF, total y saldo proyectado sin efectos financieros ni escrituras SQLite.
- `POST /v1/transferencias`: aplica el débito/crédito y registra la transferencia de forma atómica e idempotente.
- Formulario web de origen, destino, monto y descripción, con cotización y confirmación explícitas.
- Semilla de cuentas y transferencias del enunciado; identidad simulada para desarrollo.

## Arquitectura

Node.js 22, HTTP nativo, SQLite (`node:sqlite`) y HTML/CSS/JavaScript en un solo origen. El servidor separa transporte, servicios de aplicación y reglas de dominio puras (`src/domain/gmf.js`, `src/domain/validation.js`). El servicio todavía contiene las consultas SQL preparadas; no hay una capa de repositorios separada. La cotización se vincula a la ejecución para evitar debitar un valor distinto del confirmado. Ver [ARQUITECTURA.md](ARQUITECTURA.md) para flujos, seguridad, datos y límites.

## Reglas relevantes

- Montos enteros entre $1.000 y $20.000.000; descripción opcional de hasta 40 caracteres.
- GMF de 0,4 % con redondeo al peso; traslado al mismo titular exento.
- En cuenta exenta elegible, cupo mensual de 350 UVT = $18.330.900; se grava la porción que excede el cupo.
- Solo cuentas activas operan; se requiere autorización del titular y saldo para monto más GMF.
- Cálculo mensual con calendario de Colombia (UTC-5); montos se persisten en pesos enteros.

`npm test` es el comando único de pruebas automatizadas. Axe reportó cero violaciones en 21 reglas. Los pares de contraste principales se calcularon manualmente y pasan AA, con mínimo 4,78:1; JSDOM advierte que no implementa canvas, y la revisión manual con lector de pantalla sigue pendiente.

Benchmark 4-dic-2026, Node 22.23.5/Windows: tres corridas con 200.000 movimientos, 50 concurrentes y 250 solicitudes por endpoint. p95 cotización mediana 370,4 ms (rango 146,3-370,9); ejecución mediana 97,1 ms (rango 41,8-106,1). Todas cumplen 800 ms. Antes del resumen diario, cotización dio p95 1.143,2 ms. Resultados locales variables, no garantía de producción.

## Documentación de evaluación

- [DECISIONES.md](DECISIONES.md): supuestos, alternativas, trade-offs y registro obligatorio de tiempos.
- [INCIDENTE.md](INCIDENTE.md): análisis del doble débito de la v1.
- [RIESGOS.md](RIESGOS.md): probabilidad, impacto, mitigación y verificación.
- [GUIA-EXTENSION.md](GUIA-EXTENSION.md): pasos para agregar el tope diario por cliente en ambas capas.
- [SUSTENTACION.md](SUSTENTACION.md): estructura de 30 minutos, decisiones críticas y límites del corte.

## Limitaciones

La autenticación simulada, Node `node:sqlite` y la base local sirven para la prueba, no equivalen a una recomendación de producción bancaria. El benchmark local debe incluir su entorno y no extrapolarse a los volúmenes de producción. Chrome 158, Edge 158 y Firefox 153 están instalados, pero no se completó una matriz de ejecución en esos navegadores: las pruebas headless no devolvieron DOM/captura y el navegador integrado bloqueó localhost. La revisión manual con lector de pantalla/ampliador también sigue pendiente.