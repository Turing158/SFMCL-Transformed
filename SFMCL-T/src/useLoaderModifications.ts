import { useMemo } from "react";
import {
  activeLoaderModificationPaths,
  loaderModificationPathKey,
} from "./loaderModify";
import { useTaskSelector } from "./tasks";
import type { Version } from "./types";

export function useLoaderModifications() {
  const signature = useTaskSelector((tasks) =>
    JSON.stringify(activeLoaderModificationPaths(tasks.jobs)),
  );
  return useMemo(() => {
    const paths = new Set<string>(JSON.parse(signature));
    return {
      signature,
      isModifying: (version: Pick<Version, "path">) =>
        paths.has(loaderModificationPathKey(version.path)),
    };
  }, [signature]);
}
