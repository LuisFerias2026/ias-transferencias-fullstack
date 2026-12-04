import test from 'node:test';
import assert from 'node:assert/strict';
import { AppError, validateTransferInput } from '../src/domain/validation.js';

const validInput = {
  cuentaOrigen: '40011223344',
  cuentaDestino: '40055667788',
  monto: 1000,
  descripcion: ''
};

test('acepta los límites de monto y descripción', () => {
  assert.equal(validateTransferInput({ ...validInput, monto: 1000 }).monto, 1000);
  assert.equal(validateTransferInput({ ...validInput, monto: 20_000_000 }).monto, 20_000_000);
  assert.equal(
    validateTransferInput({ ...validInput, descripcion: 'x'.repeat(40) }).descripcion.length,
    40
  );
});

test('rechaza monto fuera de rango, fraccionario, descripción larga y cuentas iguales', () => {
  for (const input of [
    { ...validInput, monto: 999 },
    { ...validInput, monto: 20_000_001 },
    { ...validInput, monto: 1000.5 },
    { ...validInput, descripcion: 'x'.repeat(41) },
    { ...validInput, cuentaDestino: validInput.cuentaOrigen }
  ]) {
    assert.throws(
      () => validateTransferInput(input),
      (error) => error instanceof AppError && error.code === 'DATOS_INVALIDOS'
    );
  }
});
