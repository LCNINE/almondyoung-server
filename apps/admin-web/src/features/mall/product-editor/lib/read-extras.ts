import { products } from '@/lib/api/domains';
import type { VersionExtras } from '../model/editor-diff';
import type { LoadedVersion } from './save-plan';

export function readExtras(
  masterId: string,
  versionId: string
): Promise<VersionExtras & Pick<LoadedVersion, 'version'>> {
  return Promise.all([
    products.versions.getAddons(masterId, versionId),
    products.pricing.versions.getQuantityDiscount(masterId, versionId),
    products.versions.getById(masterId, versionId),
  ]).then(([addons, discount, version]) => ({
    version,
    addons,
    discount,
    requiresMembership: version.purchaseConstraint?.requiresMembership ?? false,
  }));
}
