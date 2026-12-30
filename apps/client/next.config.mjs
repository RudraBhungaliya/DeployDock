import nextEnv from "@next/env";
import { fileURLToPath } from "node:url";

// Reuse the repository-level environment file so the dashboard and the API
// server agree on hostnames during local development.
const uiPreview = process.env.DEPLOYDOCK_UI_PREVIEW === "1";
if (
  process.env.NODE_ENV === "production" &&
  (uiPreview || process.env.NEXT_PUBLIC_UI_PREVIEW === "1")
) {
  throw new Error("The local UI preview cannot be used in a production build.");
}
if (!uiPreview) {
  // Next.js has already read apps/client/.env*. Reloading discards those values, so
  // restore them: the root file only fills in settings that are not set here.
  const own = { ...process.env };
  nextEnv.loadEnvConfig(
    fileURLToPath(new URL("../../", import.meta.url)),
    process.env.NODE_ENV !== "production",
    console,
    true,
  );
  Object.assign(process.env, own);
  process.env.NEXT_PUBLIC_APP_DOMAIN ||= process.env.BASE_DOMAIN || "deploydock.dev";
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  distDir: uiPreview ? ".next-preview" : ".next",
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "Content-Security-Policy", value: "base-uri 'self'; frame-ancestors 'none'; object-src 'none'; form-action 'self'" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ...(process.env.NODE_ENV === "production" ? [{ key: "Strict-Transport-Security", value: "max-age=31536000" }] : []),
      ],
    }];
  },
  experimental: {
    optimizePackageImports: ["lucide-react"],
  },
};

export default nextConfig;
