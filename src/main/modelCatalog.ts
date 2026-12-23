/**
 * The model list ships with the app (src/shared/modelCatalog.json).
 *
 * Upstream's file of this name fetches a newer list from its own repo. Our
 * filter leaves it out (tools/upstream/filter.cjs) and this one takes its place.
 * A null catalog is what callers already read as "keep the list in this build".
 */
import type { ModelCatalog } from '../shared/modelCatalogPayload';

export interface RemoteCatalogResult {
  catalog: ModelCatalog | null;
  fetchedAt: number;
  stale: boolean;
}

export async function loadModelCatalog(
  _cachePath: string,
  _opts: { force?: boolean } = {}
): Promise<RemoteCatalogResult> {
  return { catalog: null, fetchedAt: 0, stale: true };
}
