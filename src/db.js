import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const SAMPLE_ACCOUNTS = [
  ['40011223344', 'Ahorros', 'Marta Lucía Restrepo', 'CC', '43512887', 25_400_000, 'ACTIVA', 1],
  ['40011223345', 'Corriente', 'Marta Lucía Restrepo', 'CC', '43512887', 3_100_000, 'ACTIVA', 0],
  ['40055667788', 'Ahorros', 'Jhon Fredy Cardona', 'CC', '71890334', 1_002_000, 'ACTIVA', 0],
  [
    '40099887766',
    'Ahorros',
    'Distribuciones El Poblado SAS',
    'NIT',
    '9004561234',
    150_000_000,
    'ACTIVA',
    0
  ],
  ['40033445566', 'Ahorros', 'Ana Isabel Zapata', 'CC', '1036554210', 800_000, 'BLOQUEADA', 0],
  ['40077665544', 'Ahorros', 'Carlos Mario Vélez', 'CC', '98765432', 5_000_000, 'ACTIVA', 1]
];

const SAMPLE_TRANSFERS = [
  ['T-1', '2026-11-01T03:40:00.000Z', '40011223344', '40055667788', 2_000_000],
  ['T-2', '2026-11-05T15:10:00.000Z', '40011223344', '40099887766', 9_500_000],
  ['T-3', '2026-11-12T19:22:00.000Z', '40011223344', '40011223345', 3_000_000],
  ['T-4', '2026-11-18T13:05:00.000Z', '40011223344', '40055667788', 8_400_000],
  ['T-5', '2026-11-10T14:00:00.000Z', '40077665544', '40099887766', 1_200_000]
];

export function colombiaDateKey(date) {
  return new Date(date.getTime() - 5 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function createDatabase(filePath = process.env.DB_PATH ?? 'data/ias.sqlite') {
  if (filePath !== ':memory:') mkdirSync(dirname(resolve(filePath)), { recursive: true });
  const db = new DatabaseSync(filePath);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS cuentas (
      numero TEXT PRIMARY KEY CHECK(length(numero) = 11),
      tipo TEXT NOT NULL,
      titular TEXT NOT NULL,
      documento_tipo TEXT NOT NULL CHECK(documento_tipo IN ('CC', 'NIT')),
      documento TEXT NOT NULL,
      saldo INTEGER NOT NULL CHECK(saldo >= 0),
      estado TEXT NOT NULL CHECK(estado IN ('ACTIVA', 'BLOQUEADA')),
      exenta_gmf INTEGER NOT NULL DEFAULT 0 CHECK(exenta_gmf IN (0, 1))
    );
    CREATE TABLE IF NOT EXISTS transferencias (
      id TEXT PRIMARY KEY,
      fecha_hora TEXT NOT NULL,
      fecha_colombia TEXT NOT NULL,
      cuenta_origen TEXT NOT NULL REFERENCES cuentas(numero),
      cuenta_destino TEXT NOT NULL REFERENCES cuentas(numero),
      monto INTEGER NOT NULL CHECK(monto > 0),
      gmf INTEGER NOT NULL CHECK(gmf >= 0),
      total_debitado INTEGER NOT NULL CHECK(total_debitado >= monto),
      descripcion TEXT NOT NULL DEFAULT '',
      estado TEXT NOT NULL,
      principal_hash TEXT,
      clave_idempotencia TEXT,
      huella_solicitud TEXT,
      respuesta_json TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_transferencias_origen_fecha
      ON transferencias(cuenta_origen, fecha_hora);
    CREATE TABLE IF NOT EXISTS debitos_diarios (
      cuenta_origen TEXT NOT NULL REFERENCES cuentas(numero),
      fecha_colombia TEXT NOT NULL,
      monto_total INTEGER NOT NULL CHECK(monto_total >= 0),
      PRIMARY KEY (cuenta_origen, fecha_colombia)
    );
    CREATE TABLE IF NOT EXISTS schema_meta (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      version INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS cotizaciones_usadas (
      cotizacion_hash TEXT PRIMARY KEY,
      usada_en TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_transferencias_idempotencia
      ON transferencias(principal_hash, clave_idempotencia)
      WHERE clave_idempotencia IS NOT NULL;
  `);

  const schemaVersion =
    db.prepare('SELECT version FROM schema_meta WHERE id = 1').get()?.version ?? 0;
  if (schemaVersion < 1) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`
        DROP TRIGGER IF EXISTS trg_transferencias_debito_diario;
        DELETE FROM debitos_diarios;
        INSERT INTO debitos_diarios (cuenta_origen, fecha_colombia, monto_total)
        SELECT cuenta_origen, fecha_colombia, SUM(monto)
        FROM transferencias
        WHERE estado = 'APLICADA'
        GROUP BY cuenta_origen, fecha_colombia;
        CREATE TRIGGER trg_transferencias_debito_diario
        AFTER INSERT ON transferencias
        WHEN NEW.estado = 'APLICADA'
        BEGIN
          INSERT INTO debitos_diarios (cuenta_origen, fecha_colombia, monto_total)
          VALUES (NEW.cuenta_origen, NEW.fecha_colombia, NEW.monto)
          ON CONFLICT(cuenta_origen, fecha_colombia)
          DO UPDATE SET monto_total = monto_total + excluded.monto_total;
        END;
      `);
      db.prepare(
        `
        INSERT INTO schema_meta (id, version) VALUES (1, 1)
        ON CONFLICT(id) DO UPDATE SET version = excluded.version
      `
      ).run();
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return db;
}

export function seedDatabase(db) {
  const count = db.prepare('SELECT COUNT(*) AS count FROM cuentas').get().count;
  if (count > 0) return;

  db.exec('BEGIN IMMEDIATE');
  try {
    const insertAccount = db.prepare(`
      INSERT INTO cuentas (numero, tipo, titular, documento_tipo, documento, saldo, estado, exenta_gmf)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const account of SAMPLE_ACCOUNTS) insertAccount.run(...account);

    const insertTransfer = db.prepare(`
      INSERT INTO transferencias
        (id, fecha_hora, fecha_colombia, cuenta_origen, cuenta_destino, monto, gmf, total_debitado, estado)
      VALUES (?, ?, ?, ?, ?, ?, 0, ?, 'APLICADA')
    `);
    for (const [id, date, source, destination, amount] of SAMPLE_TRANSFERS) {
      insertTransfer.run(
        id,
        date,
        colombiaDateKey(new Date(date)),
        source,
        destination,
        amount,
        amount
      );
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
