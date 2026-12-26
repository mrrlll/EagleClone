export type ReaderHandle = {
  flush: () => boolean | Promise<boolean>;
  escape?: () => boolean;
};
