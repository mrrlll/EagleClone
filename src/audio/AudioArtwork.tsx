import { convertFileSrc } from "@tauri-apps/api/core";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { Asset } from "../generated/Asset";
import { isUnregistered } from "../externalAsset";
import { readerAudioArtwork } from "../tabApi";
import { IconButton } from "../ui/IconButton";
import { Icon } from "../ui/Icon";
import { useAudio } from "./audioStore";

export function AudioArtwork({ asset, onPlay }: { asset: Asset; onPlay: () => void }) {
  const playing = useAudio((s) => s.current?.id === asset.id && s.current.playing);
  const artwork = useQuery({
    queryKey: ["reader-audio-artwork", asset.id],
    queryFn: () => readerAudioArtwork(asset.id),
    enabled: isUnregistered(asset.id),
    retry: false,
    staleTime: Infinity,
  }).data;
  const [cover, setCover] = useState<string>();
  useEffect(() => {
    if (!artwork?.length) return;
    const url = URL.createObjectURL(new Blob([new Uint8Array(artwork)]));
    setCover(url);
    return () => URL.revokeObjectURL(url);
  }, [artwork]);
  const image = asset.thumbnail ? convertFileSrc(asset.thumbnail) : cover;
  return (
    <div className="reader-audio-artwork">
      <div className="reader-audio-cover" aria-hidden="true">
        {image ? <img src={image} alt="" /> : <Icon name="music" />}
      </div>
      <IconButton
        icon={playing ? "pause" : "play"}
        label={playing ? "一時停止" : "再生"}
        onClick={() => {
          if (playing) useAudio.getState().controls?.pause();
          else onPlay();
        }}
      />
    </div>
  );
}
