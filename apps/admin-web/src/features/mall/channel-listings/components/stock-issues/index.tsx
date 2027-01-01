'use client';

import { useState } from 'react';
import { LIST_LINK, LIST_TABLE } from '@/components/common/list-styles';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { MarketStockIssue } from '@/lib/api/domains/channel/market-stock-issues.shape';
import { issueLines } from './display';

type Props = {
  issues: MarketStockIssue[];
  /** 고른 상품으로 목록을 검색한다 */
  onSelect: (channelItemId: string) => void;
};

/** 목록은 페이지로 나뉘어 문제 있는 줄을 찾기 어렵다. 여기서 골라 바로 간다. 문제가 없으면 아무것도 그리지 않는다. */
export function StockIssues({ issues, onSelect }: Props) {
  const [open, setOpen] = useState(false);
  if (issues.length === 0) return null;

  return (
    <>
      <button
        type="button"
        className="ml-1.5 font-bold text-[#c20000] hover:underline"
        onClick={() => setOpen(true)}
      >
        재고 전송 문제 {issues.length.toLocaleString('ko-KR')}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>재고 전송 문제</DialogTitle>
          </DialogHeader>
          <div className="max-h-[60vh] overflow-y-auto text-[13px]">
            <table className={LIST_TABLE}>
              <thead>
                <tr>
                  <th scope="col" className="w-[30%]">
                    채널 상품 ID
                  </th>
                  <th scope="col">이유</th>
                </tr>
              </thead>
              <tbody>
                {issues.map((issue) => (
                  <tr key={issue.channelItemId}>
                    <td className="text-center">
                      <button
                        type="button"
                        className={LIST_LINK}
                        onClick={() => {
                          setOpen(false);
                          onSelect(issue.channelItemId);
                        }}
                      >
                        {issue.channelItemId}
                      </button>
                    </td>
                    <td className="break-words">
                      {issueLines(issue).map((line) => (
                        <div key={line}>{line}</div>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
