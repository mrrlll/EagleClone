import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "../ipc";
import type { PluginSettings } from "../generated/PluginSettings";

export function usePluginSettings() {
  return useQuery({
    queryKey: ["plugin-settings"],
    queryFn: () => invoke("plugin_settings"),
    staleTime: Infinity,
  });
}

/** Saving changes which files are listed, so every list is refreshed. */
export function useSavePluginSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (settings: PluginSettings) =>
      invoke("save_plugin_settings", { settings }),
    onSuccess: () => qc.invalidateQueries(),
  });
}
