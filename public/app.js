const DEMO_TOKEN = 'demo-marta';
const accounts = [
  { number: '40011223344', type: 'Ahorros', label: 'Marta L. R.', own: true },
  { number: '40011223345', type: 'Corriente', label: 'Marta L. R.', own: true },
  { number: '40055667788', type: 'Ahorros', label: 'Jhon F. C.', own: false },
  { number: '40099887766', type: 'Ahorros', label: 'Distribuciones E. P.', own: false },
  { number: '40077665544', type: 'Ahorros', label: 'Carlos M. V.', own: false }
];

const form = document.getElementById('transfer-form');
const sourceSelect = document.getElementById('source-account');
const destinationSelect = document.getElementById('destination-account');
const amountInput = document.getElementById('amount');
const descriptionInput = document.getElementById('description');
const quotePanel = document.getElementById('quote-panel');
const quoteButton = document.getElementById('quote-button');
const confirmButton = document.getElementById('confirm-button');
const formError = document.getElementById('form-error');
const quoteError = document.getElementById('quote-error');
const resultMessage = document.getElementById('result-message');
const clock = document.getElementById('session-clock');
const sessionWarning = document.getElementById('session-warning');
const sessionContinue = document.getElementById('session-continue');
const sessionExpiredMessage = document.getElementById('session-expired-message');
const fieldErrors = [
  [sourceSelect, document.getElementById('source-error')],
  [destinationSelect, document.getElementById('destination-error')],
  [amountInput, document.getElementById('amount-error')],
  [descriptionInput, document.getElementById('description-error')]
];

let currentQuote = null;
let pendingKey = null;
let pendingPayload = null;
let sessionDeadline = Date.now() + 120_000;
let sessionExpired = false;
let requestInProgress = false;

function maskedLabel(account) {
  return `${account.type} · **** ${account.number.slice(-4)} · ${account.label}`;
}

function populateDestinations() {
  const selectedSource = sourceSelect.value;
  destinationSelect.replaceChildren();
  for (const account of accounts.filter((item) => item.number !== selectedSource)) {
    const option = document.createElement('option');
    option.value = account.number;
    option.textContent = maskedLabel(account);
    destinationSelect.append(option);
  }
}

function money(value) {
  return new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 }).format(value);
}

function setMessage(element, text, state = 'error') {
  element.textContent = text;
  element.className = `message ${state === 'error' ? 'message-error' : 'message-success'}`;
  element.hidden = false;
}

function clearFieldErrors() {
  for (const [control, message] of fieldErrors) {
    control.removeAttribute('aria-invalid');
    message.textContent = '';
    message.hidden = true;
  }
}

function showFieldError(control, message, text) {
  control.setAttribute('aria-invalid', 'true');
  message.textContent = text;
  message.hidden = false;
  control.focus();
}

function quoteRequestError(error) {
  if (window.navigator.onLine === false || error.name === 'TypeError') {
    return 'Sin conexión. No podemos cotizar ahora y no guardaremos ni encolaremos la transferencia. Reconéctate y vuelve a intentar.';
  }
  if (error.name === 'AbortError') return 'La consulta tardó demasiado. Inténtalo nuevamente.';
  return error.message;
}

function clearQuote() {
  currentQuote = null;
  pendingKey = null;
  pendingPayload = null;
  quotePanel.hidden = true;
  quoteError.hidden = true;
  resultMessage.hidden = true;
}

function getInput() {
  return {
    cuentaOrigen: sourceSelect.value,
    cuentaDestino: destinationSelect.value,
    monto: Number(amountInput.value),
    descripcion: descriptionInput.value
  };
}

function validateForm() {
  const input = getInput();
  clearFieldErrors();
  formError.hidden = true;
  if (!input.cuentaOrigen || !input.cuentaDestino || input.cuentaOrigen === input.cuentaDestino) {
    showFieldError(
      destinationSelect,
      document.getElementById('destination-error'),
      'Selecciona un destino diferente a la cuenta de origen.'
    );
    return false;
  }
  if (!Number.isInteger(input.monto) || input.monto < 1000 || input.monto > 20_000_000) {
    showFieldError(
      amountInput,
      document.getElementById('amount-error'),
      'Ingresa un monto entre $1.000 y $20.000.000, en pesos enteros.'
    );
    return false;
  }
  if (input.descripcion.length > 40) {
    showFieldError(
      descriptionInput,
      document.getElementById('description-error'),
      'La descripción no puede superar 40 caracteres.'
    );
    return false;
  }
  return true;
}

async function postJson(path, body, extraHeaders = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await window.fetch(path, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${DEMO_TOKEN}`,
        'Content-Type': 'application/json',
        ...extraHeaders
      },
      body: JSON.stringify(body),
      cache: 'no-store',
      signal: controller.signal
    });
  } finally {
    window.clearTimeout(timer);
  }
}

function renderQuote(quote) {
  document.getElementById('quote-destination').textContent =
    `${quote.titularDestino} · ${quote.cuentaDestino}`;
  document.getElementById('quote-amount').textContent = `$ ${money(quote.monto)} COP`;
  document.getElementById('quote-gmf').textContent = `$ ${money(quote.gmf)} COP`;
  document.getElementById('quote-total').textContent = `$ ${money(quote.totalADebitar)} COP`;
  document.getElementById('quote-balance').textContent =
    `$ ${money(quote.saldoDisponibleDespues)} COP`;
  quotePanel.hidden = false;
  document.getElementById('quote-title').focus();
}

async function requestQuote() {
  if (!validateForm() || requestInProgress || sessionExpired) return;
  requestInProgress = true;
  quoteButton.disabled = true;
  quoteButton.textContent = 'Calculando costo…';
  try {
    const response = await postJson('/v1/transferencias/cotizacion', getInput());
    const body = await response.json();
    if (!response.ok) throw new Error(body.mensaje ?? 'No pudimos calcular el costo.');
    currentQuote = body;
    pendingKey = null;
    pendingPayload = null;
    renderQuote(body);
  } catch (error) {
    setMessage(formError, quoteRequestError(error));
  } finally {
    requestInProgress = false;
    quoteButton.disabled = false;
    quoteButton.textContent = 'Consultar costo y continuar';
  }
}

function createIdempotencyKey() {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

async function sendExecution() {
  let lastError;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await postJson(
        '/v1/transferencias',
        pendingPayload,
        {
          'Idempotency-Key': pendingKey
        },
        3000
      );
      const body = await response.json();
      return { response, body };
    } catch (error) {
      lastError = error;
      if (attempt === 1 || (error.name !== 'AbortError' && error.name !== 'TypeError')) throw error;
    }
  }
  throw lastError;
}

function lockForm(locked) {
  for (const control of form.elements) control.disabled = locked;
  quoteButton.disabled = locked;
  confirmButton.disabled = locked;
}

async function confirmTransfer() {
  if (!currentQuote || sessionExpired || requestInProgress) return;
  if (!pendingKey) {
    pendingKey = createIdempotencyKey();
    pendingPayload = { ...getInput(), cotizacionId: currentQuote.cotizacionId };
  }

  requestInProgress = true;
  lockForm(true);
  confirmButton.textContent = 'Confirmando…';
  quoteError.hidden = true;
  resultMessage.hidden = true;
  try {
    const { response, body } = await sendExecution();
    if (response.ok) {
      const confirmation = `Transferencia aplicada. Número de operación: ${body.id}.`;
      if (sessionExpired) setMessage(sessionExpiredMessage, confirmation, 'success');
      else setMessage(resultMessage, confirmation, 'success');
      confirmButton.hidden = true;
      currentQuote = null;
      pendingKey = null;
      pendingPayload = null;
      form.reset();
      populateDestinations();
      (sessionExpired ? sessionExpiredMessage : resultMessage).focus();
      return;
    }

    if (response.status < 500) {
      const rejectedMessage =
        body.codigo === 'COTIZACION_YA_USADA'
          ? 'Esta cotización ya fue procesada. Consulta tus movimientos antes de intentar otra transferencia.'
          : `El servidor rechazó esta confirmación y no realizó un débito por este intento. ${body.mensaje ?? ''}`;
      if (sessionExpired) setMessage(sessionExpiredMessage, rejectedMessage);
      else setMessage(quoteError, body.mensaje ?? 'No pudimos completar la transferencia.');
      pendingKey = null;
      pendingPayload = null;
      currentQuote = null;
      confirmButton.hidden = true;
      if (!sessionExpired) lockForm(false);
    } else {
      if (!sessionExpired) {
        confirmButton.textContent = 'Reintentar la misma confirmación';
        confirmButton.disabled = false;
        setMessage(
          quoteError,
          'No pudimos verificar el resultado. Reintenta esta misma confirmación; no inicies otra transferencia.'
        );
      }
    }
  } catch {
    if (!sessionExpired) {
      confirmButton.textContent = 'Reintentar la misma confirmación';
      confirmButton.disabled = false;
      setMessage(
        quoteError,
        'No pudimos verificar el resultado. Reintenta esta misma confirmación; no inicies otra transferencia.'
      );
    }
  } finally {
    requestInProgress = false;
    if (!pendingKey && !sessionExpired) {
      lockForm(false);
      confirmButton.textContent = 'Confirmar transferencia';
    }
  }
}

function expireSession() {
  sessionExpired = true;
  form.reset();
  clearFieldErrors();
  lockForm(true);
  clock.textContent = '00:00';
  sessionWarning.hidden = true;
  quotePanel.hidden = true;
  const message = pendingKey
    ? 'La sesión venció mientras verificábamos una transferencia. Consulta tus movimientos antes de intentar otra vez.'
    : 'La sesión se cerró por inactividad. Actualiza la página para iniciar una nueva sesión.';
  setMessage(sessionExpiredMessage, message);
  sessionExpiredMessage.focus();
}

function resetInactivityTimer() {
  if (!sessionExpired) {
    sessionDeadline = Date.now() + 120_000;
    sessionWarning.hidden = true;
    clock.textContent = '02:00';
  }
}

function updateSessionTimer() {
  if (sessionExpired) return;
  const remainingSeconds = Math.max(0, Math.ceil((sessionDeadline - Date.now()) / 1000));
  clock.textContent = `${String(Math.floor(remainingSeconds / 60)).padStart(2, '0')}:${String(remainingSeconds % 60).padStart(2, '0')}`;
  if (remainingSeconds <= 30 && sessionWarning.hidden) {
    sessionWarning.hidden = false;
    if (document.visibilityState !== 'hidden') sessionContinue.focus();
  }
  if (remainingSeconds === 0) expireSession();
}

function initialize() {
  populateDestinations();
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!pendingKey) requestQuote();
  });
  sourceSelect.addEventListener('change', () => {
    populateDestinations();
    clearFieldErrors();
    clearQuote();
  });
  destinationSelect.addEventListener('change', () => {
    clearFieldErrors();
    clearQuote();
  });
  form.addEventListener('input', () => {
    document.getElementById('description-count').textContent = String(
      descriptionInput.value.length
    );
    const changedField = fieldErrors.find(([control]) => control === document.activeElement);
    if (changedField) {
      changedField[0].removeAttribute('aria-invalid');
      changedField[1].textContent = '';
      changedField[1].hidden = true;
    }
    if (!pendingKey) clearQuote();
  });
  confirmButton.addEventListener('click', confirmTransfer);
  sessionContinue.addEventListener('click', () => {
    resetInactivityTimer();
    document.getElementById('form-title').focus();
  });
  for (const eventName of ['pointerdown', 'keydown', 'input', 'click']) {
    document.addEventListener(eventName, resetInactivityTimer, { passive: true });
  }
  window.setInterval(updateSessionTimer, 1000);
  document.addEventListener('visibilitychange', updateSessionTimer);
}

initialize();
