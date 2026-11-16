import { build, defineConfig } from "vite";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
const root = fileURLToPath(new URL(".", import.meta.url));
const identity = JSON.parse(
  readFileSync(new URL("identity.json", import.meta.url), "utf8"),
);
const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
export default defineConfig({
  root,
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "chrome120",
    rollupOptions: {
      input: {
        background: at("src/background.ts"),
        popup: at("popup.html"),
        options: at("options.html"),
      },
      output: {
        entryFileNames: "[name].js",
        chunkFileNames: "chunks/[name]-[hash].js",
      },
    },
  },
  plugins: [
    {
      name: "collector-content-and-manifest",
      async closeBundle() {
        // Content scripts are classic scripts: one self-contained file.
        await build({
          configFile: false,
          root,
          logLevel: "warn",
          build: {
            outDir: "dist",
            emptyOutDir: false,
            target: "chrome120",
            lib: {
              entry: at("src/content.ts"),
              formats: ["iife"],
              name: "EagleCloneContent",
              fileName: () => "content.js",
            },
          },
        });
        writeFileSync(
          new URL("dist/manifest.json", import.meta.url),
          JSON.stringify(
            {
              manifest_version: 3,
              name: "EagleClone 画像収集",
              version: "0.2.0",
              key: identity.publicKey,
              description:
                "画像やスクリーンショットを、フォルダとタグを付けて EagleClone へ保存します。",
              minimum_chrome_version: "120",
              // public/icons, made from EagleClone.png like the app icon.
              icons: {
                16: "icons/icon-16.png",
                32: "icons/icon-32.png",
                48: "icons/icon-48.png",
                128: "icons/icon-128.png",
              },
              permissions: [
                "activeTab",
                "scripting",
                "contextMenus",
                "downloads",
                "storage",
                "nativeMessaging",
              ],
              // Only for the drag dock and Alt + right-click, asked for when
              // they are turned on.
              optional_host_permissions: ["<all_urls>"],
              background: { service_worker: "background.js", type: "module" },
              action: {
                default_popup: "popup.html",
                default_icon: {
                  16: "icons/icon-16.png",
                  32: "icons/icon-32.png",
                },
                default_title: "EagleClone へ保存",
              },
              options_ui: { page: "options.html", open_in_tab: true },
              commands: {
                "screenshot-area": {
                  suggested_key: { default: "Alt+Shift+E" },
                  description: "範囲を選んでスクリーンショット",
                },
                "batch-save": {
                  suggested_key: { default: "Alt+Shift+D" },
                  description: "このページの画像を一括保存",
                },
                "screenshot-visible": {
                  suggested_key: { default: "Alt+Shift+S" },
                  description: "表示範囲のスクリーンショット",
                },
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
