/**
 * 옵션 하나로 재고 전송 점검 (#1246). 사용법은 README.md.
 * 🔴 `--send` 가 없으면 읽기 전용이다. `--send` 는 실제 스토어의 재고를 바꾼다.
 */
if (!process.argv.includes('--send')) process.env.COUPANG_READ_ONLY = 'true';

import { HttpService } from '@nestjs/axios';
import axios from 'axios';
import { CoupangProductClient } from '../../../apps/channel-adapter/src/adapters/coupang/clients/coupang-product.client.service';
import type { CoupangVendorItemStock } from '../../../apps/channel-adapter/src/zods/coupang';

const USAGE = '사용법: stock.ts --item=<vendorItemId> --quantity=<0~9999> [--send]';

function argValue(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

function readArgs(): { item: string; quantity: number; send: boolean } {
  const item = argValue('item') ?? '';
  const quantity = argValue('quantity') ?? '';
  if (!/^\d+$/.test(item) || !/^\d{1,4}$/.test(quantity)) {
    console.error(USAGE);
    process.exit(2);
  }
  const send = process.argv.includes('--send');
  if (send && process.env.COUPANG_READ_ONLY === 'true') {
    console.error(
      '셸에 COUPANG_READ_ONLY=true 가 켜져 있어 --send 를 하지 않는다. 정말 보내려면 먼저 끈다(unset COUPANG_READ_ONLY).',
    );
    process.exit(2);
  }
  return { item, quantity: Number(quantity), send };
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function main(): Promise<void> {
  const { item, quantity, send } = readArgs();
  const client = new CoupangProductClient(new HttpService(axios.create()));

  const before = await client.getStock(item);
  console.log(`지금 수량: ${before.amountInStock} → 보낼 수량: ${quantity}`);
  console.log(`판매가: ${before.salePrice}, 판매 여부(onSale): ${before.onSale}`);

  if (!send) {
    console.log('읽기만 했다. 실제로 보내려면 --send 를 붙인다.');
    return;
  }

  // 쓰기가 던져도 반영됐을 수 있다 — 어느 쪽이든 다시 조회해 비교한다.
  try {
    await client.updateStock(item, quantity);
    console.log('보냈다.');
  } catch (error) {
    console.error(`보내다 실패했다: ${describeError(error)}`);
    process.exitCode = 1;
  }

  let after: CoupangVendorItemStock;
  try {
    after = await client.getStock(item);
  } catch (error) {
    console.error(`🔴 보낸 뒤 다시 조회하지 못했다: ${describeError(error)}`);
    console.error('재고가 이미 바뀌었을 수 있다 — WING 에서 수량·판매가·판매 상태를 확인한다.');
    process.exitCode = 1;
    return;
  }
  console.log(`수량: ${before.amountInStock} → ${after.amountInStock}`);
  console.log(`판매가: ${before.salePrice} → ${after.salePrice}`);
  console.log(`판매 여부(onSale): ${before.onSale} → ${after.onSale}`);

  if (after.amountInStock !== quantity) {
    console.log(
      `⚠️ 다시 읽은 수량(${after.amountInStock})이 보낸 수량(${quantity})과 다르다 — 반영되지 않았거나, 그사이 주문이 들어왔을 수 있다.`,
    );
  }
  if (after.salePrice !== before.salePrice) {
    console.error('🔴 재고만 보냈는데 판매가가 바뀌었다.');
    process.exitCode = 1;
  }
  if (after.onSale !== before.onSale) console.log('판매 여부가 바뀌었다 — 보낸 수량과 함께 적어 둔다.');
}

main().catch((error: unknown) => {
  console.error(describeError(error));
  process.exit(1);
});
