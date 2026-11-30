// npm run doctor: the same checks as the setup page, in the terminal. Exit code 1 when something must be fixed.
import { runLiveDoctor } from './doctorwire.js';
import { doctorFailed, formatDoctor } from './doctor.js';
import { pool } from './db.js';

try {
  const checks = await runLiveDoctor();
  console.log(formatDoctor(checks));
  process.exitCode = doctorFailed(checks) ? 1 : 0;
} catch (e) {
  console.error(`doctor could not run: ${e instanceof Error ? e.message : e}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
