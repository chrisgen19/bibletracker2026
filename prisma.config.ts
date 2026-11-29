import path from "node:path";
import { defineConfig } from "prisma/config";

// Read off the process object rather than imported by name from "node:process".
// Bun 1.2.22, which the Dockerfile and CI pin, does not export loadEnvFile there, and a
// named import makes this whole config module fail to load - which breaks `prisma generate`
// and `prisma migrate deploy`, not just the env loading. Inside the image there is no .env
// file to read anyway: DATABASE_URL arrives as a build argument.
const loadEnvFile = (process as unknown as { loadEnvFile?: (p: string) => void })
  .loadEnvFile;

function tryLoadEnvFile(file: string): boolean {
  if (!loadEnvFile) return false;
  try {
    loadEnvFile(path.resolve(__dirname, file));
    return true;
  } catch {
    return false;
  }
}

// Load .env.local for DATABASE_URL, falling back to .env, and otherwise using whatever is
// already in the environment.
if (!tryLoadEnvFile(".env.local")) tryLoadEnvFile(".env");

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url: process.env["DATABASE_URL"],
  },
});
