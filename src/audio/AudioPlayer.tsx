import { IconButton } from "../ui/IconButton";
import { queryKeys } from "../queryKeys";
import { formatClock, formatSpokenDuration } from "../format";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";
import { convertFileSrc } from "@tauri-apps/api/core";
import { isUnregistered } from "../externalAsset";
import { openReaderDefault } from "../tabApi";
import { invoke } from "../ipc";
import { Icon } from "../ui/Icon";
import type { Asset } from "../generated/Asset";
import {
  advances,
  nextRepeat,
  setAudioPrefs,
  useAudio,
  type Repeat,
} from "./audioStore";
import { actions } from "../actions";
import "./audio-player.css";
import { Waveform } from "./Waveform";

const repeatLabel: Record<Repeat, string> = {
  off: "リピート：オフ",
  all: "リピート：すべて",
  one: "リピート：1曲",
};
/** Seconds per key on the seek bar (Home and End are the browser's). */
const seekKeys: Record<string, number | undefined> = {
  ArrowLeft: -1,
  ArrowDown: -1,
  ArrowRight: 1,
  ArrowUp: 1,
  PageDown: -10,
  PageUp: 10,
};
const hint = (label: string, key: keyof typeof actions) =>
  `${label}（${actions[key].shortcut}）`;

export function AudioPlayer({
  asset,
  canPrevious,
  canNext,
  onPrevious,
  onNext,
  onLocate,
  onClose,
}: {
  asset: Asset;
  canPrevious: boolean;
  canNext: boolean;
  onPrevious: () => void;
  /** `wrap`: from the last file back to the first (リピート：すべて). */
  onNext: (wrap?: boolean) => void;
  /** Selects the file in the list it was started from. */
  onLocate: () => void;
  onClose: () => void;
}) {
  const player = useRef<HTMLAudioElement>(null);
  const prefs = useAudio((state) => state.prefs);
  const [playing, setPlaying] = useState(false),
    [position, setPosition] = useState(0),
    [duration, setDuration] = useState(0),
    [scrubbing, setScrubbing] = useState(false),
    [remaining, setRemaining] = useState(false),
    [hover, setHover] = useState<{ x: number; seconds: number } | null>(null),
    [error, setError] = useState("");
  const query = useQuery({
    queryKey: queryKeys.audioPlayer(asset.id),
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
  const details = query.data?.info;
  // The waveform comes after the sound starts; until then, a plain bar.
  const peaks = useQuery({
    queryKey: queryKeys.audioWaveform(asset.id),
    queryFn: () => invoke("audio_waveform", { id: asset.id }),
    enabled: !!query.data,
    select: (peaks) => (peaks.length ? peaks : null),
    staleTime: Infinity,
    retry: false,
  }).data;
  const length =
    duration || (details?.duration_ms ?? asset.duration_ms ?? 0) / 1000;
  const continuous = advances(
    prefs,
    duration ? duration * 1000 : (details?.duration_ms ?? asset.duration_ms),
  );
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
    if (!player.current) return;
    player.current.volume = prefs.volume;
    player.current.muted = prefs.muted;
  }, [prefs.volume, prefs.muted, url]);

  function toggle() {
    const audio = player.current;
    if (!audio || !url) return;
    if (audio.paused) void audio.play().catch((e) => setError(String(e)));
    else audio.pause();
  }
  function seekTo(seconds: number) {
    const audio = player.current;
    if (!audio || !duration) return;
    const to = Math.max(0, Math.min(duration, seconds));
    audio.currentTime = to;
    setPosition(to);
  }
  function toggleMute() {
    const { muted, volume } = useAudio.getState().prefs;
    // Unmuting at zero volume would stay silent.
    if (muted || volume === 0)
      setAudioPrefs({ muted: false, volume: volume || 0.5 });
    else setAudioPrefs({ muted: true });
  }
  // Keys pressed in the list reach the player through the store.
  const latest = useRef({ toggle, seekTo, toggleMute, onPrevious, onNext });
  latest.current = { toggle, seekTo, toggleMute, onPrevious, onNext };
  const can = useRef({ canPrevious, canNext });
  can.current = { canPrevious, canNext };
  useEffect(() => {
    const controls = {
      toggle: () => latest.current.toggle(),
      seekBy: (seconds: number) =>
        latest.current.seekTo((player.current?.currentTime ?? 0) + seconds),
      toggleMute: () => latest.current.toggleMute(),
      previous: () => can.current.canPrevious && latest.current.onPrevious(),
      next: () => can.current.canNext && latest.current.onNext(),
      pause: () => player.current?.pause(),
    };
    useAudio.setState({
      controls,
      current: { id: asset.id, playing: false },
    });
    return () => {
      if (useAudio.getState().controls === controls)
        useAudio.setState({ controls: null, current: null });
    };
  }, [asset.id]);
  useEffect(() => {
    useAudio.setState((state) =>
      state.current?.id === asset.id
        ? { current: { id: asset.id, playing } }
        : {},
    );
  }, [asset.id, playing]);

  const progress = length ? Math.min(1, position / length) : 0;
  const quiet = prefs.muted || prefs.volume === 0;
  const title = details?.title || asset.name;
  const subtitle =
    details?.artist ||
    details?.album ||
    (query.isPending ? "音声を準備しています…" : details?.codec?.toUpperCase());
  return (
    <section
      className="audio-player"
      aria-label="音声プレイヤー"
      data-playing={playing || undefined}
    >
      <div className="audio-bar">
        <div className="audio-track">
          <button
            className="audio-art"
            tabIndex={-1}
            aria-hidden="true"
            title="一覧で表示"
            onClick={onLocate}
          >
            {asset.thumbnail ? (
              <img src={convertFileSrc(asset.thumbnail)} alt="" />
            ) : (
              <Icon name="music" />
            )}
          </button>
          <div className="audio-meta">
            <button
              className="audio-title"
              aria-label={`${title}（一覧で表示）`}
              title={`${title}\n一覧で表示`}
              onClick={onLocate}
            >
              {title}
            </button>
            <small>{subtitle}</small>
          </div>
        </div>
        <div className="audio-center">
          <div className="audio-transport">
            <button
              className="audio-mode"
              aria-label="リピート"
              title={repeatLabel[prefs.repeat]}
              aria-pressed={prefs.repeat !== "off"}
              data-repeat={prefs.repeat}
              onClick={() =>
                setAudioPrefs({ repeat: nextRepeat[prefs.repeat] })
              }
            >
              <Icon name={prefs.repeat === "one" ? "repeatOne" : "repeat"} />
            </button>
            <button
              aria-label="前の音声"
              title={hint("前の音声", "audioPrevious")}
              disabled={!canPrevious}
              onClick={onPrevious}
            >
              <Icon name="previous" />
            </button>
            <button
              className="audio-play"
              aria-label={playing ? "一時停止" : "再生"}
              title={hint(playing ? "一時停止" : "再生", "audioToggle")}
              disabled={!url || !!query.error}
              onClick={toggle}
            >
              <Icon name={playing ? "pause" : "play"} />
            </button>
            <button
              aria-label="次の音声"
              title={hint("次の音声", "audioNext")}
              disabled={!canNext}
              onClick={() => onNext()}
            >
              <Icon name="next" />
            </button>
            <button
              className="audio-mode"
              aria-label="連続再生"
              title={
                prefs.autoAdvance == null
                  ? `連続再生：自動（${continuous ? "オン" : "30秒未満はオフ"}）`
                  : `連続再生：${continuous ? "オン" : "オフ"}`
              }
              aria-pressed={continuous}
              disabled={prefs.repeat === "all"}
              onClick={() => setAudioPrefs({ autoAdvance: !continuous })}
            >
              <Icon name="autoplay" />
            </button>
          </div>
          <div className="audio-progress">
            <span className="audio-time">{formatClock(position)}</span>
            <div
              className="audio-seek"
              data-waveform={peaks ? "" : undefined}
              style={{ "--p": progress } as CSSProperties}
              onPointerMove={(e) => {
                const box = e.currentTarget.getBoundingClientRect();
                const x = Math.min(
                  box.width,
                  Math.max(0, e.clientX - box.left),
                );
                setHover({ x, seconds: (x / box.width) * length });
              }}
              onPointerLeave={() => setHover(null)}
            >
              {peaks && <Waveform peaks={peaks} />}
              <input
                aria-label="音声の再生位置"
                aria-valuetext={`${formatSpokenDuration(position)} / ${formatSpokenDuration(length)}`}
                type="range"
                min="0"
                max={duration || 1}
                // Any point under the pointer; the keys move by whole seconds.
                step="any"
                value={Math.min(position, duration || 1)}
                disabled={!duration}
                onPointerDown={() => setScrubbing(true)}
                onPointerUp={() => setScrubbing(false)}
                onLostPointerCapture={() => setScrubbing(false)}
                onKeyDown={(e) => {
                  const delta = seekKeys[e.key];
                  if (!delta) return;
                  e.preventDefault();
                  seekTo(position + delta);
                }}
                onChange={(e) => seekTo(Number(e.target.value))}
              />
              {hover && duration > 0 && (
                <span
                  className="audio-hover"
                  style={{ left: hover.x }}
                  aria-hidden="true"
                >
                  {formatClock(hover.seconds)}
                </span>
              )}
            </div>
            <button
              className="audio-time"
              aria-label={remaining ? "残り時間" : "長さ"}
              title={remaining ? "長さを表示" : "残り時間を表示"}
              onClick={() => setRemaining(!remaining)}
            >
              {remaining
                ? `-${formatClock(length - position)}`
                : formatClock(length)}
            </button>
          </div>
        </div>
        <div className="audio-options">
          <button
            aria-label={quiet ? "ミュートを解除" : "ミュート"}
            title={hint(quiet ? "ミュートを解除" : "ミュート", "audioMute")}
            aria-pressed={prefs.muted}
            onClick={toggleMute}
          >
            <Icon
              name={
                quiet
                  ? "volumeMute"
                  : prefs.volume < 0.5
                    ? "volumeLow"
                    : "volume"
              }
            />
          </button>
          <input
            className="audio-volume"
            aria-label="音声の音量"
            aria-valuetext={`${Math.round((prefs.muted ? 0 : prefs.volume) * 100)}%`}
            type="range"
            min="0"
            max="1"
            step="0.05"
            value={prefs.muted ? 0 : prefs.volume}
            style={{ "--p": prefs.muted ? 0 : prefs.volume } as CSSProperties}
            onChange={(e) =>
              setAudioPrefs({ volume: Number(e.target.value), muted: false })
            }
          />
          <span className="audio-divider" aria-hidden="true" />
          <IconButton
            icon="popout"
            label="音声を外部アプリで開く"
            title="外部アプリで開く"
            onClick={() => {
              const opened = isUnregistered(asset.id)
                ? openReaderDefault(asset.id)
                : invoke("open_asset", { id: asset.id, reveal: false });
              void opened.catch((error) => setError(String(error)));
            }}
          />
          <IconButton
            icon="close"
            label="プレイヤーを閉じる"
            title="閉じる"
            onClick={onClose}
          />
        </div>
        {(error || query.error) && (
          <p role="alert" className="audio-error">
            {error || String(query.error)}
          </p>
        )}
      </div>
      <audio
        ref={player}
        key={url}
        src={url || undefined}
        autoPlay
        loop={prefs.repeat === "one"}
        preload="metadata"
        onPlay={() => {
          setPlaying(true);
          setError("");
        }}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(e) => {
          if (!scrubbing) setPosition(e.currentTarget.currentTime);
        }}
        onLoadedMetadata={(e) => {
          setDuration(
            Number.isFinite(e.currentTarget.duration)
              ? e.currentTarget.duration
              : 0,
          );
        }}
        onEnded={() => {
          setPlaying(false);
          if (!continuous) return;
          if (canNext) onNext();
          else if (prefs.repeat === "all") onNext(true);
        }}
        onError={() => {
          if (url)
            setError("この音声を再生できません。外部アプリで開いてください。");
        }}
      />
    </section>
  );
}
