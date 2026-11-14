import { useState } from "react";
import type { PluginInfo } from "../generated/PluginInfo";
import { pluginIconUrl } from "./plugins";

/** The plugin's own icon, or its first letter on a tinted square. */
export function PluginIcon({
  plugin,
  size = 28,
}: {
  plugin: PluginInfo;
  size?: number;
}) {
  const [broken, setBroken] = useState(false);
  const { id, icon, name } = plugin.manifest;
  const style = { width: size, height: size };
  if (icon && !broken)
    return (
      <img
        className="plugin-icon"
        style={style}
        src={pluginIconUrl(id)}
        alt=""
        draggable={false}
        onError={() => setBroken(true)}
      />
    );
  // A stable hue per plugin so letters are told apart.
  const hue = [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  return (
    <span
      className="plugin-icon plugin-icon-letter"
      style={{
        ...style,
        fontSize: Math.round(size * 0.45),
        background: `hsl(${hue} 45% 38%)`,
      }}
      aria-hidden
    >
      {name.trim().charAt(0)}
    </span>
  );
}
