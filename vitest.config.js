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
                MAIL_INGEST_SECRET: "test-mail-ingest-secret",
                PERSONAL_MAIL_DOMAIN: "samuelevans.me",
                RESEND_API_KEY: "test-resend-key",
                RESEND_WEBHOOK_SECRET: "whsec_dGVzdC13ZWJob29rLXNlY3JldA==",
                MAIL_OAUTH_ENC_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
                GOOGLE_CLIENT_ID: "test-google-client",
                GOOGLE_CLIENT_SECRET: "test-google-secret",
                MICROSOFT_CLIENT_ID: "test-microsoft-client",
                MICROSOFT_CLIENT_SECRET: "test-microsoft-secret",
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
