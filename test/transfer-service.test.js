import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase, seedDatabase } from '../src/db.js';
import { authenticate, executeTransfer, quoteTransfer } from '../src/transfer-service.js';
import { AppError } from '../src/domain/validation.js';

function fixture() {
  const db = createDatabase(':memory:');
  seedDatabase(db);
  return db;
}

test('cotiza una cuenta no exenta y ejecuta de forma idempotente', () => {
  const db = fixture();
  const user = authenticate('demo-marta');
  const input = {
    cuentaOrigen: '40011223345',
    cuentaDestino: '40055667788',
    monto: 100_000,
    descripcion: 'Pago prueba'
  };
  const transferCountBefore = db
    .prepare('SELECT COUNT(*) AS count FROM transferencias')
    .get().count;
  const quote = quoteTransfer(db, user, input);
  assert.equal(quote.gmf, 400);
  assert.equal(quote.totalADebitar, 100_400);
  assert.equal(quote.cuentaDestino, '*******7788');
  assert.equal(quote.cotizacionId.includes(input.cuentaOrigen), false);
  assert.equal(quote.cotizacionId.includes(user.document), false);
  assert.equal(quote.cotizacionId.includes('.'), false);
  assert.equal(
    db.prepare('SELECT COUNT(*) AS count FROM transferencias').get().count,
    transferCountBefore
  );
  assert.equal(
    db
      .prepare(
        "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'cotizaciones'"
      )
      .get().count,
    0
  );

  const executionInput = { ...input, cotizacionId: quote.cotizacionId };
  const first = executeTransfer(db, user, executionInput, 'logical-operation-0001');
  const retry = executeTransfer(db, user, executionInput, 'logical-operation-0001');
  assert.equal(retry.id, first.id);
  assert.equal(
    db.prepare('SELECT saldo FROM cuentas WHERE numero = ?').get(input.cuentaOrigen).saldo,
    2_999_600
  );
  assert.equal(
    db
      .prepare('SELECT COUNT(*) AS count FROM transferencias WHERE clave_idempotencia IS NOT NULL')
      .get().count,
    1
  );
  db.close();
});

test('el cálculo exento usa el mes de Colombia y grava la parte que cruza el cupo', () => {
  const db = fixture();
  const user = authenticate('demo-marta');
  const input = {
    cuentaOrigen: '40011223344',
    cuentaDestino: '40055667788',
    monto: 10_000_000,
    descripcion: ''
  };
  const quote = quoteTransfer(db, user, input, new Date('2026-11-06T15:00:00.000Z'));
  assert.equal(quote.gmf, 4_676);
  db.close();
});

test('rechaza cuenta ajena, cuenta inactiva y clave idempotente reutilizada', () => {
  const db = fixture();
  assert.throws(
    () =>
      quoteTransfer(db, authenticate('demo-jhon'), {
        cuentaOrigen: '40011223345',
        cuentaDestino: '40055667788',
        monto: 1_000
      }),
    (error) => error instanceof AppError && error.code === 'CUENTA_NO_AUTORIZADA'
  );
  assert.throws(
    () =>
      quoteTransfer(db, authenticate('demo-ana'), {
        cuentaOrigen: '40033445566',
        cuentaDestino: '40055667788',
        monto: 1_000
      }),
    (error) => error instanceof AppError && error.code === 'CUENTA_NO_OPERATIVA'
  );

  const user = authenticate('demo-marta');
  const firstInput = {
    cuentaOrigen: '40011223345',
    cuentaDestino: '40055667788',
    monto: 100_000,
    descripcion: ''
  };
  const quote = quoteTransfer(db, user, firstInput);
  executeTransfer(
    db,
    user,
    { ...firstInput, cotizacionId: quote.cotizacionId },
    'logical-operation-0002'
  );
  assert.throws(
    () =>
      executeTransfer(
        db,
        user,
        {
          ...firstInput,
          monto: 101_000,
          cotizacionId: quote.cotizacionId
        },
        'logical-operation-0002'
      ),
    (error) => error instanceof AppError && error.code === 'CLAVE_IDEMPOTENCIA_REUTILIZADA'
  );
  db.close();
});

test('la cotización desactualizada no causa un débito con costo distinto', () => {
  const db = fixture();
  const user = authenticate('demo-marta');
  const first = {
    cuentaOrigen: '40011223345',
    cuentaDestino: '40055667788',
    monto: 100_000,
    descripcion: ''
  };
  const quote = quoteTransfer(db, user, first);
  db.prepare('UPDATE cuentas SET saldo = saldo - 1 WHERE numero = ?').run(first.cuentaOrigen);
  assert.throws(
    () =>
      executeTransfer(
        db,
        user,
        { ...first, cotizacionId: quote.cotizacionId },
        'logical-operation-0003'
      ),
    (error) => error instanceof AppError && error.code === 'COTIZACION_DESACTUALIZADA'
  );
  assert.equal(
    db.prepare('SELECT saldo FROM cuentas WHERE numero = ?').get(first.cuentaOrigen).saldo,
    3_099_999
  );
  db.close();
});

test('dos ejecuciones basadas en el mismo saldo no permiten gastar dos veces ese saldo', () => {
  const db = fixture();
  const user = authenticate('demo-marta');
  const input = {
    cuentaOrigen: '40011223345',
    cuentaDestino: '40055667788',
    monto: 2_000_000,
    descripcion: ''
  };
  const firstQuote = quoteTransfer(db, user, input);
  const secondQuote = quoteTransfer(db, user, input);
  const first = executeTransfer(
    db,
    user,
    { ...input, cotizacionId: firstQuote.cotizacionId },
    'concurrent-operation-0001'
  );
  assert.throws(
    () =>
      executeTransfer(
        db,
        user,
        { ...input, cotizacionId: secondQuote.cotizacionId },
        'concurrent-operation-0002'
      ),
    (error) => error instanceof AppError && error.code === 'COTIZACION_DESACTUALIZADA'
  );
  assert.equal(
    db.prepare('SELECT saldo FROM cuentas WHERE numero = ?').get(input.cuentaOrigen).saldo,
    1_092_000
  );
  assert.equal(
    db.prepare('SELECT COUNT(*) AS count FROM transferencias WHERE estado = ?').get('APLICADA')
      .count,
    6
  );
  assert.ok(first.id);
  db.close();
});

test('una cotización no se puede ejecutar dos veces aunque el saldo vuelva a su valor', () => {
  const db = fixture();
  const user = authenticate('demo-marta');
  const input = {
    cuentaOrigen: '40011223345',
    cuentaDestino: '40055667788',
    monto: 100_000,
    descripcion: ''
  };
  const quote = quoteTransfer(db, user, input);
  executeTransfer(
    db,
    user,
    { ...input, cotizacionId: quote.cotizacionId },
    'replay-operation-0001'
  );
  // Simula un abono de exactamente el total debitado: el saldo vuelve al valor que vio la cotización.
  db.prepare('UPDATE cuentas SET saldo = saldo + ? WHERE numero = ?').run(
    quote.totalADebitar,
    input.cuentaOrigen
  );
  assert.throws(
    () =>
      executeTransfer(
        db,
        user,
        { ...input, cotizacionId: quote.cotizacionId },
        'replay-operation-0002'
      ),
    (error) => error instanceof AppError && error.code === 'COTIZACION_YA_USADA'
  );
  assert.equal(
    db
      .prepare('SELECT COUNT(*) AS count FROM transferencias WHERE cuenta_origen = ?')
      .get(input.cuentaOrigen).count,
    1
  );
  assert.equal(
    db.prepare('SELECT saldo FROM cuentas WHERE numero = ?').get(input.cuentaOrigen).saldo,
    3_100_000
  );
  db.close();
});

test('una cotización vencida se rechaza sin modificar saldos', () => {
  const db = fixture();
  const user = authenticate('demo-marta');
  const input = {
    cuentaOrigen: '40011223345',
    cuentaDestino: '40055667788',
    monto: 100_000,
    descripcion: ''
  };
  const start = new Date('2026-12-01T12:00:00.000Z');
  const quote = quoteTransfer(db, user, input, start);
  assert.throws(
    () =>
      executeTransfer(
        db,
        user,
        { ...input, cotizacionId: quote.cotizacionId },
        'expired-quote-test-01',
        new Date(start.getTime() + 120_001)
      ),
    (error) => error instanceof AppError && error.code === 'COTIZACION_VENCIDA'
  );
  assert.equal(
    db.prepare('SELECT saldo FROM cuentas WHERE numero = ?').get(input.cuentaOrigen).saldo,
    3_100_000
  );
  db.close();
});

test('la limpieza de cotizaciones vencidas conserva cotizaciones posteriores aún vigentes', () => {
  const db = fixture();
  const user = authenticate('demo-marta');
  const input = {
    cuentaOrigen: '40011223345',
    cuentaDestino: '40055667788',
    monto: 100_000,
    descripcion: ''
  };
  const start = new Date('2026-12-01T12:00:00.000Z');
  const expiredQuote = quoteTransfer(db, user, input, start);
  const activeQuote = quoteTransfer(db, user, input, new Date(start.getTime() + 60_000));

  assert.throws(
    () =>
      executeTransfer(
        db,
        user,
        { ...input, cotizacionId: expiredQuote.cotizacionId },
        'expired-heap-quote-01',
        new Date(start.getTime() + 120_001)
      ),
    (error) => error instanceof AppError && error.code === 'COTIZACION_VENCIDA'
  );
  assert.equal(
    executeTransfer(
      db,
      user,
      { ...input, cotizacionId: activeQuote.cotizacionId },
      'active-heap-quote-02',
      new Date(start.getTime() + 120_001)
    ).estado,
    'APLICADA'
  );
  db.close();
});

test('un fallo al registrar revierte débitos, créditos y consumo de cotización', () => {
  const db = fixture();
  const user = authenticate('demo-marta');
  const input = {
    cuentaOrigen: '40011223345',
    cuentaDestino: '40055667788',
    monto: 100_000,
    descripcion: ''
  };
  const quote = quoteTransfer(db, user, input);
  db.exec(`
    CREATE TRIGGER forzar_error_transferencia
    BEFORE INSERT ON transferencias
    WHEN NEW.clave_idempotencia IS NOT NULL
    BEGIN
      SELECT RAISE(ABORT, 'fallo de prueba');
    END;
  `);

  assert.throws(() =>
    executeTransfer(
      db,
      user,
      { ...input, cotizacionId: quote.cotizacionId },
      'rollback-operation-0001'
    )
  );
  assert.equal(
    db.prepare('SELECT saldo FROM cuentas WHERE numero = ?').get(input.cuentaOrigen).saldo,
    3_100_000
  );
  assert.equal(
    db.prepare('SELECT saldo FROM cuentas WHERE numero = ?').get(input.cuentaDestino).saldo,
    1_002_000
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM cotizaciones_usadas').get().count, 0);

  db.exec('DROP TRIGGER forzar_error_transferencia');
  assert.equal(
    executeTransfer(
      db,
      user,
      { ...input, cotizacionId: quote.cotizacionId },
      'rollback-operation-0002'
    ).estado,
    'APLICADA'
  );
  db.close();
});

test('rechaza cotización por saldo insuficiente e ejecución sin clave idempotente', () => {
  const db = fixture();
  const user = authenticate('demo-marta');
  assert.throws(
    () =>
      quoteTransfer(db, user, {
        cuentaOrigen: '40011223345',
        cuentaDestino: '40055667788',
        monto: 4_000_000,
        descripcion: ''
      }),
    (error) => error instanceof AppError && error.code === 'SALDO_INSUFICIENTE'
  );

  const input = {
    cuentaOrigen: '40011223345',
    cuentaDestino: '40055667788',
    monto: 100_000,
    descripcion: ''
  };
  const quote = quoteTransfer(db, user, input);
  assert.throws(
    () => executeTransfer(db, user, { ...input, cotizacionId: quote.cotizacionId }, undefined),
    (error) => error instanceof AppError && error.code === 'DATOS_INVALIDOS'
  );
  assert.equal(
    db.prepare('SELECT saldo FROM cuentas WHERE numero = ?').get(input.cuentaOrigen).saldo,
    3_100_000
  );
  db.close();
});
