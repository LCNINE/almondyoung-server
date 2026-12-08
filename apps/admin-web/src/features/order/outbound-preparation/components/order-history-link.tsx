import { ExternalLink } from 'lucide-react';

// 이 줄의 상자에 든 주문만 주문내역에서 새 탭으로 연다
export function OrderHistoryLink({ href }: { href: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex h-7 items-center gap-1 rounded-md border border-[#1c84c6] bg-white px-2.5 text-xs font-medium text-[#1c84c6] hover:bg-[#1c84c6]/5 max-md:h-10 max-md:text-sm"
    >
      주문내역에서 보기
      <ExternalLink aria-hidden className="size-3.5" />
      <span className="sr-only">(새 탭)</span>
    </a>
  );
}
