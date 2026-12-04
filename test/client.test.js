import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';

const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');

async function setup(fetchMock, configureWindow = () => {}) {
  const dom = new JSDOM(html, { url: 'http://localhost/', runScripts: 'outside-only' });
  dom.window.fetch = fetchMock;
  configureWindow(dom.window);
  dom.window.eval(app);
  return dom;
}

function quoteResponse() {
  return new Response(
    JSON.stringify({
      monto: 100_000,
      gmf: 400,
      totalADebitar: 100_400,
      saldoDisponibleDespues: 2_999_600,
      cuentaDestino: '*******7788',
      titularDestino: 'Jhon F. C.',
      cotizacionId: 'signed-quote'
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

test('el usuario ve la cotización antes de confirmar y entiende un error del servidor', async () => {
  const calls = [];
  const dom = await setup(async (url, options) => {
    calls.push({ url, options });
    if (String(url).endsWith('/cotizacion')) return quoteResponse();
    return new Response(
      JSON.stringify({
        codigo: 'SALDO_INSUFICIENTE',
        mensaje: 'El saldo disponible no cubre el monto.'
      }),
      {
        status: 422,
        headers: { 'Content-Type': 'application/json' }
      }
    );
  });
  const { window } = dom;
  try {
    const { document, Event, MouseEvent } = dom.window;
    assert.equal(document.querySelector('h1').textContent, 'Transferir entre cuentas del banco');
    document.getElementById('amount').value = '100000';
    document
      .getElementById('transfer-form')
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(document.getElementById('quote-panel').hidden, false);
    assert.match(document.getElementById('quote-total').textContent, /100\.400/);
    document
      .getElementById('confirm-button')
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.match(document.getElementById('quote-error').textContent, /saldo disponible no cubre/);
    assert.equal(calls.length, 2);
  } finally {
    window.close();
  }
});

test('el reintento de ejecución reutiliza la misma clave idempotente', async () => {
  const executionKeys = [];
  let executions = 0;
  const dom = await setup(async (url, options) => {
    if (String(url).endsWith('/cotizacion')) return quoteResponse();
    executionKeys.push(options.headers['Idempotency-Key']);
    executions += 1;
    if (executions === 1) throw new TypeError('simulated network loss');
    return new Response(JSON.stringify({ id: 'T-test-1', estado: 'APLICADA' }), {
      status: 201,
      headers: { 'Content-Type': 'application/json' }
    });
  });
  const { window } = dom;
  try {
    const { document, Event, MouseEvent } = dom.window;
    document.getElementById('amount').value = '100000';
    document
      .getElementById('transfer-form')
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    document
      .getElementById('confirm-button')
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(executionKeys.length, 2);
    assert.equal(executionKeys[0], executionKeys[1]);
    assert.match(document.getElementById('result-message').textContent, /T-test-1/);
  } finally {
    window.close();
  }
});

test('el error de monto queda asociado al campo y recibe foco', async () => {
  const dom = await setup(async () => quoteResponse());
  try {
    const { document, Event } = dom.window;
    document.getElementById('amount').value = '999';
    document
      .getElementById('transfer-form')
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    const amount = document.getElementById('amount');
    assert.equal(amount.getAttribute('aria-invalid'), 'true');
    assert.match(amount.getAttribute('aria-describedby'), /amount-error/);
    assert.equal(document.activeElement, amount);
    assert.equal(document.getElementById('amount-error').hidden, false);
  } finally {
    dom.window.close();
  }
});

test('avisa antes del cierre y conserva el estado incierto de una confirmación', async () => {
  let tick;
  let now = Date.now();
  const dom = await setup(
    async (url) => {
      if (String(url).endsWith('/cotizacion')) return quoteResponse();
      return new Response(JSON.stringify({ codigo: 'ERROR_INTERNO', mensaje: 'Error temporal' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' }
      });
    },
    (window) => {
      window.Date.now = () => now;
      window.setInterval = (callback) => {
        tick = callback;
        return 1;
      };
    }
  );
  try {
    const { document, Event, MouseEvent } = dom.window;
    document.getElementById('amount').value = '100000';
    document
      .getElementById('transfer-form')
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    document
      .getElementById('confirm-button')
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));

    now += 90_000;
    tick();
    assert.equal(document.getElementById('session-warning').hidden, false);
    document
      .getElementById('session-continue')
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    assert.equal(document.getElementById('session-warning').hidden, true);
    assert.equal(document.activeElement, document.getElementById('form-title'));

    now += 120_000;
    tick();
    assert.match(
      document.getElementById('session-expired-message').textContent,
      /Consulta tus movimientos/
    );
    assert.equal(document.getElementById('session-expired-message').hidden, false);
  } finally {
    dom.window.close();
  }
});

test('un 4xx definitivo tras expirar no se presenta como resultado incierto', async () => {
  let now = Date.now();
  let tick;
  let resolveExecution;
  const dom = await setup(
    async (url) => {
      if (String(url).endsWith('/cotizacion')) return quoteResponse();
      return new Promise((resolve) => {
        resolveExecution = resolve;
      });
    },
    (window) => {
      window.Date.now = () => now;
      window.setInterval = (callback) => {
        tick = callback;
        return 1;
      };
    }
  );
  try {
    const { document, Event, MouseEvent } = dom.window;
    document.getElementById('amount').value = '100000';
    document
      .getElementById('transfer-form')
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    document
      .getElementById('confirm-button')
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    now += 121_000;
    tick();
    resolveExecution(
      new Response(
        JSON.stringify({ codigo: 'COTIZACION_VENCIDA', mensaje: 'La cotización venció.' }),
        {
          status: 409,
          headers: { 'Content-Type': 'application/json' }
        }
      )
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.match(
      document.getElementById('session-expired-message').textContent,
      /rechazó esta confirmación/
    );
    assert.doesNotMatch(
      document.getElementById('session-expired-message').textContent,
      /Consulta tus movimientos antes de intentar otra transferencia/
    );
  } finally {
    dom.window.close();
  }
});

test('sin conexión la cotización da un mensaje claro y no persiste el formulario', async () => {
  const dom = await setup(
    async () => {
      throw new TypeError('Failed to fetch');
    },
    (window) => {
      Object.defineProperty(window.navigator, 'onLine', { value: false, configurable: true });
    }
  );
  try {
    const { document, Event } = dom.window;
    document.getElementById('amount').value = '100000';
    document
      .getElementById('transfer-form')
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.match(document.getElementById('form-error').textContent, /Sin conexión/);
    assert.match(
      document.getElementById('form-error').textContent,
      /no guardaremos ni encolaremos/
    );
    assert.equal(dom.window.localStorage.length, 0);
    assert.equal(dom.window.sessionStorage.length, 0);
  } finally {
    dom.window.close();
  }
});
