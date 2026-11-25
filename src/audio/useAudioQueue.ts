import { useEffect, useRef, useState } from "react";
import type { Asset } from "../generated/Asset";
import {
  useExplorerStore,
  type ExplorerPaneId,
} from "../explorer/explorerStore";
import type { ExplorerPaneModel } from "../explorer/useExplorerPane";
import { notify } from "../app/useNotifications";
import { useAudio } from "./audioStore";

export type PlayingAudio = {
  asset: Asset;
  serial: number;
  /** The list it was started from (「一覧で表示」). */
  paneId: ExplorerPaneId;
};

/**
 * The sound in the player and the queue it moves through: the audio files of
 * the list it was started from.
 */
export function useAudioQueue(
  explorers: Record<ExplorerPaneId, ExplorerPaneModel>,
  /** The active list: a file changed there is updated in the player. */
  items: Asset[],
) {
  const [playing, setPlaying] = useState<PlayingAudio | null>(null);
  const queue = useRef<Asset[]>([]);
  const serial = useRef(0);
  useEffect(() => {
    if (!playing) return;
    const fresh = items.find((item) => item.id === playing.asset.id);
    if (fresh && JSON.stringify(fresh) !== JSON.stringify(playing.asset))
      setPlaying({ ...playing, asset: fresh });
  }, [items, playing]);
  /** Plays `asset` from `pane`; the same file again goes on where it is. */
  function play(asset: Asset, pane: ExplorerPaneModel) {
    const audio = useAudio.getState();
    // Started otherwise than with Space or Enter: Escape leaves it be.
    useAudio.setState({ keyed: false });
    if (playing?.asset.id === asset.id && audio.controls) {
      // The same file again goes on from where it is, not from the start.
      if (!audio.current?.playing) audio.controls.toggle();
      return;
    }
    const files = pane.items.filter((item) => item.kind === "audio");
    queue.current = files.some((item) => item.id === asset.id)
      ? files
      : [asset];
    setPlaying({
      asset,
      serial: ++serial.current,
      paneId: pane.id,
    });
  }
  function navigate(delta: number, wrap = false) {
    if (!playing) return;
    const list = queue.current;
    const index = list.findIndex((item) => item.id === playing.asset.id);
    const next =
      list[wrap ? (index + delta + list.length) % list.length : index + delta];
    if (next)
      setPlaying({
        ...playing,
        asset: next,
        serial: ++serial.current,
      });
  }
  /** Selects the sounding file in the list it was started from. */
  function locate() {
    if (!playing) return;
    const pane = explorers[playing.paneId];
    const index = pane.items.findIndex((item) => item.id === playing.asset.id);
    if (index < 0) {
      notify("いまの一覧には、再生中のファイルがありません");
      return;
    }
    useExplorerStore.getState().activate(pane.id);
    pane.selectAsset(playing.asset, index);
    pane.canvas.current?.focusItem(index, playing.asset.id);
  }
  const index = playing
    ? queue.current.findIndex((item) => item.id === playing.asset.id)
    : -1;
  return {
    playing,
    play,
    navigate,
    locate,
    close: () => setPlaying(null),
    canPrevious: index > 0,
    canNext: index >= 0 && index < queue.current.length - 1,
  };
}
