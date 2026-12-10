'use client';

import { Container } from '@/components/admin-ui-experimental/common/container/container';
import { Header } from '@/components/admin-ui-experimental/common/header/header';
import { CustomerPurchaseTable } from '../components/customer-purchase-table';

export default function CustomerPurchaseListTemplate() {
  return (
    <Container>
      <Header title="고객 구매 현황" />
      <CustomerPurchaseTable />
    </Container>
  );
}
