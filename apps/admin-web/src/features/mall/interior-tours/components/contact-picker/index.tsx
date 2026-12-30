'use client';

import { useState } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  useCreateInteriorTourContact,
  useInteriorTourContacts,
  useUpdateInteriorTourContact,
} from '@/lib/services/products';
import type { InteriorTourContactDto } from '@/lib/types/dto/products';
import { cn } from '@/lib/utils';
import { contactProblem } from '../../form';

type Props = {
  value: string | null;
  onChange: (contact: InteriorTourContactDto | null) => void;
};

type Draft = { name: string; phone: string; email: string };

const EMPTY_DRAFT: Draft = { name: '', phone: '', email: '' };

function toDto(draft: Draft) {
  return { name: draft.name.trim(), phone: draft.phone.trim(), email: draft.email.trim() || null };
}

function digits(text: string): string {
  return text.replace(/\D/g, '');
}

export function ContactPicker({ value, onChange }: Props) {
  const contactsQuery = useInteriorTourContacts();
  const createMutation = useCreateInteriorTourContact();
  const updateMutation = useUpdateInteriorTourContact();

  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [editing, setEditing] = useState<{ id: string } & Draft>();
  const [error, setError] = useState('');

  const contacts = contactsQuery.data ?? [];
  const selected = contacts.find((c) => c.id === value);
  const keyword = search.trim();
  const shown = keyword
    ? contacts.filter(
        (c) => c.name.includes(keyword) || (digits(keyword) !== '' && digits(c.phone).includes(digits(keyword)))
      )
    : contacts;
  const saving = createMutation.isPending || updateMutation.isPending;

  const pick = (contact: InteriorTourContactDto | null) => {
    onChange(contact);
    setOpen(false);
  };

  const register = async () => {
    const problem = contactProblem(draft);

    if (problem) {
      setError(problem);

      return;
    }

    try {
      const created = await createMutation.mutateAsync(toDto(draft));
      setDraft(EMPTY_DRAFT);
      setError('');
      pick(created);
    } catch (e) {
      setError(e instanceof Error ? e.message : '연락처를 등록하지 못했습니다.');
    }
  };

  const saveEdit = async () => {
    if (!editing) {
      return;
    }

    const problem = contactProblem(editing);

    if (problem) {
      setError(problem);

      return;
    }

    try {
      const updated = await updateMutation.mutateAsync({
        id: editing.id,
        dto: toDto(editing),
      });
      setEditing(undefined);
      setError('');

      if (updated.id === value) {
        onChange(updated);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '연락처를 고치지 못했습니다.');
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setEditing(undefined);
        setError('');
      }}
    >
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" className="h-11 w-full justify-start gap-2.5 font-normal">
          {selected ? (
            <>
              <span className="bg-muted flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold">
                {selected.name.slice(0, 1)}
              </span>
              <span className="flex-1 truncate text-left">
                {selected.name} <span className="text-muted-foreground">· {selected.phone}</span>
              </span>
            </>
          ) : (
            <span className="text-muted-foreground flex-1 text-left">
              {contactsQuery.isLoading && value ? '불러오는 중…' : '연락처 없음 (전화 상담 버튼 안 보임)'}
            </span>
          )}
          <ChevronDown className="text-muted-foreground size-4" />
        </Button>
      </PopoverTrigger>

      <PopoverContent align="start" className="w-(--radix-popover-trigger-width) min-w-80 p-1">
        <div className="relative px-1 pt-1">
          <Search className="text-muted-foreground absolute top-[calc(50%+2px)] left-3.5 size-4 -translate-y-1/2" />
          <Input
            aria-label="연락처 찾기"
            placeholder="이름이나 번호로 찾기"
            value={search}
            className="h-9 pl-8 text-sm"
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        <div className="mt-1 flex max-h-64 flex-col overflow-y-auto">
          {!keyword && (
            <button
              type="button"
              onClick={() => pick(null)}
              className={cn(
                'hover:bg-accent text-muted-foreground flex items-center gap-2.5 rounded-sm px-2.5 py-2 text-left text-sm',
                !value && 'bg-accent'
              )}
            >
              <span className="size-7 shrink-0 rounded-full border border-dashed" />
              <span className="flex-1">연락처 없음</span>
              <Check className={cn('size-3.5', value && 'invisible')} />
            </button>
          )}

          {shown.map((c) =>
            editing?.id === c.id ? (
              <form
                key={c.id}
                className="bg-accent/60 flex flex-col gap-2 rounded-sm p-2.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  void saveEdit();
                }}
              >
                <div className="grid grid-cols-2 gap-2">
                  <Input
                    aria-label="연락처 이름"
                    value={editing.name}
                    className="h-8 text-sm"
                    onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                  />
                  <Input
                    aria-label="전화번호"
                    type="tel"
                    value={editing.phone}
                    className="h-8 text-sm"
                    onChange={(e) => setEditing({ ...editing, phone: e.target.value })}
                  />
                </div>
                <Input
                  aria-label="견적 신청 받을 이메일"
                  type="email"
                  placeholder="견적 신청 받을 이메일"
                  value={editing.email}
                  className="h-8 text-sm"
                  onChange={(e) => setEditing({ ...editing, email: e.target.value })}
                />
                <div className="flex items-center gap-2">
                  <span className="text-muted-foreground flex-1 text-xs">
                    매장 {c.tourCount}곳에 같이 바뀝니다
                  </span>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(undefined)}>
                    취소
                  </Button>
                  <Button type="submit" size="sm" disabled={saving}>
                    저장
                  </Button>
                </div>
              </form>
            ) : (
              <div
                key={c.id}
                className={cn('hover:bg-accent flex items-center rounded-sm', c.id === value && 'bg-accent')}
              >
                <button
                  type="button"
                  onClick={() => pick(c)}
                  className="flex min-w-0 flex-1 items-center gap-2.5 px-2.5 py-2 text-left text-sm"
                >
                  <span className="bg-muted flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold">
                    {c.name.slice(0, 1)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{c.name}</span>
                    <span className="text-muted-foreground block text-xs">
                      {c.phone} · 매장 {c.tourCount}곳에서 사용
                      {c.email && <span className="block truncate">{c.email}</span>}
                    </span>
                  </span>
                  <Check className={cn('size-3.5', c.id !== value && 'invisible')} />
                </button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="text-muted-foreground mr-1"
                  onClick={() => {
                    setEditing({ id: c.id, name: c.name, phone: c.phone, email: c.email ?? '' });
                    setError('');
                  }}
                >
                  수정
                </Button>
              </div>
            )
          )}

          {keyword && shown.length === 0 && (
            <p className="text-muted-foreground px-2.5 py-2 text-sm">찾는 연락처가 없습니다. 아래에서 등록하세요.</p>
          )}
        </div>

        <form
          className="mt-1 flex flex-col gap-2 border-t px-1.5 pt-2.5 pb-1"
          onSubmit={(e) => {
            e.preventDefault();
            void register();
          }}
        >
          <span className="text-sm font-semibold">새 연락처 등록</span>
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2">
            <div className="flex flex-col gap-1">
              <Label htmlFor="contact-new-name" className="text-muted-foreground text-xs">
                이름
              </Label>
              <Input
                id="contact-new-name"
                placeholder="예: 홈랩스 대표"
                value={draft.name}
                className="h-8 text-sm"
                onChange={(e) => {
                  setDraft({ ...draft, name: e.target.value });
                  setError('');
                }}
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="contact-new-phone" className="text-muted-foreground text-xs">
                전화번호
              </Label>
              <Input
                id="contact-new-phone"
                type="tel"
                placeholder="예: 010-1234-5678"
                value={draft.phone}
                className="h-8 text-sm"
                onChange={(e) => {
                  setDraft({ ...draft, phone: e.target.value });
                  setError('');
                }}
              />
            </div>
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="contact-new-email" className="text-muted-foreground text-xs">
              견적 신청 받을 이메일
            </Label>
            <Input
              id="contact-new-email"
              type="email"
              placeholder="비우면 온라인 신청을 받지 않습니다"
              value={draft.email}
              className="h-8 text-sm"
              onChange={(e) => {
                setDraft({ ...draft, email: e.target.value });
                setError('');
              }}
            />
          </div>
          {error && <p className="text-destructive text-xs">{error}</p>}
          <Button type="submit" size="sm" disabled={saving}>
            등록하고 고르기
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}
