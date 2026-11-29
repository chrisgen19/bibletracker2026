/**
 * Validates the server environment once, before the server handles any request.
 *
 * `src/env.ts` is otherwise imported lazily, by the first route that needs it. A container
 * started without AUTH_SECRET therefore printed the validation error but kept running, and
 * `/api/health` - which deliberately touches neither the database nor auth - still answered
 * 200, so Coolify would mark a misconfigured container healthy while every real route
 * failed. Checking here turns that into a non-zero exit at startup, which fails the deploy.
 *
 * The Dockerfile's build stage sets SKIP_ENV_VALIDATION=1, so this is inert during the
 * build and active only at runtime.
 */
export async function register(): Promise<void> {
  // The edge runtime gets its own register() call and has no need of the server schema.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { validateEnvOrExit } = await import("./instrumentation-node");
  await validateEnvOrExit();
}
