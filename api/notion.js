// Vercel Function: POST /api/notion (see server/notion.js).
import { handleNotion } from '../server/notion.js';

export async function POST(request) {
  return handleNotion(request, process.env);
}

export async function GET() {
  return new Response(JSON.stringify({ error: 'Use POST.' }), { status: 405, headers: { 'content-type': 'application/json' } });
}
