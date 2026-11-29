/**
 * Node-runtime half of the startup environment check.
 *
 * Kept in its own module because `instrumentation.ts` is compiled for the edge runtime as
 * well, and Turbopack reports `process.exit` there as an unsupported Node API even when it
 * sits behind a NEXT_RUNTIME guard. Nothing here is reachable from the edge bundle.
 */
export async function validateEnvOrExit(): Promise<void> {
  try {
    const { env } = await import("@/env");
    void env.AUTH_SECRET;
  } catch (error) {
    // Exit rather than rethrow. Next logs a failed instrumentation hook as an unhandled
    // rejection and keeps the process alive, so the container would stay Running and be
    // caught only by Coolify's health check - a guarantee that depends on configuration
    // this repo cannot see. A non-zero exit fails the deploy on its own.
    console.error(
      "[instrumentation] environment validation failed, exiting:",
      error,
    );
    process.exit(1);
  }
}
