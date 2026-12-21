import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
import path from "node:path";

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: "prompt",
      includeAssets: ["icon-32.png", "icon-64.png", "icon-180.png", "logo.png", "logo-dark.png"],
      manifest: {
        name: "Hourpay",
        short_name: "Hourpay",
        description: "Set your rate. Get paid for every approved hour.",
        theme_color: "#155e4b",
        background_color: "#f5f1e8",
        display: "standalone",
        start_url: "/",
        icons: [
          { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
          { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
          { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
      workbox: {
        importScripts: ["/push-sw.js"], // push notifications
        navigateFallback: "/index.html",
        // Never cache API responses containing money or identity; only the app shell is cached.
        navigateFallbackDenylist: [/^\/v1\//, /^\/webhooks\//, /^\/c\//, /^\/s\//],
      },
    }),
  ],
  server: {
    port: 5173,
    proxy: { "/v1": "http://localhost:4000", "/webhooks": "http://localhost:4000", "/c/": "http://localhost:4000", "/s/": "http://localhost:4000" },
    fs: { allow: [path.resolve(__dirname, "../..")] },
  },
});
