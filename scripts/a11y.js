import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import axe from 'axe-core';

const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const dom = new JSDOM(html, { url: 'http://localhost/', runScripts: 'outside-only' });
const { document } = dom.window;
dom.window.eval(axe.source);
dom.window.fetch = async () => {
  throw new Error('fetch is not expected for invalid form data');
};
dom.window.eval(app);
document.getElementById('amount').value = '999';
document
  .getElementById('transfer-form')
  .dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
const results = await dom.window.axe.run(document, {
  runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }
});

if (results.violations.length) {
  for (const violation of results.violations) {
    process.stderr.write(`${violation.id}: ${violation.help}\n`);
    for (const node of violation.nodes) process.stderr.write(`  ${node.target.join(', ')}\n`);
  }
  process.exitCode = 1;
} else {
  process.stdout.write(
    `axe-core: 0 violaciones WCAG (${results.passes.length} reglas aprobadas).\n`
  );
}
dom.window.close();
