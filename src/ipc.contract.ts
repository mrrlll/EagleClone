import { invoke } from "./ipc";
import type { Asset } from "./generated/Asset";

// Compile-only examples. This function is never executed or imported by the UI.
export function commandTypeChecks() {
  const asset: Promise<Asset> = invoke("get_asset", { id: "item" });
  const preview = invoke("preview_info", { id: "item", animate: false });
  // @ts-expect-error Unregistered commands are rejected.
  invoke("missing_command");
  // @ts-expect-error Required IDs cannot be omitted.
  invoke("get_asset");
  // @ts-expect-error Command arguments follow Rust types.
  invoke("get_asset", { id: 12 });
  // @ts-expect-error The command's return value is an Asset, not a number.
  const count: Promise<number> = invoke("get_asset", { id: "item" });
  return { asset, preview, count };
}
