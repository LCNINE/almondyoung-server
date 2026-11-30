'use client';

import { Suspense } from 'react';
import { Container } from '@/components/admin-ui-experimental/common/container/container';
import { Header } from '@/components/admin-ui-experimental/common/header/header';
import { OutboundBatchesTable } from '../components/table';

export default function OutboundBatchesTemplate() {
  return (
    <Container>
      <Header
        title="4-2 출고 진행"
        subtitle="현장이 배치마다 어디까지 했는지 봐요."
      />
      <Suspense
        fallback={
          <p className="py-8 text-center text-sm text-muted-foreground">
            로딩 중...
          </p>
        }
      >
        <OutboundBatchesTable />
      </Suspense>
    </Container>
  );
}
