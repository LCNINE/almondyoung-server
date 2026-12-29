'use client';

import { Container } from '@/components/admin-ui-experimental/common/container/container';
import { Header } from '@/components/admin-ui-experimental/common/header/header';
import { SeasonThemesTable } from '../components/table';

export default function SeasonThemesTemplate() {
  return (
    <Container>
      <Header
        title="시즌 테마"
        subtitle="정한 기간에만 쇼핑몰 헤더가 바뀌고, 끝나면 기본 모습으로 돌아옵니다. 장바구니와 결제 화면에는 나오지 않습니다."
      />
      <SeasonThemesTable />
    </Container>
  );
}
