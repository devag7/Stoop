import { hostedApiHandler } from '@/lib/hosted-api';

/**
 * Every `/api/*` path the hosted edition serves (`lib/hosted-api.ts`). A
 * self-hosted install never reaches it for a real route: Fastify answers
 * those first, and the dev and e2e rewrites to `STOOP_API_ORIGIN` run before
 * dynamic routes.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
/** The assistant's turn and the scheduler's pass run long; 300 s is Hobby's cap. */
export const maxDuration = 300;

const handle = hostedApiHandler();

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
export const OPTIONS = handle;
