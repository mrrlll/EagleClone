import { defineConfig } from "vitest/config";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [tailwindcss()],
  test: {
    // Without this, test discovery walks the Rust build output and never finishes.
    exclude: ["**/node_modules/**", "target/**", "dist/**", "**/dist/**"],
  },
});
