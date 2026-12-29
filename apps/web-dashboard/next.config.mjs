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
  // Next.js has already read apps/web-dashboard/.env*. Reloading discards those values, so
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
  experimental: {
    optimizePackageImports: ["lucide-react"],
  },
};

export default nextConfig;
