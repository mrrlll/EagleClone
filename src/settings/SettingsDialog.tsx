import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { AppDialog, FieldError, useSubmit } from "../dialogs/AppDialog";
import { Icon } from "../ui/Icon";
import { Tabs } from "../ui/Tabs";
import type { AppSettings } from "../generated/AppSettings";
import { categories, matchCategories, type Edit } from "./categories";
import { sameSettings, useSettings, withValue } from "./settingsStore";
import "./settings.css";

/**
 * 環境設定, after Eagle: categories and a search box on the left, rounded
 * groups on the right, 「変更を保存」 and 「適用」 at the bottom. Edits stay
 * here until applied; closing without saving drops them.
 */
export function SettingsDialog({
  onError,
}: {
  onError: (message: string) => void;
}) {
  const { open, category, saved, close, save } = useSettings();
  const [draft, setDraft] = useState<AppSettings>(saved);
  const [query, setQuery] = useState("");
  const { busy, error, setError, run } = useSubmit();
  // Each opening starts from what is saved.
  useEffect(() => {
    if (!open) return;
    setDraft(useSettings.getState().saved);
    setQuery("");
    setError("");
  }, [open]);
  const shown = matchCategories(query);
  const current =
    shown.find((c) => c.id === category) ??
    shown[0] ??
    categories.find((c) => c.id === category)!;
  const edit: Edit = (section, key, value) =>
    setDraft((d) => withValue(d, section, key, value));
  function apply(andClose: boolean) {
    return run(async () => {
      if (!sameSettings(draft, saved)) setDraft(await save(draft));
      if (andClose) close();
    });
  }
  return (
    <AppDialog
      open={open}
      onClose={close}
      busy={busy}
      className="settings-dialog"
      aria-describedby={undefined}
    >
      <nav className="settings-nav" aria-label="環境設定のカテゴリ">
        <Dialog.Title>環境設定</Dialog.Title>
        <label className="settings-search">
          <Icon name="search" />
          <input
            type="search"
            placeholder="検索..."
            aria-label="環境設定を検索"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <Tabs
          className="settings-categories"
          buttonType="button"
          value={current.id}
          onChange={(category) => useSettings.setState({ category })}
          items={shown.map((c) => ({
            id: c.id,
            className: c.divider ? "divided" : undefined,
            label: (
              <>
                <Icon name={c.icon} />
                <span>{c.label}</span>
              </>
            ),
          }))}
        >
          {!shown.length && (
            <p className="settings-note">一致する設定はありません</p>
          )}
        </Tabs>
      </nav>
      <div className="settings-main" role="tabpanel" aria-label={current.label}>
        <header>
          <h2>{current.label}</h2>
          <Dialog.Close asChild>
            <button type="button" aria-label="環境設定を閉じる">
              <Icon name="close" />
            </button>
          </Dialog.Close>
        </header>
        <div className="settings-body">
          {current.render({
            draft,
            edit,
            editLayout: (patch) =>
              setDraft((value) => ({ ...value, ...patch })),
            onError,
          })}
        </div>
        <footer>
          <FieldError message={error} className="settings-error" />
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => void apply(true)}
          >
            変更を保存
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void apply(false)}
          >
            適用
          </button>
        </footer>
      </div>
    </AppDialog>
  );
}
