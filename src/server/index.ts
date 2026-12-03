import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.js';
import { openDb } from './db.js';

const here = dirname(fileURLToPath(import.meta.url));
const dbPath = process.env.DB_PATH ?? resolve('data/wichteln.db');
mkdirSync(dirname(dbPath), { recursive: true });

const staticDir = process.env.STATIC_DIR ?? resolve(join(here, '../../web'));
const app = await buildApp({ db: openDb(dbPath), staticDir, logger: true });
const port = Number(process.env.PORT ?? 3000);
await app.listen({ port, host: process.env.HOST ?? '0.0.0.0' });
