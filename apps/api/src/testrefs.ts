// Test helper: makes tasks 1..2000 known by id as OP-<id>, as if they had been read (taskref.ts `rememberRef`).
import { rememberRef } from './taskref.js';
for (let i = 1; i <= 2000; i++) rememberRef(i, `OP-${i}`);
