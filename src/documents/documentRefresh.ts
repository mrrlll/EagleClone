type Revision = { revision: string; generation: number };

export function createDocumentRefresh<File extends { revision: string }>({
  current,
  read,
  replace,
  onError,
}: {
  current: () => Revision | null;
  read: () => Promise<File>;
  replace: (file: File) => void;
  onError: (error: unknown) => void;
}) {
  let sequence = 0;
  return {
    async check() {
      const request = ++sequence;
      const before = current();
      if (!before) return;
      const isCurrent = () => {
        const after = current();
        return (
          request === sequence &&
          after?.revision === before.revision &&
          after.generation === before.generation
        );
      };
      try {
        const file = await read();
        if (isCurrent() && file.revision !== before.revision) replace(file);
      } catch (error) {
        if (isCurrent()) onError(error);
      }
    },
    cancel() {
      sequence++;
    },
  };
}
