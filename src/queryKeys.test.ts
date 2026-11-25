import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { queryKeys } from "./queryKeys";

describe("query cache keys", () => {
  it("keeps the original tuples for filtered lists and compound keys", () => {
    const filter = { kind: "all", rules: [] };
    expect(queryKeys.assets(filter, "name", false, null)).toEqual([
      "assets",
      filter,
      "name",
      false,
      null,
    ]);
    expect(queryKeys.assetSmartFolderPreview(filter)).toEqual([
      "assets",
      "smartFolderPreview",
      filter,
    ]);
    expect(queryKeys.commandPaletteFolders(undefined)).toEqual([
      "folders",
      "commandPalette",
      undefined,
    ]);
    expect(queryKeys.inspectorDuplicates("asset", 42)).toEqual([
      "jobs",
      "inspectorDuplicates",
      "asset",
      42,
    ]);
  });

  it("keeps prefix invalidation and the separate collection count prefix", async () => {
    const client = new QueryClient();
    const membership = queryKeys.assetCollections("asset");
    const counts = queryKeys.assetCollectionCounts();
    client.setQueryData(membership, []);
    client.setQueryData(counts, []);
    await client.invalidateQueries({
      queryKey: queryKeys.assetCollections(),
      refetchType: "none",
    });
    await client.invalidateQueries({
      queryKey: queryKeys.collectionCounts(),
      refetchType: "none",
    });
    expect(client.getQueryState(membership)?.isInvalidated).toBe(true);
    expect(client.getQueryState(counts)?.isInvalidated).toBe(false);
  });
});
