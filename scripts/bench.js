import { colombiaDateKey, createDatabase, seedDatabase } from '../src/db.js';
import { createAppServer } from '../src/server.js';

const rowCount = Number(process.env.BENCH_ROWS ?? 200_000);
const concurrentUsers = Number(process.env.BENCH_CONCURRENCY ?? 50);
const requestCount = Number(process.env.BENCH_REQUESTS ?? 250);
const db = createDatabase(':memory:');
seedDatabase(db);

const now = new Date();
const local = new Date(now.getTime() - 5 * 60 * 60 * 1000);
const monthStartUtc = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) + 5 * 60 * 60 * 1000;
const insertTransfer = db.prepare(`
  INSERT INTO transferencias
    (id, fecha_hora, fecha_colombia, cuenta_origen, cuenta_destino, monto, gmf, total_debitado, estado)
  VALUES (?, ?, ?, '40011223344', '40055667788', 1000, 0, 1000, 'APLICADA')
`);
const insertAccount = db.prepare(`
  INSERT INTO cuentas (numero, tipo, titular, documento_tipo, documento, saldo, estado, exenta_gmf)
  VALUES (?, 'Ahorros', 'Marta Lucía Restrepo', 'CC', '43512887', 5000000, 'ACTIVA', 0)
`);

db.exec('BEGIN IMMEDIATE');
try {
  for (let index = 0; index < rowCount; index += 1) {
    const date = new Date(monthStartUtc + index * 1000);
    insertTransfer.run(`B-${index}`, date.toISOString(), colombiaDateKey(date));
  }
  for (let index = 0; index < requestCount; index += 1) {
    insertAccount.run(String(50_000_000_000 + index));
  }
  db.exec('COMMIT');
} catch (error) {
  db.exec('ROLLBACK');
  throw error;
}

const server = createAppServer(db);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;
const authHeaders = { Authorization: 'Bearer demo-marta', 'Content-Type': 'application/json' };

async function postJson(path, body, extraHeaders = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { ...authHeaders, ...extraHeaders },
    body: JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(`Benchmark ${path} HTTP ${response.status}: ${result.codigo}`);
  return result;
}

async function measure(items, operation) {
  const samples = [];
  for (let offset = 0; offset < items.length; offset += concurrentUsers) {
    const batch = items.slice(offset, offset + concurrentUsers);
    const results = await Promise.all(
      batch.map(async (item) => {
        const start = performance.now();
        await operation(item);
        return performance.now() - start;
      })
    );
    samples.push(...results);
  }
  samples.sort((left, right) => left - right);
  return {
    p50: samples[Math.floor(samples.length * 0.5)],
    p95: samples[Math.ceil(samples.length * 0.95) - 1],
    p99: samples[Math.ceil(samples.length * 0.99) - 1]
  };
}

function report(label, result) {
  process.stdout.write(
    `${label}: p50 ${result.p50.toFixed(1)} ms; p95 ${result.p95.toFixed(1)} ms; p99 ${result.p99.toFixed(1)} ms\n`
  );
}

try {
  const heavyInput = {
    cuentaOrigen: '40011223344',
    cuentaDestino: '40055667788',
    monto: 1000,
    descripcion: 'benchmark'
  };
  const quoteMetrics = await measure(
    Array.from({ length: requestCount }, () => heavyInput),
    (input) => postJson('/v1/transferencias/cotizacion', input)
  );

  const executionInputs = await Promise.all(
    Array.from({ length: requestCount }, async (_, index) => {
      const input = {
        cuentaOrigen: String(50_000_000_000 + index),
        cuentaDestino: '40055667788',
        monto: 1000,
        descripcion: 'benchmark'
      };
      const quote = await postJson('/v1/transferencias/cotizacion', input);
      return {
        ...input,
        cotizacionId: quote.cotizacionId,
        key: `bench-execution-${String(index).padStart(6, '0')}`
      };
    })
  );
  const executionMetrics = await measure(executionInputs, ({ key, ...input }) =>
    postJson('/v1/transferencias', input, { 'Idempotency-Key': key })
  );

  process.stdout.write(
    `Movimientos: ${rowCount}; concurrencia: ${concurrentUsers}; solicitudes por endpoint: ${requestCount}\n`
  );
  report('Cotización', quoteMetrics);
  report('Ejecución', executionMetrics);
  const passes = quoteMetrics.p95 <= 800 && executionMetrics.p95 <= 800;
  process.stdout.write(
    `Meta p95 <= 800 ms en ambos endpoints: ${passes ? 'CUMPLE' : 'NO CUMPLE'}\n`
  );
  if (!passes) process.exitCode = 1;
} finally {
  await new Promise((resolve) => server.close(resolve));
  db.close();
}
