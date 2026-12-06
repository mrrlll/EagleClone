/** Keep cache prefixes and subkeys aligned between queries and invalidation. */
function key<const Prefix extends readonly string[]>(...prefix: Prefix) {
  return <const Parts extends readonly unknown[]>(...parts: Parts) =>
    [...prefix, ...parts] as const;
}

const assets = key("assets");
const folders = key("folders");
const jobs = key("jobs");

export const queryKeys = {
  assetCollections: key("assetCollections"),
  assetPalette: key("assetPalette"),
  assets,
  audioPlayer: key("audio-player"),
  audioWaveform: key("audio-waveform"),
  cache: key("cache"),
  capturePending: key("capture-pending"),
  collectionCounts: key("collectionCounts"),
  collections: key("collections"),
  collector: key("collector"),
  collectorFolder: key("collectorFolder"),
  collectorSources: key("collectorSources"),
  documentBackups: key("document-backups"),
  duplicatePage: key("duplicatePage"),
  folderCover: key("folder-cover"),
  folders,
  fontInfo: key("font-info"),
  hoverPreview: key("hover-preview"),
  inspectorAnnotationLayer: key("inspectorAnnotationLayer"),
  inspectorAnnotations: key("inspectorAnnotations"),
  inspectorDetails: key("inspectorDetails"),
  inspectorDocumentImages: key("inspectorDocumentImages"),
  inspectorExpanded: key("inspectorExpanded"),
  jobs,
  linkReviewCount: key("linkReviewCount"),
  linkReviews: key("linkReviews"),
  operations: key("operations"),
  pluginLogs: key("pluginLogs"),
  plugins: key("plugins"),
  preview: key("preview"),
  relatedTags: key("relatedTags"),
  selectionFormats: key("selectionFormats"),
  selectionViewerIds: key("selectionViewerIds"),
  selectionInfo: key("selectionInfo"),
  selectionPreview: key("selectionPreview"),
  selectionSummary: key("selectionSummary"),
  serialRelinkAvailable: key("serialRelinkAvailable"),
  singleAsset: key("singleAsset"),
  sources: key("sources"),
  tagFavorites: key("tagFavorites"),
  tagGroups: key("tagGroups"),
  tags: key("tags"),
  assetViewCounts: () => assets("viewCounts"),
  assetSmartFolderPreview: <T>(filter: T) =>
    assets("smartFolderPreview", filter),
  assetCollectionCounts: () => assets("collectionCounts"),
  commandPaletteFolders: <T>(sources: T) => folders("commandPalette", sources),
  inspectorDuplicates: (id: string, modified: number) =>
    jobs("inspectorDuplicates", id, modified),
};
