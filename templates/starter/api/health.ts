// GET /api/health. A Vercel function using the Web Request/Response API.
export function health(): { ok: true; time: string } {
  return { ok: true, time: new Date().toISOString() };
}

export function GET(): Response {
  return Response.json(health());
}
