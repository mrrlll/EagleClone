import type { TextFile } from "../generated/TextFile";
import { invoke, type NativeError } from "../ipc";

/** Keep all operations attached to the original file opened in this editor. */
export function createDocumentSource(id: string, expectedIdentity?: string | null) {
  let identity = expectedIdentity ?? null;
  let initialized = false;
  let refusal: NativeError | null = null;
  function assertOriginal() {
    if (refusal) throw refusal;
  }
  return {
    pin(file: TextFile) {
      if (initialized) return;
      identity ??= file.identity ?? null;
      initialized = true;
    },
    rejectReplacement(error: NativeError) {
      refusal = error;
    },
    replaced: () => refusal !== null,
    async read() {
      assertOriginal();
      return invoke("read_text_file", { id, identity });
    },
    async write(text: string, revision: string | null) {
      assertOriginal();
      return invoke("write_text_file", { id, text, revision, identity });
    },
    async restore(version: string, revision: string) {
      assertOriginal();
      return invoke("restore_document_backup", { id, version, revision, identity });
    },
  };
}
