import { defineConfig } from "vitest/config";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [tailwindcss()],
  server: {
    watch: {
      // The Rust linker can lock executables while Vite is running on Windows.
      ignored: ["**/target", "**/target/**"],
    },
  },
  test: {
    // Without this, test discovery walks the Rust build output and never finishes.
    exclude: ["**/node_modules/**", "target/**", "dist/**", "**/dist/**"],
  },
});
