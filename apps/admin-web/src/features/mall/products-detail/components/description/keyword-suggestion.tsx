'use client';

import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { listNewSeoKeywords } from '../general/basic-information-model';
import type { SearchKeywords } from './product-description-focus-editor';

type Props = {
  keywords: string[];
  searchKeywords?: SearchKeywords;
};

export function KeywordSuggestion({ keywords, searchKeywords }: Props) {
  const words = searchKeywords
    ? listNewSeoKeywords(searchKeywords.text, keywords)
    : keywords;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(words.join(', '));
      toast.success('검색 키워드를 복사했어요.');
    } catch {
      toast.error('복사하지 못했어요. 직접 골라서 복사해 주세요.');
    }
  };

  if (words.length === 0) {
    return (
      <p className="rounded-md border px-3 py-2 text-xs text-gray-600">
        초안에서 고른 검색 키워드가 모두 들어 있어요.
      </p>
    );
  }

  return (
    <div className="flex items-center justify-between gap-3 rounded-md border px-3 py-2">
      <div className="min-w-0 text-xs text-gray-600">
        <p>검색 키워드로 쓸 만한 말이에요.</p>
        <p className="break-words text-sm font-medium text-gray-900">
          {words.join(', ')}
        </p>
      </div>
      {searchKeywords ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => searchKeywords.onAdd(words)}
        >
          검색 키워드에 넣기
        </Button>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void copy()}
        >
          복사하기
        </Button>
      )}
    </div>
  );
}
