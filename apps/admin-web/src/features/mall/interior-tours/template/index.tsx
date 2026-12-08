'use client';

import { Container } from '@/components/admin-ui-experimental/common/container/container';
import { Header } from '@/components/admin-ui-experimental/common/header/header';
import { ToursTable } from '../components/tours-table';

export default function InteriorToursTemplate() {
  return (
    <Container>
      <Header
        title="인테리어"
        subtitle="스토어프론트 인테리어 메뉴에 보이는 매장 사진과 투어 사이트를 관리합니다."
      />
      <ToursTable />
    </Container>
  );
}
