import { toProductInfoRows } from '@packages/product-description';
import { PRODUCT_INFO_FIELDS } from '../general/basic-information-model';
import type { ProductInfoDraft } from './product-info-fill';

const LABELS = new Map<string, string>([
  ['brand', '브랜드'],
  ...PRODUCT_INFO_FIELDS.map(({ key, label }) => [key, label] as const),
]);

export function ProductInfoDetails({ info }: { info: ProductInfoDraft }) {
  return (
    <div className="pd-layout pd-info">
      <details className="pd-fold">
        <summary>
          <h3>상품정보</h3>
        </summary>
        <div>
          <table>
            <tbody>
              {toProductInfoRows({
                ...info.productInfo,
                brand: info.brand,
              }).map(({ key, value }) => (
                <tr key={key}>
                  <th scope="row">{LABELS.get(key)}</th>
                  <td>{value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
