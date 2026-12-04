export function createSqliteTransferRepository(db) {
  return {
    findAccount(accountNumber) {
      return db.prepare('SELECT * FROM cuentas WHERE numero = ?').get(accountNumber);
    },

    findIdempotentTransfer(principalHash, idempotencyKey) {
      return db
        .prepare(
          `
        SELECT huella_solicitud, respuesta_json FROM transferencias
        WHERE principal_hash = ? AND clave_idempotencia = ?
      `
        )
        .get(principalHash, idempotencyKey);
    },

    getMonthlyDebits(accountNumber, monthStart, localDate) {
      return db
        .prepare(
          `
        SELECT COALESCE(SUM(monto_total), 0) AS total
        FROM debitos_diarios
        WHERE cuenta_origen = ? AND fecha_colombia >= ? AND fecha_colombia <= ?
      `
        )
        .get(accountNumber, monthStart, localDate).total;
    },

    isQuoteUsed(quoteHash) {
      return Boolean(
        db.prepare('SELECT 1 FROM cotizaciones_usadas WHERE cotizacion_hash = ?').get(quoteHash)
      );
    },

    markQuoteUsed(quoteHash, usedAt) {
      db.prepare('INSERT INTO cotizaciones_usadas (cotizacion_hash, usada_en) VALUES (?, ?)').run(
        quoteHash,
        usedAt
      );
    },

    debitAccount(accountNumber, total) {
      return db
        .prepare(
          `
        UPDATE cuentas SET saldo = saldo - ?
        WHERE numero = ? AND estado = 'ACTIVA' AND saldo >= ?
      `
        )
        .run(total, accountNumber, total);
    },

    creditAccount(accountNumber, amount) {
      return db
        .prepare(
          `
        UPDATE cuentas SET saldo = saldo + ?
        WHERE numero = ? AND estado = 'ACTIVA'
      `
        )
        .run(amount, accountNumber);
    },

    insertTransfer(transfer) {
      db.prepare(
        `
        INSERT INTO transferencias
          (id, fecha_hora, fecha_colombia, cuenta_origen, cuenta_destino, monto, gmf, total_debitado,
           descripcion, estado, principal_hash, clave_idempotencia, huella_solicitud, respuesta_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'APLICADA', ?, ?, ?, ?)
      `
      ).run(
        transfer.id,
        transfer.fechaHora,
        transfer.fechaColombia,
        transfer.cuentaOrigen,
        transfer.cuentaDestino,
        transfer.monto,
        transfer.gmf,
        transfer.totalDebitado,
        transfer.descripcion,
        transfer.principalHash,
        transfer.idempotencyKey,
        transfer.requestFingerprint,
        JSON.stringify(transfer.response)
      );
    }
  };
}
