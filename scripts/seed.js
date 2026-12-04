import { createDatabase, seedDatabase } from '../src/db.js';

const db = createDatabase();
seedDatabase(db);
const accounts = db.prepare('SELECT COUNT(*) AS count FROM cuentas').get().count;
const transfers = db.prepare('SELECT COUNT(*) AS count FROM transferencias').get().count;
process.stdout.write(`Datos listos: ${accounts} cuentas y ${transfers} transferencias.\n`);
db.close();
