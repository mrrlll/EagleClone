import * as Dialog from "@radix-ui/react-dialog";
import { useState } from "react";
import { moveSection, type Section } from "./sectionOrder";
import type { InspectorSettings } from "../generated/InspectorSettings";

export function InspectorLayoutDialog({
  entries,
  hidden,
  onClose,
  onSave,
}: {
  entries: Section[];
  hidden: string[];
  onClose: () => void;
  onSave: (settings: InspectorSettings) => Promise<void>;
}) {
  const [order, setOrder] = useState(() => entries.map(([id]) => id));
  const [checked, setChecked] = useState(hidden);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const names = new Map(entries);
  async function save() {
    setBusy(true);
    setError("");
    try {
      await onSave({ order, hidden: checked });
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content className="dialog-content inspector-layout-dialog">
          <Dialog.Title>表示する項目</Dialog.Title>
          <Dialog.Description>
            項目をドラッグするか、矢印ボタンで並べ替えられます。
          </Dialog.Description>
          <ul>
            {order.map((id, index) => (
              <li
                key={id}
                draggable={!busy}
                onDragStart={(event) =>
                  event.dataTransfer.setData("text/plain", id)
                }
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault();
                  setOrder((current) =>
                    moveSection(
                      current,
                      event.dataTransfer.getData("text/plain"),
                      id,
                    ),
                  );
                }}
              >
                <label>
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={!checked.includes(id)}
                    onChange={(event) =>
                      setChecked(
                        event.target.checked
                          ? checked.filter((key) => key !== id)
                          : [...checked, id],
                      )
                    }
                  />
                  {names.get(id)}
                </label>
                <button
                  type="button"
                  aria-label={names.get(id) + "を上へ"}
                  disabled={busy || index === 0}
                  onClick={() =>
                    setOrder(moveSection(order, id, order[index - 1]))
                  }
                >
                  ↑
                </button>
                <button
                  type="button"
                  aria-label={names.get(id) + "を下へ"}
                  disabled={busy || index === order.length - 1}
                  onClick={() =>
                    setOrder(moveSection(order, id, order[index + 1]))
                  }
                >
                  ↓
                </button>
              </li>
            ))}
          </ul>
          {error && <p role="alert">{error}</p>}
          <footer>
            <button type="button" disabled={busy} onClick={onClose}>
              キャンセル
            </button>
            <button type="button" disabled={busy} onClick={() => void save()}>
              保存
            </button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
