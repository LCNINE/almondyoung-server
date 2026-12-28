import type { ReactNode } from 'react';
import { Container } from '@/components/admin-ui-experimental/common/container';
import { Header } from '@/components/admin-ui-experimental/common/header';

export function EditorCard({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <Container className="bg-background">
      <Header title={title} />
      <div className="flex flex-col gap-5 px-6 pb-6">{children}</div>
    </Container>
  );
}

export function RequiredMark() {
  return <span className="ml-0.5 text-destructive">*</span>;
}
