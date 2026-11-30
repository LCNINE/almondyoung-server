'use client';

import { useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import { Can } from '@/components/auth/can';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  getServerDenyMessage,
  useAddHighlightPhrase,
  useHighlightPhrases,
  useRemoveHighlightPhrase,
} from '@/lib/services/orders';
import { normalizePhrase, phraseError } from '../lib/highlight-phrase';

function PhraseEditor() {
  const phrases = useHighlightPhrases();
  const add = useAddHighlightPhrase();
  const remove = useRemoveHighlightPhrase();
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const pending = add.isPending || remove.isPending;

  const submit = (event: FormEvent) => {
    event.preventDefault();

    if (!phrases.data) {
      return;
    }

    const phrase = normalizePhrase(draft);
    const invalid = phraseError(phrase);

    setError(invalid);

    if (!invalid) {
      add.mutate(phrase, {
        onSuccess: () => setDraft(''),
        onError: (cause) =>
          setError(getServerDenyMessage(cause, '문구를 넣지 못했습니다.')),
      });
    }
  };

  const removePhrase = (id: string) => {
    setError(null);
    remove.mutate(id, {
      onError: (cause) =>
        setError(getServerDenyMessage(cause, '문구를 지우지 못했습니다.')),
    });
  };

  return (
    <div className="grid min-w-0 gap-3">
      {phrases.data ? (
        phrases.data.length > 0 ? (
          <ul className="flex max-h-60 flex-wrap gap-2 overflow-y-auto">
            {phrases.data.map(({ id, phrase }) => (
              <li
                key={id}
                className="inline-flex items-center rounded-md border py-0.5 pr-0.5 pl-2.5 text-sm"
              >
                <span className="min-w-0 break-all">{phrase}</span>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="size-7 max-md:size-10"
                  aria-label={`${phrase} 지우기`}
                  disabled={pending}
                  onClick={() => removePhrase(id)}
                >
                  <X />
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">
            강조할 문구가 없습니다.
          </p>
        )
      ) : phrases.isLoading ? (
        <p className="text-sm text-muted-foreground">
          강조 문구를 불러오는 중입니다.
        </p>
      ) : (
        <div className="flex items-center justify-between gap-2 text-sm">
          <span>강조 문구를 불러오지 못했습니다.</span>
          <Button
            size="sm"
            variant="outline"
            className="max-md:h-10"
            onClick={() => phrases.refetch()}
          >
            다시 불러오기
          </Button>
        </div>
      )}

      <form onSubmit={submit} className="flex gap-2">
        <Input
          aria-label="추가할 문구"
          placeholder="예) 문자"
          className="max-md:h-10"
          value={draft}
          readOnly={pending}
          onChange={(event) => setDraft(event.target.value)}
        />
        <Button
          type="submit"
          variant="outline"
          className="max-md:h-10"
          disabled={pending || !phrases.data}
        >
          추가
        </Button>
      </form>
      {error && (
        <p role="alert" className="text-sm text-[#dc2626]">
          {error}
        </p>
      )}
    </div>
  );
}

export function PhraseDialog() {
  return (
    <Can run={[useAddHighlightPhrase, useRemoveHighlightPhrase]}>
      <Dialog>
        <DialogTrigger asChild>
          <Button size="sm" variant="outline" className="max-md:h-10">
            상세요구사항 특정문구 강조
          </Button>
        </DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>강조할 문구</DialogTitle>
            <DialogDescription>
              이 문구가 들어간 요구사항을 강조합니다.
            </DialogDescription>
          </DialogHeader>
          <PhraseEditor />
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" className="max-md:h-10">
                닫기
              </Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Can>
  );
}
