/**
 * 상품 하나로 재고 전송 점검 (#1246). 사용법은 README.md.
 * 🔴 `--send` 가 없으면 읽기 전용이다. `--send` 는 실제 스토어의 재고를 바꾼다.
 */
if (!process.argv.includes('--send')) process.env.NAVER_READ_ONLY = 'true';

import { HttpService } from '@nestjs/axios';
import axios from 'axios';
import { NaverAuthService } from '../../../apps/channel-adapter/src/adapters/naver/clients/naver-auth.client';
import { NaverProductClient } from '../../../apps/channel-adapter/src/adapters/naver/clients/naver-product.client';
import { NaverStockWriter } from '../../../apps/channel-adapter/src/services/market-stock/naver-stock.writer';
import type { NaverOriginProduct } from '../../../apps/channel-adapter/src/zods/naver/naver.product.zod';
import { changedPaths, unexpectedChanges, type Change, type SendTarget } from './product-diff';

const USAGE = '사용법: stock.ts --origin=<원상품번호> --item=<옵션 ID 또는 채널상품번호> --quantity=<0~9999> [--send]';

function argValue(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

function readArgs(): { origin: string; item: string; quantity: number; send: boolean } {
  const origin = argValue('origin') ?? '';
  const item = argValue('item') ?? '';
  const quantity = argValue('quantity') ?? '';
  if (!/^\d+$/.test(origin) || !/^\d+$/.test(item) || !/^\d{1,4}$/.test(quantity)) {
    console.error(USAGE);
    process.exit(2);
  }
  const send = process.argv.includes('--send');
  if (send && process.env.NAVER_READ_ONLY === 'true') {
    console.error(
      '셸에 NAVER_READ_ONLY=true 가 켜져 있어 --send 를 하지 않는다. 정말 보내려면 먼저 끈다(unset NAVER_READ_ONLY).',
    );
    process.exit(2);
  }
  return { origin, item, quantity: Number(quantity), send };
}

/** 보낼 자리의 지금 수량 — 옵션이면 그 옵션, 상품이면 상품의 것. */
function currentQuantity(product: NaverOriginProduct, target: SendTarget): unknown {
  if (target.kind === 'product') return product.stockQuantity;
  const optionInfo = product.detailAttribute.optionInfo;
  const options = target.kind === 'combination' ? optionInfo?.optionCombinations : optionInfo?.optionStandards;
  return options?.find((option) => option.id === target.id)?.stockQuantity;
}

function describeChange({ path, before, after }: Change): string {
  const show = (value: unknown) => (value === undefined ? '(없음)' : JSON.stringify(value));
  return `  ${path}: ${show(before)} → ${show(after)}`;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function main(): Promise<void> {
  const { origin, item, quantity, send } = readArgs();
  const http = new HttpService(axios.create());
  const client = new NaverProductClient(http, new NaverAuthService(http));
  const writer = new NaverStockWriter(client);

  const before = await client.getOriginProduct(origin);
  const { write, unsupported } = await writer.prepare(origin, [{ channelItemId: item, quantity }]);
  console.log(`판매 상태: ${before.statusType}`);

  const [prepared] = write.sends;
  if (!prepared) {
    console.log(`못 보냄: ${unsupported.map(({ reason }) => reason).join(', ')}`);
    if (send) process.exitCode = 1;
    return;
  }
  const { target } = prepared;
  const where = target.kind === 'product' ? '상품 재고' : `옵션 재고(${target.kind}, usable=${target.usable})`;
  console.log(`보낼 곳: ${where}`);
  console.log(`지금 수량: ${String(currentQuantity(before, target))} → 보낼 수량: ${quantity}`);
  if (write.wasOutOfStock && quantity > 0) console.log('품절 상품이다 — 보낸 뒤에도 품절이면 change-status 로 푼다.');

  if (!send) {
    console.log('읽기만 했다. 실제로 보내려면 --send 를 붙인다.');
    return;
  }

  // 쓰기가 던져도 일부가 반영됐을 수 있다 — 어느 쪽이든 다시 조회해 비교한다.
  try {
    await writer.write(write);
    console.log('보냈다.');
  } catch (error) {
    console.error(`보내다 실패했다: ${describeError(error)}`);
    process.exitCode = 1;
  }

  let after: NaverOriginProduct;
  try {
    after = await client.getOriginProduct(origin);
  } catch (error) {
    console.error(`🔴 보낸 뒤 다시 조회하지 못했다: ${describeError(error)}`);
    console.error('재고가 이미 바뀌었을 수 있다 — 판매자센터에서 수량·가격·판매 상태를 확인한다.');
    process.exitCode = 1;
    return;
  }
  console.log(`판매 상태: ${after.statusType}, 수량: ${String(currentQuantity(after, target))}`);
  const changes = changedPaths(before, after);
  console.log(changes.length ? `바뀐 칸:\n${changes.map(describeChange).join('\n')}` : '바뀐 칸 없음');

  const unexpected = unexpectedChanges(changes, before, target);
  if (unexpected.length) {
    console.error(`🔴 보낸 재고와 판매 상태 말고 바뀐 칸이 있다:\n${unexpected.map(describeChange).join('\n')}`);
    if (unexpected.some(({ path }) => path.endsWith('.stockQuantity'))) {
      console.error('다른 옵션의 재고는 그 순간 주문이 들어왔거나 다른 도구가 재고를 바꿔도 달라진다 — 먼저 확인한다.');
    }
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error(describeError(error));
  process.exit(1);
});
