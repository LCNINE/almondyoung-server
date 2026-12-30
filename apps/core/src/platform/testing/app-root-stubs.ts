import { DynamicModule } from '@nestjs/common';
import { createCheckpointsForTesting, PermissionCheckpoints } from '@app/authorization';
import { getPublisherToken } from '@app/events';
import { OutboundTenant, outboundTenantForTesting, parseTenantList, TenancyConfig } from '@app/tenancy';
import { INVENTORY_STREAM } from '@packages/event-contracts/streams';

class AppRootStubs {}

const ONE_TENANT = parseTenantList(
  JSON.stringify([{ id: '1', slug: 'one', coreDb: 'core', publicBucket: 'b-one', privateBucket: 'b-one' }]),
);

/**
 * 모듈 하나만 떼어 DI 를 확인하는 스펙에, 앱 루트가 전역으로 주던 것을 대신 준다.
 * 전역 provider 가 새로 생겨 이 스펙들이 못 뜨면 여기에 더한다 — 스펙마다 흩어 두면 하나씩 따로 깨진다.
 */
export function appRootStubs(): DynamicModule {
  const providers = [
    { provide: TenancyConfig, useValue: new TenancyConfig(ONE_TENANT, 'warn') },
    { provide: OutboundTenant, useValue: outboundTenantForTesting() },
    { provide: PermissionCheckpoints, useValue: createCheckpointsForTesting({}) },
    { provide: getPublisherToken(INVENTORY_STREAM.topic.topic), useValue: { enqueue: () => Promise.resolve() } },
  ];
  return { module: AppRootStubs, global: true, providers, exports: providers.map((p) => p.provide) };
}
