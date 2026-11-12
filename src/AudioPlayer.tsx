import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { convertFileSrc } from "@tauri-apps/api/core";
import { invoke } from "./ipc";
import { Icon } from "./Icon";
import type { Asset } from "./generated/Asset";
let lastVolume = 0.8;
function time(seconds: number) {
  if (!Number.isFinite(seconds)) return "0:00";
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}
export function AudioPlayer({
  asset,
  canPrevious,
  canNext,
  onPrevious,
  onNext,
  onClose,
}: {
  asset: Asset;
  canPrevious: boolean;
  canNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
  onClose: () => void;
}) {
  const player = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false),
    [position, setPosition] = useState(0),
    [duration, setDuration] = useState(0),
    [volume, setVolume] = useState(lastVolume),
    [loop, setLoop] = useState(false),
    [error, setError] = useState("");
  const query = useQuery({
    queryKey: ["audio-player", asset.id],
    queryFn: async () => {
      const [preview, info] = await Promise.all([
        invoke("preview_info", { id: asset.id, animate: false, page: 0 }),
        invoke("audio_info", { id: asset.id }),
      ]);
      return { preview, info };
    },
    staleTime: 30000,
    retry: false,
  });
  const url = query.data
    ? `${convertFileSrc(asset.id, "media")}?v=${query.data.preview.version}`
    : "";
  useEffect(() => {
    const audio = player.current;
    if (audio && url) {
      audio.src = url;
      audio.load();
      void audio.play().catch(() => {});
    }
    return () => {
      if (audio) {
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
      }
    };
  }, [url]);
  useEffect(() => {
    lastVolume = volume;
    if (player.current) player.current.volume = volume;
  }, [volume, url]);
  const details = query.data?.info;
  return (
    <section className="audio-player" aria-label="音声プレイヤー">
      <div className="audio-track">
        {asset.thumbnail ? (
          <img src={convertFileSrc(asset.thumbnail)} alt="アートワーク" />
        ) : (
          <Icon name="music" />
        )}
        <div>
          <strong>{details?.title || asset.name}</strong>
          <small>
            {details?.artist ||
              details?.album ||
              (query.isPending
                ? "音声を準備しています…"
                : details?.codec?.toUpperCase())}
          </small>
        </div>
      </div>
      <div className="audio-transport">
        <button
          aria-label="前の音声"
          title="前の音声"
          disabled={!canPrevious}
          onClick={onPrevious}
        >
          <Icon name="previous" />
        </button>
        <button
          className="audio-play"
          aria-label={playing ? "一時停止" : "再生"}
          title={playing ? "一時停止" : "再生"}
          disabled={!url || !!query.error}
          onClick={() => {
            const audio = player.current;
            if (!audio) return;
            if (audio.paused)
              void audio.play().catch((e) => setError(String(e)));
            else audio.pause();
          }}
        >
          <Icon name={playing ? "pause" : "play"} />
        </button>
        <button
          aria-label="次の音声"
          title="次の音声"
          disabled={!canNext}
          onClick={onNext}
        >
          <Icon name="next" />
        </button>
      </div>
      <div className="audio-progress">
        <span>{time(position)}</span>
        <input
          aria-label="音声の再生位置"
          type="range"
          min="0"
          max={duration || 1}
          step="0.1"
          value={Math.min(position, duration || 1)}
          disabled={!duration}
          onChange={(e) => {
            if (player.current) {
              player.current.currentTime = Number(e.target.value);
              setPosition(Number(e.target.value));
            }
          }}
        />
        <span>{time(duration || (details?.duration_ms ?? 0) / 1000)}</span>
      </div>
      <div className="audio-options">
        <button
          aria-label="リピート"
          title="リピート"
          aria-pressed={loop}
          onClick={() => setLoop(!loop)}
        >
          <Icon name="refresh" />
        </button>
        <Icon name="volume" />
        <input
          aria-label="音声の音量"
          type="range"
          min="0"
          max="1"
          step="0.01"
          value={volume}
          onChange={(e) => setVolume(Number(e.target.value))}
        />
        <button
          aria-label="音声を外部アプリで開く"
          title="外部アプリで開く"
          onClick={() =>
            void invoke("open_asset", { id: asset.id, reveal: false }).catch(
              (e) => setError(String(e)),
            )
          }
        >
          ↗
        </button>
        <button
          aria-label="プレイヤーを閉じる"
          title="閉じる"
          onClick={onClose}
        >
          <Icon name="close" />
        </button>
      </div>
      {(error || query.error) && (
        <p role="alert" className="audio-error">
          {error || String(query.error)}
        </p>
      )}
      <audio
        ref={player}
        key={url}
        src={url || undefined}
        autoPlay
        loop={loop}
        preload="metadata"
        onPlay={() => {
          setPlaying(true);
          setError("");
        }}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(e) => setPosition(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => {
          setDuration(
            Number.isFinite(e.currentTarget.duration)
              ? e.currentTarget.duration
              : 0,
          );
        }}
        onEnded={() => {
          setPlaying(false);
          if (canNext && !loop) onNext();
        }}
        onError={() => {
          if (url)
            setError("この音声を再生できません。外部アプリで開いてください。");
        }}
      />
    </section>
  );
}
