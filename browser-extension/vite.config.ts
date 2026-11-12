import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
const root = fileURLToPath(new URL(".", import.meta.url));
const identity = JSON.parse(
  readFileSync(new URL("identity.json", import.meta.url), "utf8"),
);
export default defineConfig({
  root,
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "chrome120",
    rollupOptions: {
      input: {
        background: fileURLToPath(
          new URL("src/background.ts", import.meta.url),
        ),
        popup: fileURLToPath(new URL("popup.html", import.meta.url)),
      },
      output: {
        entryFileNames: "[name].js",
        chunkFileNames: "chunks/[name]-[hash].js",
      },
    },
  },
  plugins: [
    {
      name: "collector-manifest",
      closeBundle() {
        writeFileSync(
          new URL("dist/manifest.json", import.meta.url),
          JSON.stringify(
            {
              manifest_version: 3,
              name: "EagleClone 画像収集",
              version: "0.1.0",
              key: identity.publicKey,
              description:
                "画像やページのスクリーンショットを保存してEagleCloneへ参照登録します。",
              minimum_chrome_version: "120",
              permissions: [
                "activeTab",
                "scripting",
                "contextMenus",
                "downloads",
                "storage",
                "nativeMessaging",
              ],
              background: { service_worker: "background.js", type: "module" },
              action: {
                default_popup: "popup.html",
                default_title: "EagleCloneへ画像を収集",
              },
            },
            null,
            2,
          ),
        );
      },
    },
  ],
});
