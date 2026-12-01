import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dbPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'studio.db');
fs.rmSync(dbPath, { force: true });
console.log('בסיס הנתונים נמחק. בהרצה הבאה ייטענו נתוני הדוגמה מחדש.');
