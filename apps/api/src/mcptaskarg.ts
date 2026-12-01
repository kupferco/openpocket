import { z } from 'zod';

// A task id in an MCP tool: a number (the global id, as before) or a ref string such as "OP-12", "op 12", "OP-012" (OP #665).
// The server turns the string into the global id before the tool runs (`build` in mcp.ts), so tools always see a number.
// The advertised schema accepts both. Every tool uses this for a task id; mcptools.test.ts fails when one keeps a raw number.
export const taskIdArg = () =>
  z.union([z.number().int(), z.string().min(1)]).transform((v) => v as number).describe('A task: its ref like OP-12 (preferred) or its global id number');

// A feature in an MCP tool: its ref like "OP-F31" (what the app shows), or the internal id of an older call. Resolved by the tool (`features.resolve`).
export const featureIdArg = () =>
  z.union([z.number().int(), z.string().min(1)]).describe('A feature: its ref like OP-F31 (preferred)');
