import { queryKeys } from "../queryKeys";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { convertFileSrc } from "@tauri-apps/api/core";
import { invoke } from "../ipc";
import type { Asset } from "../generated/Asset";
export function HoverAnimation({
  asset,
  session,
}: {
  asset: Asset;
  session: string;
}) {
  const [active, setActive] = useState(false),
    [loaded, setLoaded] = useState(false),
    [failed, setFailed] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setActive(true), 100);
    return () => clearTimeout(timer);
  }, []);
  const query = useQuery({
    queryKey: queryKeys.hoverPreview(asset.id, asset.thumbnail),
    queryFn: () =>
      invoke("preview_info", { id: asset.id, animate: true, page: 0 }),
    enabled: active,
    staleTime: 30000,
    retry: false,
  });
  if (!query.data?.can_animate || failed) return null;
  return (
    <img
      className="hover-animation"
      key={session}
      data-loaded={loaded}
      style={{ opacity: loaded ? 1 : 0 }}
      draggable={false}
      alt=""
      src={`${convertFileSrc(asset.id, "media")}?animate=1&v=${query.data.version}&hover=${session}`}
      onLoad={() => setLoaded(true)}
      onError={() => setFailed(true)}
    />
  );
}
