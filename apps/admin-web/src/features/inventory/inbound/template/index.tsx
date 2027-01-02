import { Container } from '@/components/admin-ui-experimental/common/container/container';
import { Header } from '@/components/admin-ui-experimental/common/header/header';
import { PendingTab } from '../components/pending-tab';

export default function InboundTemplate() {
  return (
    <Container>
      <Header
        title="입고 대기"
        subtitle="주문해 두고 아직 다 받지 못한 발주입니다."
      />

      <PendingTab />
    </Container>
  );
}
