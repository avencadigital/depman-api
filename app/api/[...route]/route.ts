import { app } from "@/lib/app";

// Hono v5 dropped the "hono/vercel" adapter; app.fetch is the Web Standard handler.
const handler = (req: Request) => app.fetch(req);

export const GET = handler;
export const POST = handler;
export const DELETE = handler;
export const OPTIONS = handler;
