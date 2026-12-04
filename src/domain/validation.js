export class AppError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function validateTransferInput(input) {
  if (!input || typeof input !== 'object') {
    throw new AppError(400, 'DATOS_INVALIDOS', 'Revisa los datos de la transferencia.');
  }

  const { cuentaOrigen, cuentaDestino, monto, descripcion = '' } = input;
  if (
    typeof cuentaOrigen !== 'string' ||
    !/^\d{11}$/.test(cuentaOrigen) ||
    typeof cuentaDestino !== 'string' ||
    !/^\d{11}$/.test(cuentaDestino) ||
    cuentaOrigen === cuentaDestino ||
    !Number.isSafeInteger(monto) ||
    monto < 1_000 ||
    monto > 20_000_000 ||
    typeof descripcion !== 'string' ||
    descripcion.length > 40
  ) {
    throw new AppError(400, 'DATOS_INVALIDOS', 'Revisa las cuentas, el monto y la descripción.');
  }

  return { cuentaOrigen, cuentaDestino, monto, descripcion };
}
