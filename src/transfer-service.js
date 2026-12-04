import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { colombiaDateKey } from './db.js';
import { calculateGmf } from './domain/gmf.js';
import { AppError, validateTransferInput } from './domain/validation.js';

const QUOTE_TTL_MS = 120_000;
const quotesByDatabase = new WeakMap();
if (process.env.NODE_ENV === 'production' && !process.env.PRINCIPAL_HASH_SECRET) {
  throw new Error('PRINCIPAL_HASH_SECRET is required in production.');
}
const DEMO_IDENTITIES = new Map([
  ['demo-marta', '43512887'],
  ['demo-jhon', '71890334'],
  ['demo-sas', '9004561234'],
  ['demo-ana', '1036554210'],
  ['demo-carlos', '98765432']
]);

function principalHashSecret() {
  return process.env.PRINCIPAL_HASH_SECRET ?? 'local-development-principal-hash-secret';
}

export function authenticate(token) {
  const document = DEMO_IDENTITIES.get(token);
  if (!document) throw new AppError(401, 'NO_AUTORIZADO', 'Inicia sesión para continuar.');
  return {
    document,
    principalHash: createHmac('sha256', principalHashSecret()).update(document).digest('hex')
  };
}

function quoteHash(token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    throw new AppError(400, 'DATOS_INVALIDOS', 'Debes volver a cotizar la transferencia.');
  }
  return createHash('sha256').update(token).digest('hex');
}

function quoteState(db) {
  let state = quotesByDatabase.get(db);
  if (!state) {
    state = { quotes: new Map(), expirations: [] };
    quotesByDatabase.set(db, state);
  }
  return state;
}

function enqueueExpiration(state, item) {
  const heap = state.expirations;
  let index = heap.length;
  heap.push(item);
  while (index > 0) {
    const parentIndex = Math.floor((index - 1) / 2);
    if (heap[parentIndex].expiresAt <= item.expiresAt) break;
    heap[index] = heap[parentIndex];
    index = parentIndex;
  }
  heap[index] = item;
}

function dequeueExpiration(state) {
  const heap = state.expirations;
  const first = heap[0];
  const last = heap.pop();
  if (heap.length > 0) {
    let index = 0;
    while (true) {
      const left = index * 2 + 1;
      const right = left + 1;
      if (left >= heap.length) break;
      const child = right < heap.length && heap[right].expiresAt < heap[left].expiresAt ? right : left;
      if (heap[child].expiresAt >= last.expiresAt) break;
      heap[index] = heap[child];
      index = child;
    }
    heap[index] = last;
  }
  return first;
}

function pruneExpiredQuotes(state, now) {
  while (state.expirations[0]?.expiresAt <= now.getTime()) {
    const expired = dequeueExpiration(state);
    if (state.quotes.get(expired.id)?.expiresAt === expired.expiresAt) {
      state.quotes.delete(expired.id);
    }
  }
}

function readQuote(db, token, now) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    throw new AppError(400, 'DATOS_INVALIDOS', 'La cotización no es válida.');
  }
  const state = quoteState(db);
  const quote = state.quotes.get(token);
  if (quote && quote.expiresAt < now.getTime()) {
    state.quotes.delete(token);
    pruneExpiredQuotes(state, now);
    throw new AppError(409, 'COTIZACION_VENCIDA', 'La cotización venció. Solicita una nueva antes de confirmar.');
  }
  if (!quote) {
    pruneExpiredQuotes(state, now);
    const alreadyUsed = db.prepare('SELECT 1 FROM cotizaciones_usadas WHERE cotizacion_hash = ?').get(quoteHash(token));
    if (alreadyUsed) {
      throw new AppError(409, 'COTIZACION_YA_USADA', 'Esta cotización ya fue utilizada. Solicita una nueva antes de confirmar.');
    }
    throw new AppError(400, 'DATOS_INVALIDOS', 'La cotización no es válida o venció. Solicita otra.');
  }
  pruneExpiredQuotes(state, now);
  return quote;
}

function getAccounts(db, { cuentaOrigen, cuentaDestino, document }) {
  const source = db.prepare('SELECT * FROM cuentas WHERE numero = ?').get(cuentaOrigen);
  const destination = db.prepare('SELECT * FROM cuentas WHERE numero = ?').get(cuentaDestino);
  if (!source || source.documento !== document) {
    throw new AppError(403, 'CUENTA_NO_AUTORIZADA', 'No puedes transferir desde esa cuenta.');
  }
  if (!destination) {
    throw new AppError(404, 'CUENTA_DESTINO_NO_EXISTE', 'No encontramos la cuenta de destino.');
  }
  if (source.estado !== 'ACTIVA' || destination.estado !== 'ACTIVA') {
    throw new AppError(422, 'CUENTA_NO_OPERATIVA', 'Una de las cuentas no está habilitada para operar.');
  }
  return { source, destination };
}

function getMonthlyDebits(db, accountNumber, now) {
  const localDate = colombiaDateKey(now);
  const monthStart = `${localDate.slice(0, 7)}-01`;
  return db.prepare(`
    SELECT COALESCE(SUM(monto_total), 0) AS total
    FROM debitos_diarios
    WHERE cuenta_origen = ? AND fecha_colombia >= ? AND fecha_colombia <= ?
  `).get(accountNumber, monthStart, localDate).total;
}

function calculateFor(db, source, destination, amount, now) {
  const sameHolder = source.documento === destination.documento;
  const exemptEligible = source.exenta_gmf === 1 && source.tipo === 'Ahorros' && source.documento_tipo === 'CC';
  const monthlyDebits = exemptEligible ? getMonthlyDebits(db, source.numero, now) : 0;
  const gmf = calculateGmf({ amount, sameHolder, exemptEligible, monthlyDebits });
  return { gmf, total: amount + gmf };
}

function maskAccount(number) {
  return `*******${number.slice(-4)}`;
}

function abbreviateName(name) {
  const parts = name.split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return parts[0] ?? '';
  return `${parts[0]} ${parts[1][0]}. ${parts.at(-1)[0]}.`;
}

export function quoteTransfer(db, identity, rawInput, now = new Date()) {
  const input = validateTransferInput(rawInput);
  const { source, destination } = getAccounts(db, { ...input, document: identity.document });
  const { gmf, total } = calculateFor(db, source, destination, input.monto, now);
  if (source.saldo < total) {
    throw new AppError(422, 'SALDO_INSUFICIENTE', 'El saldo disponible no cubre el monto y los impuestos.');
  }

  const expiresAt = now.getTime() + QUOTE_TTL_MS;
  const cotizacionId = randomBytes(32).toString('base64url');
  const quote = {
    source: source.numero,
    destination: destination.numero,
    amount: input.monto,
    description: input.descripcion,
    gmf,
    total,
    sourceBalance: source.saldo,
    principalHash: identity.principalHash,
    expiresAt
  };
  const state = quoteState(db);
  pruneExpiredQuotes(state, now);
  state.quotes.set(cotizacionId, quote);
  enqueueExpiration(state, { id: cotizacionId, expiresAt });

  return {
    monto: input.monto,
    gmf,
    totalADebitar: total,
    saldoDisponibleDespues: source.saldo - total,
    cuentaDestino: maskAccount(destination.numero),
    titularDestino: abbreviateName(destination.titular),
    cotizacionId,
    expiraEn: new Date(expiresAt).toISOString()
  };
}

export function executeTransfer(db, identity, rawInput, idempotencyKey, now = new Date()) {
  const input = validateTransferInput(rawInput);
  if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 16 || idempotencyKey.length > 128) {
    throw new AppError(400, 'DATOS_INVALIDOS', 'No se pudo identificar la operación.');
  }

  const requestFingerprint = createHash('sha256').update(JSON.stringify({
    cuentaOrigen: input.cuentaOrigen,
    cuentaDestino: input.cuentaDestino,
    monto: input.monto,
    descripcion: input.descripcion,
    cotizacionId: rawInput.cotizacionId
  })).digest('hex');

  db.exec('BEGIN IMMEDIATE');
  try {
    const prior = db.prepare(`
      SELECT huella_solicitud, respuesta_json FROM transferencias
      WHERE principal_hash = ? AND clave_idempotencia = ?
    `).get(identity.principalHash, idempotencyKey);
    if (prior) {
      if (prior.huella_solicitud !== requestFingerprint) {
        throw new AppError(409, 'CLAVE_IDEMPOTENCIA_REUTILIZADA', 'La clave de operación ya fue usada con otros datos.');
      }
      db.exec('COMMIT');
      return JSON.parse(prior.respuesta_json);
    }

    const quote = readQuote(db, rawInput.cotizacionId, now);
    if (
      quote.principalHash !== identity.principalHash || quote.source !== input.cuentaOrigen ||
      quote.destination !== input.cuentaDestino || quote.amount !== input.monto ||
      quote.description !== input.descripcion
    ) {
      throw new AppError(409, 'COTIZACION_DESACTUALIZADA', 'Los datos cambiaron. Solicita una nueva cotización.');
    }

    const { source, destination } = getAccounts(db, { ...input, document: identity.document });
    const { gmf, total } = calculateFor(db, source, destination, input.monto, now);
    if (source.saldo !== quote.sourceBalance || gmf !== quote.gmf || total !== quote.total) {
      throw new AppError(409, 'COTIZACION_DESACTUALIZADA', 'El saldo o el costo cambió. Solicita una nueva cotización.');
    }
    if (source.saldo < total) {
      throw new AppError(422, 'SALDO_INSUFICIENTE', 'El saldo disponible no cubre el monto y los impuestos.');
    }

    // Una cotización autoriza una sola ejecución. Sin este registro, un saldo que vuelve
    // exactamente al valor cotizado permitiría reutilizar la misma cotización con otra clave.
    const tokenHash = quoteHash(rawInput.cotizacionId);
    const alreadyUsed = db.prepare('SELECT 1 FROM cotizaciones_usadas WHERE cotizacion_hash = ?').get(tokenHash);
    if (alreadyUsed) {
      throw new AppError(409, 'COTIZACION_YA_USADA', 'Esta cotización ya fue utilizada. Solicita una nueva antes de confirmar.');
    }
    db.prepare('INSERT INTO cotizaciones_usadas (cotizacion_hash, usada_en) VALUES (?, ?)').run(tokenHash, now.toISOString());

    const debit = db.prepare(`
      UPDATE cuentas SET saldo = saldo - ?
      WHERE numero = ? AND estado = 'ACTIVA' AND saldo >= ?
    `).run(total, source.numero, total);
    const credit = db.prepare(`
      UPDATE cuentas SET saldo = saldo + ?
      WHERE numero = ? AND estado = 'ACTIVA'
    `).run(input.monto, destination.numero);
    if (debit.changes !== 1 || credit.changes !== 1) {
      throw new AppError(422, 'CUENTA_NO_OPERATIVA', 'No fue posible operar una de las cuentas.');
    }

    const transferId = `T-${randomUUID()}`;
    const fechaHora = now.toISOString();
    const response = {
      id: transferId,
      estado: 'APLICADA',
      monto: input.monto,
      gmf,
      totalDebitado: total,
      fechaHora
    };
    db.prepare(`
      INSERT INTO transferencias
        (id, fecha_hora, fecha_colombia, cuenta_origen, cuenta_destino, monto, gmf, total_debitado,
         descripcion, estado, principal_hash, clave_idempotencia, huella_solicitud, respuesta_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'APLICADA', ?, ?, ?, ?)
    `).run(
      transferId, fechaHora, colombiaDateKey(now), source.numero, destination.numero,
      input.monto, gmf, total, input.descripcion, identity.principalHash,
      idempotencyKey, requestFingerprint, JSON.stringify(response)
    );
    db.exec('COMMIT');
    quoteState(db).quotes.delete(rawInput.cotizacionId);
    return response;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}