export const GMF_RATE_NUMERATOR = 4;
export const GMF_RATE_DENOMINATOR = 1000;
export const UVT_VALUE = 52374;
export const EXEMPT_MONTHLY_LIMIT = 350 * UVT_VALUE;

export function calculateGmf({ amount, sameHolder, exemptEligible, monthlyDebits }) {
  if (sameHolder) return 0;

  const taxableAmount = exemptEligible
    ? Math.max(0, amount - Math.max(0, EXEMPT_MONTHLY_LIMIT - monthlyDebits))
    : amount;

  return Math.floor((taxableAmount * GMF_RATE_NUMERATOR) / GMF_RATE_DENOMINATOR + 0.5);
}
