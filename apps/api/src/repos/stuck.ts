import { pool } from '../db.js';
import type { Catch } from '../stuck.js';

// Every catch is logged: it is a bug (the named event never came). Never fails the sweep.
export async function logCatch(c: Catch, action: 'retry' | 'mark' | 'wait'): Promise<void> {
  try {
    await pool.query('INSERT INTO stuck_catches (task_id, state, deadline_key, missing_event, overdue_min, action) VALUES ($1, $2, $3, $4, $5, $6)',
      [c.taskId, c.state, c.deadlineKey, c.missingEvent, c.overdueMinutes, action]);
  } catch (err) { console.error('stuck_catches insert failed', err); }
}
