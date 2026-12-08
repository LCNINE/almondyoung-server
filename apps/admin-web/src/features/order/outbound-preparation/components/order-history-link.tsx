import { ExternalLink } from 'lucide-react';

// 같은 주문일자·판매처의 주문내역을 새 탭에 연다
export function OrderHistoryLink({ href }: { href: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex h-7 items-center gap-1 rounded-md border border-primary bg-white px-2.5 text-xs font-medium text-primary hover:bg-primary/5 max-md:h-10 max-md:text-sm"
    >
      주문내역에서 보기
      <ExternalLink aria-hidden className="size-3.5" />
      <span className="sr-only">(새 탭)</span>
    </a>
  );
}
