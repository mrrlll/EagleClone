import type { SearchRequest } from "./generated/SearchRequest";
import type { Selection } from "./generated/Selection";
import type { TabScope } from "./generated/TabScope";
import { invoke } from "./ipc";

export type FrozenSelection = Extract<Selection, { kind: "frozen" }>;
export type { TabFileLocation } from "./generated/TabFileLocation";

export async function loadTabs<T>(scope: TabScope): Promise<T | null> {
  return (await invoke("load_tabs", { scope })) as T | null;
}

export function saveTabs(
  scope: TabScope,
  state: unknown,
  retainedSelectionKeys?: string[],
) {
  return invoke("save_tabs", { scope, state, retainedSelectionKeys });
}

export async function freezeTabSelection(
  selection: Selection,
  temporary?: boolean,
): Promise<FrozenSelection> {
  const frozen = await invoke("freeze_tab_selection", { selection, temporary });
  if (frozen.kind !== "frozen") {
    throw new Error("一覧タブの選択を固定できませんでした");
  }
  return frozen;
}

export function discardTabSelection(key: string) {
  return invoke("discard_tab_selection", { key });
}

export function tabSelectionMembers(selection: FrozenSelection, ids: string[]) {
  return invoke("tab_selection_members", { selection, ids });
}

export function tabAssetIndex(request: SearchRequest, id: string) {
  return invoke("tab_asset_index", { request, id });
}

export function tabFileLocation(id: string) {
  return invoke("tab_file_location", { id });
}

export function resolveReaderSelection(selection: Selection) {
  return invoke("resolve_reader_selection", { selection });
}

export function openDroppedReaderFile(path: string, owner: string) {
  return invoke("open_dropped_reader_file", { path, owner });
}

export function restoreReaderFile(id: string, owner: string, identity?: string | null) {
  return invoke("restore_reader_file", { id, owner, identity });
}

export function readerFileIdentity(id: string) {
  return invoke("reader_file_identity", { id });
}

export function readerIdentityMatches(
  id: string,
  originalIdentity?: string | null,
  currentIdentity?: string | null,
) {
  return invoke("reader_identity_matches", { id, originalIdentity, currentIdentity });
}

export function countNewReaderSelection(selection: Selection, existingIds: string[]) {
  return invoke("count_new_reader_selection", { selection, existingIds });
}

export function resolveReaderSelectionPage(selection: Selection, offset: number, limit: number) {
  return invoke("resolve_reader_selection_page", { selection, offset, limit });
}

export function countNewDroppedReaderFiles(paths: string[], existingIds: string[]) {
  return invoke("count_new_dropped_reader_files", { paths, existingIds });
}

export function rememberReaderFile(id: string) {
  return invoke("remember_reader_file", { id });
}

export function retainReaderFile(id: string, owner: string) {
  return invoke("retain_reader_file", { id, owner });
}

export function releaseReaderFile(id: string, owner: string) {
  return invoke("release_reader_file", { id, owner });
}

export function openReaderDefault(id: string) {
  return invoke("open_reader_default", { id });
}

export async function readerAudioArtwork(id: string) {
  return Uint8Array.from(await invoke("reader_audio_artwork", { id }));
}

export function moveReaderToWindow(id: string) {
  return invoke("move_reader_to_window", { id });
}

export function ackReaderWindowMove(request: string, loaded: boolean) {
  return invoke("ack_reader_window_move", { request, loaded });
}
