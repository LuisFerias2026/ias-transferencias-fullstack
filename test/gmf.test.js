import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateGmf, EXEMPT_MONTHLY_LIMIT } from '../src/domain/gmf.js';

test('el traslado entre cuentas del mismo titular no paga GMF', () => {
  assert.equal(
    calculateGmf({ amount: 1_000_000, sameHolder: true, exemptEligible: false, monthlyDebits: 0 }),
    0
  );
});

test('una cuenta no exenta paga 0,4% redondeado al peso', () => {
  assert.equal(
    calculateGmf({ amount: 1_000_000, sameHolder: false, exemptEligible: false, monthlyDebits: 0 }),
    4_000
  );
  assert.equal(
    calculateGmf({ amount: 125, sameHolder: false, exemptEligible: false, monthlyDebits: 0 }),
    1
  );
});

test('la cuenta exenta no paga GMF bajo el cupo y grava solo el cruce', () => {
  assert.equal(
    calculateGmf({
      amount: 1_000_000,
      sameHolder: false,
      exemptEligible: true,
      monthlyDebits: 18_000_000
    }),
    2_676
  );
  assert.equal(
    calculateGmf({
      amount: 1_000_000,
      sameHolder: false,
      exemptEligible: true,
      monthlyDebits: EXEMPT_MONTHLY_LIMIT
    }),
    4_000
  );
  assert.equal(
    calculateGmf({ amount: 1_000_000, sameHolder: false, exemptEligible: true, monthlyDebits: 0 }),
    0
  );
});
