import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

export const env = createEnv({
  server: {
    DATABASE_URL: z.string().url(),
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    AUTH_SECRET: z.string().min(1),
    AUTH_GOOGLE_ID: z.string().min(1),
    AUTH_GOOGLE_SECRET: z.string().min(1),
    RESEND_API_KEY: z.string().min(1),
    AUTH_URL: z.string().url().optional(),
  },
  client: {},
  // Set only in the Dockerfile's build stage: `next build` imports this module but the
  // build image holds no auth or email secrets. Never set at runtime, so a container
  // started without AUTH_SECRET still fails loudly on boot.
  // Exactly "1", not any non-empty string: SKIP_ENV_VALIDATION=false or =0 would
  // otherwise skip validation and defeat the startup check in src/instrumentation.ts.
  skipValidation: process.env.SKIP_ENV_VALIDATION === "1",
  runtimeEnv: {
    DATABASE_URL: process.env.DATABASE_URL,
    NODE_ENV: process.env.NODE_ENV,
    AUTH_SECRET: process.env.AUTH_SECRET,
    AUTH_GOOGLE_ID: process.env.AUTH_GOOGLE_ID,
    AUTH_GOOGLE_SECRET: process.env.AUTH_GOOGLE_SECRET,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    AUTH_URL: process.env.AUTH_URL,
  },
});
