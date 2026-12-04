import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase, seedDatabase } from '../src/db.js';
import { createAppServer } from '../src/server.js';

test('HTTP cotiza y ejecuta; los errores no contienen datos sensibles', async (t) => {
  const db = createDatabase(':memory:');
  seedDatabase(db);
  const server = createAppServer(db);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
    db.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { Authorization: 'Bearer demo-marta', 'Content-Type': 'application/json' };
  const body = {
    cuentaOrigen: '40011223345',
    cuentaDestino: '40055667788',
    monto: 10_000,
    descripcion: 'Test'
  };

  const quoteResponse = await fetch(`${base}/v1/transferencias/cotizacion`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body)
  });
  const quote = await quoteResponse.json();
  assert.equal(quoteResponse.status, 200);
  assert.equal(quoteResponse.headers.get('cache-control'), 'no-store, max-age=0');

  const executionResponse = await fetch(`${base}/v1/transferencias`, {
    method: 'POST',
    headers: { ...headers, 'Idempotency-Key': 'http-logical-operation-001' },
    body: JSON.stringify({ ...body, cotizacionId: quote.cotizacionId })
  });
  assert.equal(executionResponse.status, 201);
  assert.equal((await executionResponse.json()).estado, 'APLICADA');

  const unauthorized = await fetch(`${base}/v1/transferencias/cotizacion`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const error = await unauthorized.json();
  assert.equal(unauthorized.status, 401);
  assert.equal(error.codigo, 'NO_AUTORIZADO');
  assert.equal(JSON.stringify(error).includes('40011223345'), false);
});

test('dos confirmaciones HTTP simultáneas no aplican dos débitos de la misma cotización', async (t) => {
  const db = createDatabase(':memory:');
  seedDatabase(db);
  const server = createAppServer(db);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
    db.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { Authorization: 'Bearer demo-marta', 'Content-Type': 'application/json' };
  const input = {
    cuentaOrigen: '40011223345',
    cuentaDestino: '40055667788',
    monto: 100_000,
    descripcion: ''
  };
  const quoteResponse = await fetch(`${base}/v1/transferencias/cotizacion`, {
    method: 'POST',
    headers,
    body: JSON.stringify(input)
  });
  const quote = await quoteResponse.json();
  const body = JSON.stringify({ ...input, cotizacionId: quote.cotizacionId });
  const responses = await Promise.all(
    ['parallel-operation-001', 'parallel-operation-002'].map((key) =>
      fetch(`${base}/v1/transferencias`, {
        method: 'POST',
        headers: { ...headers, 'Idempotency-Key': key },
        body
      })
    )
  );
  assert.deepEqual(responses.map((response) => response.status).sort(), [201, 409]);
  assert.equal(
    db
      .prepare('SELECT COUNT(*) AS count FROM transferencias WHERE clave_idempotencia IS NOT NULL')
      .get().count,
    1
  );
  assert.equal(
    db.prepare('SELECT saldo FROM cuentas WHERE numero = ?').get(input.cuentaOrigen).saldo,
    2_999_600
  );
});
