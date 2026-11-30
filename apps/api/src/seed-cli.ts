// npm run seed: reset a preview's database to the sample data.
// Only for previews (OPENPOCKET_ENV=preview); anything else is refused, because
// seeding wipes the tables.
import { config } from './config.js';
import { ensurePreviewDatabase, migrate, pool } from './db.js';
import { seedPreview } from './seed.js';

if (!config.isPreview) {
  console.error('Refusing to seed: this is not a preview (OPENPOCKET_ENV=preview). Seeding wipes the tables.');
  process.exit(1);
}
await ensurePreviewDatabase();
await migrate();
await seedPreview(pool, process.env.SEED_REV ?? 'manual', true);
console.log(`Seeded ${config.databaseUrl.replace(/\/\/[^@]*@/, '//***@')}`);
await pool.end();
