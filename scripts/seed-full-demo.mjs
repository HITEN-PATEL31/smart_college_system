// Fills every semester of every department with demo students, subjects, teachers and mark sheets (scripts/demo_full.sql).
//   npm run db:demo-full      (on a database that already has the demo data; safe to run again)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import bcrypt from 'bcryptjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const applyFullDemo = (client) => client.query(fs.readFileSync(path.join(root, 'scripts/demo_full.sql'), 'utf8').replaceAll('__DEMO_HASH__', bcrypt.hashSync('Demo@12345', 10)));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const line of fs.existsSync(path.join(root, '.env')) ? fs.readFileSync(path.join(root, '.env'), 'utf8').split('\n') : []) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try { await applyFullDemo(client); console.log('Full demo data added: semesters 1-8 for every department.'); }
  catch (e) { console.error('Failed:', e.message); process.exitCode = 1; }
  finally { await client.end(); }
}
