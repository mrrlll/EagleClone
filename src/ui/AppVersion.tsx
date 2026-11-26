import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";

/** "EagleClone 0.1.0": the version of this build, as Tauri reports it. */
export function AppVersion() {
  const [version, setVersion] = useState("");
  useEffect(() => {
    // Rejects outside the app (a plain browser): the name alone stays.
    getVersion().then(setVersion, () => {});
  }, []);
  return <>{version ? `EagleClone ${version}` : "EagleClone"}</>;
}
