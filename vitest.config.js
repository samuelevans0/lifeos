import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        plugins: [
          cloudflareTest({
            wrangler: { configPath: "./wrangler.toml" },
            miniflare: {
              bindings: {
                SESSION_SECRET: "test-session-secret",
                TICK_SECRET: "test-tick-secret",
                PUBLIC_ORIGIN: "https://os.test",
                VAPID_PUBLIC_KEY: "test-vapid-public",
                VAPID_PRIVATE_KEY: "{}",
                VAPID_SUBJECT: "mailto:push@os.test",
                INGEST_SECRET: "test-ingest-secret",
                MAIL_DOMAIN: "374585.xyz",
              },
            },
          }),
        ],
        test: {
          name: "server",
          include: ["tests/server/**/*.test.js"],
          setupFiles: ["./tests/server/setup.js"],
        },
      },
      {
        test: {
          name: "client",
          include: ["tests/client/**/*.test.js"],
          environment: "node",
          setupFiles: ["./tests/client/setup.js"],
        },
      },
    ],
  },
});
