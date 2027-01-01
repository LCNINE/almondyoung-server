'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Save } from 'lucide-react';
import type { ProductInfoSuggestion } from '@packages/product-description';
import { BlockedNote } from '@/components/auth/blocked-note';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { usePermissionCheck } from '@/hooks/use-permission';
import type { DescriptionLayout } from '@/lib/services/products/products-detail.types';
import { useHoldReopen } from '../../../product-editor/lib/hold-reopen';
import { useReportWork, type ReportWork } from '../../../use-report-work';
import { AiDraftButton, MAX_AI_DRAFT_IMAGES } from './ai-draft-button';
import { AiPromptDialog } from './ai-prompt-dialog';
import { AiPromptSelect, BUILTIN_PRESET_VALUE } from './ai-prompt-select';
import { type Confirmation, ConfirmDialog } from './confirm-dialog';
import { MarkdownImageUploadButton } from './markdown-image-upload-button';
import { ProductDescriptionPreview } from './product-description-preview';
import { KeywordSuggestion } from './keyword-suggestion';
import { insertAtCursor } from './product-description-insert';
import { ProductInfoFields } from './product-info-fields';
import {
  type ProductInfoDraft,
  type ProductInfoDraftKey,
  fillEmptyProductInfo,
  toProductInfoSaveDto,
} from './product-info-fill';
import {
  SELECTED_PRESET_STORAGE_KEY,
  useAiPromptPresets,
} from './use-ai-prompt-presets';

export type SearchKeywords = {
  text: string;
  onAdd: (words: string[]) => void;
};

type Props = {
  open: boolean;
  blockedReason?: string | null;
  onOpenChange: (open: boolean) => void;
  initialValue: string;
  initialInfo: ProductInfoDraft;
  initialLayout: DescriptionLayout;
  primaryImageFileId?: string | null;
  productName?: string;
  onSave: (
    value: string,
    info: ProductInfoDraft,
    layout: DescriptionLayout
  ) => void;
  pending: boolean;
  onWorkChange?: ReportWork;
  searchKeywords?: SearchKeywords;
};

export function ProductDescriptionFocusEditor({
  open,
  blockedReason = null,
  onOpenChange,
  initialValue,
  initialInfo,
  initialLayout,
  primaryImageFileId = null,
  productName,
  onSave,
  pending,
  onWorkChange,
  searchKeywords,
}: Props) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState(initialValue);
  const [info, setInfo] = useState(initialInfo);
  const [layout, setLayout] = useState(initialLayout);
  const [aiFilled, setAiFilled] = useState<ProductInfoDraftKey[]>([]);
  const [keywords, setKeywords] = useState<string[]>([]);
  const [isDrafting, setIsDrafting] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [presetId, setPresetId] = useState(BUILTIN_PRESET_VALUE);
  const { can } = usePermissionCheck();
  const [isPrompting, setIsPrompting] = useState(false);
  const canUseAi = can(['ai.assistant.use']);
  const canDraft = canUseAi || isDrafting || isPrompting;
  const isBlocked = blockedReason !== null;
  const { presets, isLoaded, refresh } = useAiPromptPresets(open && canDraft);

  // 저장 후에도 오버레이는 열려 있으므로, 저장된 값으로의 재-seed 는 '열릴 때'에만 한다.
  useEffect(() => {
    if (!open) return;

    setDraft(initialValue);
    setInfo(initialInfo);
    setLayout(initialLayout);
    setAiFilled([]);
    setKeywords([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    const stored = window.localStorage.getItem(SELECTED_PRESET_STORAGE_KEY);
    if (stored) setPresetId(stored);
  }, []);

  // 지웠거나 남이 삭제한 양식이 기억돼 있으면 기본 양식으로 되돌린다.
  useEffect(() => {
    if (presetId === BUILTIN_PRESET_VALUE || !isLoaded) return;
    if (!presets.some((preset) => preset.id === presetId)) {
      setPresetId(BUILTIN_PRESET_VALUE);
    }
  }, [presets, isLoaded, presetId]);

  const selectPreset = (next: string) => {
    setPresetId(next);
    window.localStorage.setItem(SELECTED_PRESET_STORAGE_KEY, next);
  };

  const insertMarkdown = (markdown: string) => {
    const el = textareaRef.current;
    setDraft((current) => {
      const selection = el
        ? {
            start: el.selectionStart ?? current.length,
            end: el.selectionEnd ?? current.length,
          }
        : undefined;
      return insertAtCursor(current, markdown, selection);
    });
    textareaRef.current?.focus();
  };

  const fillAiDraft = (
    markdown: string,
    suggestion: ProductInfoSuggestion,
    words: string[]
  ) => {
    setDraft(markdown);
    setKeywords(words);

    const { next, filled } = fillEmptyProductInfo(info, suggestion);
    setInfo(next);
    setAiFilled((current) => [...new Set([...current, ...filled])]);
  };

  const infoChanged =
    JSON.stringify(toProductInfoSaveDto(info)) !==
    JSON.stringify(toProductInfoSaveDto(initialInfo));

  // dirty 판정은 저장 매핑(공백만 → null → '')과 동일하게 정규화해서 비교한다.
  // 그래야 공백만 입력 후 저장한 직후 닫을 때 false "미저장" 경고가 뜨지 않는다.
  const normalizedDraft = draft.trim().length > 0 ? draft : '';
  const dirty =
    open &&
    (isDrafting ||
      isUploading ||
      normalizedDraft !== initialValue ||
      layout !== initialLayout ||
      infoChanged);

  useReportWork(onWorkChange, dirty ? 'unsaved' : 'settled');
  useHoldReopen(open);

  const holdsTab = open && (isDrafting || isUploading) && !onWorkChange;

  useEffect(() => {
    if (!holdsTab) {
      return;
    }

    const hold = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', hold);

    return () => window.removeEventListener('beforeunload', hold);
  }, [holdsTab]);

  const latest = useRef({ open, draft, confirmation, fillAiDraft });

  useLayoutEffect(() => {
    latest.current = { open, draft, confirmation, fillAiDraft };
  });

  useLayoutEffect(
    () => () => {
      latest.current.confirmation?.answer(false);
      latest.current.open = false;
      setConfirmation(null);
    },
    [open]
  );

  const applyAiDraft = async (
    markdown: string,
    suggestion: ProductInfoSuggestion,
    words: string[]
  ) => {
    if (!latest.current.open) {
      return false;
    }

    const confirmed =
      latest.current.draft.trim().length === 0 ||
      (await new Promise<boolean>((answer) =>
        setConfirmation({
          title: '작성 중인 내용을 AI 초안으로 덮어쓸까요?',
          text: '되돌릴 수 없어요.',
          action: '덮어쓰기',
          answer,
        })
      ));

    if (confirmed) {
      latest.current.fillAiDraft(markdown, suggestion, words);
    }

    return confirmed;
  };

  const readCloseCopy = () => {
    if (isDrafting) {
      return {
        title: 'AI 초안을 만들고 있어요',
        text: '편집을 닫으면 만들던 초안과 저장하지 않은 내용이 사라져요.',
      };
    }

    if (isUploading) {
      return {
        title: '사진을 올리고 있어요',
        text: '편집을 닫으면 올리던 사진과 저장하지 않은 내용이 사라져요.',
      };
    }

    return {
      title: '저장하지 않은 변경이 있어요',
      text: '편집을 닫으면 저장하지 않은 내용이 사라져요.',
    };
  };

  const handleOpenChange = (next: boolean) => {
    if (next || !dirty) {
      onOpenChange(next);

      return;
    }

    setConfirmation({
      ...readCloseCopy(),
      action: '편집 닫기',
      answer: (confirmed) => {
        if (confirmed) {
          onOpenChange(false);
        }
      },
    });
  };

  const answerConfirmation = (confirmed: boolean) => {
    setConfirmation(null);
    confirmation?.answer(confirmed);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className="flex h-[92vh] w-[96vw] max-w-[96vw] flex-col gap-0 p-0 sm:max-w-[1400px]"
      >
        {/* pr-14: 우상단 기본 닫기(X) 버튼과 저장 버튼이 겹치지 않도록 여백 확보 */}
        <DialogHeader className="flex flex-row items-center justify-between gap-2 border-b px-4 py-3 pr-14 text-left">
          <DialogTitle>상품 상세설명 편집</DialogTitle>
          <Button
            size="sm"
            disabled={pending || isBlocked}
            onClick={() => onSave(draft, info, layout)}
          >
            <Save data-icon="inline-start" />
            {pending ? '저장 중...' : '저장'}
          </Button>
        </DialogHeader>

        <div className="flex flex-col gap-3 px-4 pt-4">
          <BlockedNote reason={blockedReason} />
          <ProductInfoFields
            value={info}
            onChange={setInfo}
            aiFilled={aiFilled}
            disabled={pending}
          />
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 p-4 lg:grid-cols-2">
          {/* 에디터: 좁을 땐 위(order-1), 넓을 땐 오른쪽(order-2) */}
          <div className="order-1 flex min-h-0 flex-col gap-2 lg:order-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-medium">Markdown</span>
              <div className="flex flex-wrap items-center gap-2">
                {canDraft && (
                  <>
                    <AiPromptSelect
                      presets={presets}
                      value={presetId}
                      disabled={pending}
                      onChange={selectPreset}
                    />
                    <AiPromptDialog
                      presets={presets}
                      selectedId={presetId}
                      disabled={pending}
                      canSave={canUseAi}
                      onOpenChange={setIsPrompting}
                      onRefresh={refresh}
                      onSelect={selectPreset}
                    />
                    <AiDraftButton
                      isOpen={open}
                      disabled={pending || isBlocked}
                      productName={productName}
                      presetId={
                        presetId === BUILTIN_PRESET_VALUE ? undefined : presetId
                      }
                      onGenerated={applyAiDraft}
                      onBusyChange={setIsDrafting}
                    />
                  </>
                )}
                <MarkdownImageUploadButton
                  isOpen={open}
                  disabled={pending || isBlocked}
                  onInsert={insertMarkdown}
                  onBusyChange={setIsUploading}
                />
              </div>
            </div>

            {canDraft && (
              <p className="text-xs leading-relaxed text-muted-foreground">
                사진을 고르면 AI 가 읽고 상세페이지 초안을 써요.{' '}
                <b>고른 순서가 글의 순서가 돼요.</b> 쓰기 전에 사진마다 무엇으로
                읽었는지 확인할 수 있어요. 한 번에 {MAX_AI_DRAFT_IMAGES}장까지
                고를 수 있어요. 글을 쓰는 방식은 양식에서 정해요.
              </p>
            )}
            {keywords.length > 0 ? (
              <KeywordSuggestion
                keywords={keywords}
                searchKeywords={searchKeywords}
              />
            ) : null}
            <Textarea
              ref={textareaRef}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder="Markdown으로 상품 상세설명을 작성하세요."
              className="min-h-0 flex-1 resize-none font-mono text-sm"
            />
          </div>

          {/* 미리보기: 좁을 땐 아래(order-2), 넓을 땐 왼쪽(order-1) */}
          <div className="order-2 min-h-0 overflow-y-auto rounded-md border bg-muted/20 p-4 lg:order-1">
            <div className="mb-2 text-xs font-medium text-muted-foreground">
              미리보기
            </div>
            {draft.trim().length > 0 ? (
              <ProductDescriptionPreview
                value={draft}
                layout={layout}
                onLayoutChange={setLayout}
                primaryImageFileId={primaryImageFileId}
                info={info}
              />
            ) : (
              <div className="py-6 text-center text-sm text-muted-foreground">
                작성한 내용이 여기에 표시됩니다.
              </div>
            )}
          </div>
        </div>

        <ConfirmDialog
          confirmation={confirmation}
          onAnswer={answerConfirmation}
        />
      </DialogContent>
    </Dialog>
  );
}
