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
- `npm run lint` ejecuta ESLint.
- `npm run format:check` verifica formato con Prettier; `npm run format` lo aplica.
- `.github/workflows/ci.yml` está configurado para correr tests, lint, formato y axe en push/PR a `main`. GitHub informó que hosted runners están deshabilitados para este repositorio; el job falló antes de ejecutar steps. Un administrador debe habilitarlos o registrar un runner self-hosted.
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

Node.js 22, HTTP nativo, SQLite (`node:sqlite`) y HTML/CSS/JavaScript en un solo origen. El servicio de aplicación coordina reglas y transacción; `src/repositories/sqlite-transfer-repository.js` contiene el SQL preparado. Cuenta/Transferencia son tablas y filas, sin entidades ORM. Ver [ARQUITECTURA.md](ARQUITECTURA.md) para flujos, seguridad, datos y límites.

## Reglas relevantes

- Montos enteros entre $1.000 y $20.000.000; descripción opcional de hasta 40 caracteres.
- GMF de 0,4 % con redondeo al peso; traslado al mismo titular exento.
- En cuenta exenta elegible, cupo mensual de 350 UVT = $18.330.900; se grava la porción que excede el cupo.
- Solo cuentas activas operan; se requiere autorización del titular y saldo para monto más GMF.
- Cálculo mensual con calendario de Colombia (UTC-5); montos se persisten en pesos enteros.

`npm test` es el comando único de pruebas automatizadas. Axe reportó cero violaciones en 21 reglas. Los pares de contraste principales se calcularon manualmente y pasan AA, con mínimo 4,78:1; JSDOM advierte que no implementa canvas, y la revisión manual con lector de pantalla sigue pendiente. No hay tests automatizados de screenshot/visual regression.

Benchmark 4-dic-2026, Node 22.23.5/Windows: tres corridas con 200.000 movimientos, 50 concurrentes y 250 solicitudes por endpoint. p95 cotización mediana 147,8 ms (rango 145,8-160,8); ejecución mediana 38,9 ms (rango 37,3-44,8). Todas cumplen 800 ms. Antes del resumen diario, cotización dio p95 1.143,2 ms. Resultados locales variables, no garantía de producción.

## Documentación de evaluación

- [DECISIONES.md](DECISIONES.md): supuestos, alternativas, trade-offs y registro obligatorio de tiempos.
- [INCIDENTE.md](INCIDENTE.md): análisis del doble débito de la v1.
- [RIESGOS.md](RIESGOS.md): probabilidad, impacto, mitigación y verificación.
- [GUIA-EXTENSION.md](GUIA-EXTENSION.md): pasos para agregar el tope diario por cliente en ambas capas.
- [SUSTENTACION.md](SUSTENTACION.md): estructura de 30 minutos, decisiones críticas y límites del corte.

## Limitaciones

La autenticación simulada, Node `node:sqlite` y la base local sirven para la prueba, no equivalen a una recomendación de producción bancaria. El benchmark local debe incluir su entorno y no extrapolarse a los volúmenes de producción. El evaluado reporta pruebas manuales en Chrome, Firefox (Mozilla) y Edge. Las capturas compartidas muestran el formulario y un resultado aplicado, pero no identifican navegador, versión ni casos por navegador. La revisión manual con lector de pantalla/ampliador sigue pendiente.

No se recibió un sistema de diseño IAS; el cliente define tokens CSS locales y usa controles nativos, por lo que no afirma adherencia a un sistema no proporcionado. El flujo requiere conexión para cotizar/ejecutar; ante offline informa al usuario y no guarda ni encola datos financieros. No hay matriz de compatibilidad de contratos más allá de la UI `/v1`. No hay tests automatizados de regresión visual; axe valida el DOM/accesibilidad, no screenshots ni comportamiento visual.
