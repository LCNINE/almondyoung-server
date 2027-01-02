'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { isAxiosError } from 'axios';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { almondTemplatesClient } from '@/lib/api/domains/products/almond-templates.client';
import { usePermissionCheck } from '@/hooks/use-permission';
import { useShippingGroups } from '@/lib/services/medusa-shipping-groups';
import {
  useAlmondTemplate,
  useLinkAlmondTemplateProduct,
  usePreviewAlmondTemplateImage,
  usePrintQuotes,
  usePublishPrintProduct,
} from '@/lib/services/products';
import type { AdminAlmondTemplateDetailDto } from '@/lib/types/dto/products';
import type { PrintKind } from '@/lib/types/dto/print-catalog';
import { cn } from '@/lib/utils/ui';
import { generateAiDraft } from '@/features/mall/products-detail/components/description/generate-ai-draft';
import {
  DEFAULT_COUNTRY,
  STOREFRONT_URL,
  almondTemplateEditorUrl,
  almondTemplateKindLabel,
  isAlmondTemplateId,
} from '../lib/almond-template-rules';
import {
  isPrintKind,
  parseTemplateSize,
  qtyAllowed,
  qtyChoices,
  type DiscountPct,
  type PickedAxes,
} from '../publish/publish-model';
import { StepOptions } from '../publish/step-options';
import { usePublishCombos } from '../publish/use-publish-combos';
import {
  ALREADY_PUBLISHED,
  checkVerdict,
  isUnsupportedSizeError,
  readFreshGate,
  readLinkRetryGate,
  type OptionsState,
  type QuoteState,
} from './check-verdict';
import {
  basePriceFor,
  defaultShippingGroupCode,
  detailBlocks,
  priceTableLabel,
  startPriceMethod,
  tablePrice,
} from './kind-defaults';
import {
  clearPageDraft,
  fitDescription,
  loadPageDraft,
  savePageDraft,
  toAiDraftNotice,
  type PageDraft,
  type PageStep,
} from './page-draft';
import { PriceMethodPicker } from './price-method-picker';
import { buildPreviewDraft, shippingFeeOf } from './preview-message';
import { StepCheck } from './step-check';
import { StepInfo } from './step-info';
import { StepPreview } from './step-preview';
import { usePreviewWindow } from './use-preview-window';

const LIST_PATH = '/mall/almond-templates';
const STEPS = [
  '① 검사',
  '② 상품 정보',
  '③ 옵션·가격',
  '④ 미리보기·게시',
] as const;
const EMPTY_PICK: PickedAxes = { papers: [], colors: [], qtys: [] };
const NO_PERMISSION = '게시 권한이 필요해요. 개발 담당자에게 알려 주세요.';
const AI_HINT = [
  '인쇄 템플릿 상품의 상세에 덧붙일 짧은 소개를 2~3문장으로 써 주세요.',
  '어울리는 샵, 쓰기 좋은 상황, 고객이 편집기에서 바꿀 수 있는 부분(문구·사진·색)을 담아 주세요.',
  '이미지에서 확인할 수 없는 가격·크기·용지·수량은 쓰지 마세요.',
  '제목·표·목록 없이 문단으로만 써 주세요.',
].join(' ');

function serverMessage(error: unknown): string | null {
  if (!isAxiosError(error)) return null;

  const data: unknown = error.response?.data;
  const raw =
    typeof data === 'object' && data !== null && 'message' in data
      ? data.message
      : undefined;
  const message = Array.isArray(raw) ? raw.join(', ') : raw;

  return typeof message === 'string' ? message : null;
}

function StepBar({ step }: { step: PageStep }) {
  return (
    <div className="flex gap-2">
      {STEPS.map((label, i) => (
        <div
          key={label}
          className={cn(
            'flex-1 border-b-[3px] pb-2.5 text-[13px] font-medium',
            i + 1 === step
              ? 'border-foreground'
              : i + 1 < step
                ? 'border-muted-foreground/60'
                : 'text-muted-foreground border-border'
          )}
        >
          {label}
        </div>
      ))}
    </div>
  );
}

function Footer({
  title,
  body,
  children,
}: {
  title?: string;
  body?: string;
  children: ReactNode;
}) {
  return (
    <div className="bg-background sticky bottom-0 flex flex-wrap items-center justify-between gap-3 border-t px-1 py-3.5">
      <div className="text-sm">
        {title && <div className="font-semibold">{title}</div>}
        {body && (
          <div className="text-muted-foreground text-[13px]">{body}</div>
        )}
      </div>
      <div className="flex flex-wrap gap-2">{children}</div>
    </div>
  );
}

function Notice({ title, body }: { title: string; body?: string }) {
  return (
    <div className="rounded-xl border px-6 py-16 text-center">
      <p className="font-semibold">{title}</p>
      {body && <p className="text-muted-foreground mt-1 text-sm">{body}</p>}
      <Button variant="outline" className="mt-5" asChild>
        <Link href={LIST_PATH}>템플릿 목록으로</Link>
      </Button>
    </div>
  );
}

function Unsupported() {
  return (
    <Notice
      title="이 종류는 아직 못 팔아요"
      body="팔고 싶으면 개발 담당자에게 알려 주세요."
    />
  );
}

function initialDraft(
  template: AdminAlmondTemplateDetailDto,
  kind: PrintKind
): PageDraft {
  const saved = loadPageDraft(template.id);
  // 검사는 매번 다시 본다. 상품만 만들고 연결이 남았으면 마지막 단계에서 이어 간다
  if (saved)
    return {
      ...saved,
      step: saved.pendingMasterId ? 4 : 1,
      checkedUpdatedAt: undefined,
    };

  return {
    version: 2,
    step: 1,
    name: template.title,
    shippingGroupCode: defaultShippingGroupCode(kind) ?? '',
    picked: EMPTY_PICK,
    priceMethod: startPriceMethod(kind),
    discountPct: 0,
    edited: {},
    off: [],
    description: '',
  };
}

function PublishFlow({
  template,
  kind,
  refreshTemplate,
  rechecking,
}: {
  template: AdminAlmondTemplateDetailDto;
  kind: PrintKind;
  // 템플릿을 서버에서 새로 읽는다. 못 읽으면 실패한다
  refreshTemplate: () => Promise<AdminAlmondTemplateDetailDto>;
  rechecking: boolean;
}) {
  const [draft, setDraft] = useState<PageDraft>(() =>
    initialDraft(template, kind)
  );
  const [publishing, setPublishing] = useState(false);
  const [done, setDone] = useState(false);
  const [aiRunning, setAiRunning] = useState(false);
  const [quote, setQuote] = useState<QuoteState>({ status: 'idle' });
  const previewFile = useRef<{ version: string; fileId: string } | null>(null);

  const { canRun, can } = usePermissionCheck();
  const canPublish = canRun(
    usePreviewAlmondTemplateImage,
    usePrintQuotes,
    usePublishPrintProduct,
    useLinkAlmondTemplateProduct
  );
  const canAi =
    can(['ai.assistant.use']) && canRun(usePreviewAlmondTemplateImage);

  const quotes = usePrintQuotes();
  const preview = usePreviewAlmondTemplateImage();
  const publish = usePublishPrintProduct();
  const link = useLinkAlmondTemplateProduct();
  const shippingGroups = useShippingGroups();

  const { step, priceMethod } = draft;
  const masterId = draft.pendingMasterId ?? null;
  const update = (patch: Partial<PageDraft>) =>
    setDraft((prev) => ({ ...prev, ...patch }));
  const thumbnailUrl = almondTemplatesClient.thumbnailUrl(
    template.id,
    template.updatedAt
  );

  useEffect(() => {
    if (!done) savePageDraft(template.id, draft);
  }, [template.id, draft, done]);

  const templateSize = parseTemplateSize(template.size);
  const combos = usePublishCombos({
    template,
    kind,
    input: draft,
    quoting: step >= 3 && !masterId,
    basePrice: (cost, combo) =>
      basePriceFor(priceMethod, kind, templateSize, combo, cost),
    onInitialPick: (initial) =>
      setDraft((prev) =>
        prev.picked.papers.length > 0 ? prev : { ...prev, picked: initial }
      ),
  });
  const {
    width,
    height,
    size,
    optionsQuery,
    options,
    awk,
    labelsOf,
    rows,
    problems,
    pending,
  } = combos;

  // 대표 조합(첫 용지·첫 면·첫 수량) 하나로 견적이 나오는지 본다
  const quoteRun = useRef(0);
  const runQuote = () => {
    if (!options) return;

    const paper = options.papers[0];
    const color = options.colors[0];
    const qty =
      paper && color
        ? qtyChoices(options.quantities).find((q) =>
            qtyAllowed(options.quantities, paper.paperno, color.colorno, q)
          )
        : undefined;
    if (!paper || !color || qty === undefined) {
      setQuote({
        status: 'failed',
        reason: '고를 수 있는 용지·면·수량이 없어요',
      });

      return;
    }

    const combo = {
      key: 'check',
      paperno: paper.paperno,
      colorno: color.colorno,
      qty,
      awk,
    };
    const run = ++quoteRun.current;
    setQuote({ status: 'loading' });
    quotes
      .mutateAsync({ kind, body: { width, height, combos: [combo] } })
      .then(([result]) => {
        if (run !== quoteRun.current) return;

        const labels = labelsOf(combo);
        setQuote(
          result?.verdict.ok
            ? {
                status: 'ok',
                comboLabel: [labels.paper, labels.side, labels.qty].join(' · '),
                price: result.verdict.supply,
              }
            : {
                status: 'failed',
                reason:
                  result && !result.verdict.ok
                    ? result.verdict.reason
                    : '응답이 비어 있어요',
              }
        );
      })
      .catch((error: unknown) => {
        if (run === quoteRun.current)
          setQuote({
            status: 'failed',
            reason: serverMessage(error) ?? '잠시 뒤 다시 검사해 주세요',
          });
      });
  };

  useEffect(() => {
    if (options && options.bleedMatches) runQuote();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options]);

  const optionsState: OptionsState = useMemo(() => {
    if (options) return { status: 'ready', options };
    if (optionsQuery.isError) {
      const error = optionsQuery.error;
      const status = isAxiosError(error) ? error.response?.status : undefined;

      return isUnsupportedSizeError(status, serverMessage(error))
        ? { status: 'unsupported' }
        : { status: 'error' };
    }

    return { status: 'loading' };
  }, [options, optionsQuery.isError, optionsQuery.error]);

  const verdict = checkVerdict({
    printKind: true,
    printCheck: template.printCheck,
    options: optionsState,
    quote:
      options && !options.bleedMatches
        ? { status: 'failed', reason: '재단 여유가 달라 견적을 받지 않았어요' }
        : quote,
  });

  const groups = shippingGroups.data;
  const group = groups?.find((g) => g.code === draft.shippingGroupCode);
  const shippingFee = shippingFeeOf(group?.policy);
  const selling = rows.filter((r) => r.on && typeof r.cost === 'number');
  const prices = selling.map((r) => r.price);
  const outsideTable = rows.filter(
    (r) =>
      !r.key.includes('+') &&
      !r.edited &&
      tablePrice(kind, size, r.combo) === null
  ).length;

  const previewDraft = buildPreviewDraft({
    name: draft.name,
    description: draft.description,
    shippingFee,
    selling: selling.map((r) => ({
      price: r.price,
      labels: r.combo.optionLabels,
    })),
  });
  const previewWindow = usePreviewWindow(
    previewDraft,
    STOREFRONT_URL,
    DEFAULT_COUNTRY,
    template.id
  );
  const editUrl = almondTemplateEditorUrl(
    STOREFRONT_URL,
    DEFAULT_COUNTRY,
    template.id
  );

  const handleRecheck = async () => {
    await Promise.all([
      refreshTemplate().catch(() => undefined),
      optionsQuery.refetch(),
    ]);
    runQuote();
  };

  // 미리보기 이미지는 템플릿이 바뀌지 않았으면 한 번만 올린다
  const previewFileId = async (version: string): Promise<string> => {
    if (previewFile.current?.version === version)
      return previewFile.current.fileId;

    const { fileId } = await preview.mutateAsync(template.id);
    previewFile.current = { version, fileId };

    return fileId;
  };

  const handleAiDraft = async () => {
    setAiRunning(true);
    try {
      const fileId = await previewFileId(template.updatedAt);
      const { markdown, unplaced } = await generateAiDraft({
        fileIds: [fileId],
        productName: draft.name.trim(),
        hint: AI_HINT,
      });
      const fitted = fitDescription(markdown);
      const notice = toAiDraftNotice(fitted, unplaced);

      update({ description: fitted.text });

      if (notice) {
        toast.info(notice);
      }
    } catch (error) {
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : 'AI 초안을 쓰지 못했어요.'
      );
    } finally {
      setAiRunning(false);
    }
  };

  const finish = async (id: string) => {
    try {
      await link.mutateAsync({ id: template.id, productId: id });
      clearPageDraft(template.id);
      setDone(true);
    } catch (error) {
      toast.error(
        serverMessage(error) ?? '상품은 만들었는데 템플릿에 연결하지 못했어요.'
      );
    }
  };

  const ready =
    canPublish &&
    !!options &&
    !!group &&
    problems.length === 0 &&
    pending === 0 &&
    draft.name.trim().length > 0 &&
    verdict.kind === 'passed';

  const handlePublish = async () => {
    if (!ready || !group) return;

    setPublishing(true);
    try {
      const gate = await readFreshGate(
        refreshTemplate,
        optionsState,
        draft.checkedUpdatedAt
      );
      if (!gate.allow) {
        const fresh = gate.fresh;
        const designChanged =
          !!fresh && fresh.updatedAt !== draft.checkedUpdatedAt;
        // 다시 읽은 템플릿으로 옵션·견적이 새로 계산된다. 옛 디자인에 맞춰 직접 고친 가격과 종류별 기본값은 버린다
        update({
          step: 1,
          checkedUpdatedAt: undefined,
          ...(designChanged ? { edited: {} } : {}),
          ...(fresh && fresh.kind !== kind && isPrintKind(fresh.kind)
            ? {
                shippingGroupCode: defaultShippingGroupCode(fresh.kind) ?? '',
                priceMethod: startPriceMethod(fresh.kind),
              }
            : {}),
        });
        toast.error(gate.reason);

        return;
      }

      const thumbnailFileId = await previewFileId(gate.fresh.updatedAt);
      const result = await publish.mutateAsync({
        templateId: template.id,
        kind,
        width,
        height,
        name: draft.name.trim(),
        description: draft.description.trim(),
        thumbnailFileId,
        shippingGroupCode: group.code,
        combos: rows.filter((r) => r.on).map((r) => r.combo),
      });
      update({
        pendingMasterId: result.masterId,
        pendingTemplateUpdatedAt: gate.fresh.updatedAt,
      });
      await finish(result.masterId);
    } catch (error) {
      toast.error(
        serverMessage(error) ?? '게시하지 못했어요. 잠시 뒤 다시 시도해 주세요.'
      );
    } finally {
      setPublishing(false);
    }
  };

  const handleRetryFinish = async () => {
    if (!masterId) return;

    setPublishing(true);
    const gate = await readLinkRetryGate(
      refreshTemplate,
      masterId,
      draft.pendingTemplateUpdatedAt
    );
    if (gate.action === 'link') {
      await finish(masterId);
    } else if (gate.action === 'done') {
      clearPageDraft(template.id);
      setDone(true);
    } else {
      toast.error(gate.reason);
    }
    setPublishing(false);
  };

  if (done) {
    return (
      <div className="rounded-xl border px-6 py-16 text-center">
        <p className="text-lg font-semibold">게시했어요</p>
        <p className="text-muted-foreground mt-1 text-sm">
          상품과 자동 발주 연결까지 만들었어요. 상품 페이지는 15분쯤 뒤에
          열려요.
        </p>
        <Button className="mt-5" asChild>
          <Link href={LIST_PATH}>템플릿 목록으로</Link>
        </Button>
      </div>
    );
  }

  if (masterId) {
    return (
      <div className="flex flex-col gap-4">
        <StepBar step={4} />
        <p className="py-10 text-center text-sm">
          상품은 이미 만들었어요. 템플릿 연결만 마무리하면 돼요.
        </p>
        <Footer body="상품은 만들었어요. 템플릿 연결만 다시 하면 돼요.">
          <Button
            disabled={publishing || !canPublish}
            onClick={() => void handleRetryFinish()}
          >
            게시 마무리 다시 시도
          </Button>
        </Footer>
      </div>
    );
  }

  // 다시 게시는 목록의 다시 게시 창에서 한다. 여기서 게시하면 상품이 하나 더 생긴다
  if (template.status === 'published')
    return (
      <Notice
        title={ALREADY_PUBLISHED}
        body="옵션·가격을 바꾸려면 템플릿 목록의 다시 게시를 써 주세요."
      />
    );

  if (verdict.kind === 'unsupported') return <Unsupported />;

  const blocking = verdict.kind === 'blocked' ? verdict.blocking : 0;
  const checkFooter =
    verdict.kind === 'blocked' ? (
      <Footer
        title={`고칠 게 ${blocking}개 있어요`}
        body="편집기에서 고치고 저장한 뒤 다시 검사를 눌러 주세요."
      >
        <Button
          variant="outline"
          disabled={rechecking}
          onClick={() => void handleRecheck()}
        >
          {rechecking ? '검사하는 중…' : '다시 검사'}
        </Button>
        {editUrl && (
          <Button variant="outline" asChild>
            <a href={editUrl} target="_blank" rel="noopener noreferrer">
              편집기에서 고치기
            </a>
          </Button>
        )}
        <Button disabled>다음</Button>
      </Footer>
    ) : verdict.kind === 'checking' ? (
      <Footer body="검사하는 중이에요.">
        <Button disabled>다음</Button>
      </Footer>
    ) : null;

  const infoReady = draft.name.trim().length > 0 && !!group;

  return (
    <div className="flex flex-col gap-5">
      <StepBar step={step} />

      {step === 1 && (
        <StepCheck
          template={template}
          thumbnailUrl={thumbnailUrl}
          print={verdict.print}
          wowpress={verdict.wowpress}
        />
      )}
      {step === 2 && (
        <StepInfo
          name={draft.name}
          onNameChange={(name) => update({ name })}
          kindLabel={almondTemplateKindLabel(kind)}
          width={width}
          height={height}
          options={options}
          shippingGroupCode={draft.shippingGroupCode}
          onShippingGroupChange={(shippingGroupCode) =>
            update({ shippingGroupCode })
          }
          shippingGroups={groups}
          shippingGroupsLoading={shippingGroups.isLoading}
          shippingGroupsError={shippingGroups.isError}
          onRetryShippingGroups={() => void shippingGroups.refetch()}
        />
      )}
      {step === 3 && combos.axes && (
        <StepOptions
          axes={combos.axes}
          picked={draft.picked}
          onToggleAxis={(axis, value) => {
            const next = combos.toggleAxis(axis, value);
            if (next) update({ picked: next });
          }}
          requiredAwkLabels={combos.awkLabels}
          pricing={
            <PriceMethodPicker
              tableLabel={priceTableLabel(kind)}
              method={priceMethod}
              onMethod={(method) => update({ priceMethod: method })}
              rows={rows}
              outsideTable={outsideTable}
            />
          }
          discountPct={draft.discountPct}
          onDiscount={(pct: DiscountPct) => update({ discountPct: pct })}
          rows={rows}
          onToggleRow={(key, on) =>
            update({
              off: on
                ? draft.off.filter((k) => k !== key)
                : [...draft.off.filter((k) => k !== key), key],
            })
          }
          onPriceChange={(key, price) =>
            update({ edited: { ...draft.edited, [key]: price } })
          }
          onRetryFailed={combos.retryFailed}
        />
      )}
      {step === 4 && (
        <StepPreview
          thumbnailUrl={thumbnailUrl}
          name={draft.name}
          prices={prices}
          shippingText={
            shippingFee === null
              ? (group?.name ?? '-')
              : `배송비 ${shippingFee.toLocaleString('ko-KR')}원`
          }
          shippingGroupName={group?.name ?? '-'}
          blocks={detailBlocks(kind)}
          previewAvailable={!!previewWindow.url}
          onOpenPreview={previewWindow.open}
          problems={[
            ...(verdict.kind === 'passed'
              ? []
              : ['검사를 다시 통과해야 게시할 수 있어요']),
            ...problems,
          ]}
          pending={pending}
          description={draft.description}
          onDescriptionChange={(description) => update({ description })}
          aiAvailable={canAi}
          aiRunning={aiRunning}
          onAiDraft={() => void handleAiDraft()}
        />
      )}

      {step === 1 && checkFooter}
      {step === 1 && verdict.kind === 'passed' && (
        <Footer title="검사를 모두 통과했어요">
          <Button
            variant="outline"
            disabled={rechecking}
            onClick={() => void handleRecheck()}
          >
            다시 검사
          </Button>
          <Button
            onClick={() =>
              update({ step: 2, checkedUpdatedAt: template.updatedAt })
            }
          >
            다음
          </Button>
        </Footer>
      )}
      {step === 2 && (
        <Footer body="나가도 입력은 임시 저장돼요.">
          <Button variant="outline" onClick={() => update({ step: 1 })}>
            이전
          </Button>
          <Button disabled={!infoReady} onClick={() => update({ step: 3 })}>
            다음
          </Button>
        </Footer>
      )}
      {step === 3 && (
        <Footer body="나가도 입력은 임시 저장돼요.">
          <Button variant="outline" onClick={() => update({ step: 2 })}>
            이전
          </Button>
          <Button disabled={!combos.axes} onClick={() => update({ step: 4 })}>
            다음
          </Button>
        </Footer>
      )}
      {step === 4 && (
        <Footer
          body={
            canPublish
              ? '게시하면 상품 생성, 판매가, 자동 발주 연결, 공개가 한 번에 끝나요.'
              : NO_PERMISSION
          }
        >
          <Button
            variant="outline"
            disabled={publishing}
            onClick={() => update({ step: 3 })}
          >
            이전
          </Button>
          <Button
            disabled={!ready || publishing}
            onClick={() => void handlePublish()}
          >
            {publishing ? '게시하는 중…' : '게시하기'}
          </Button>
        </Footer>
      )}
    </div>
  );
}

export function TemplatePublishPage({ id }: { id: string }) {
  const validId = isAlmondTemplateId(id);
  const {
    data: template,
    isLoading,
    isError,
    refetch,
    isFetching,
  } = useAlmondTemplate(validId ? id : '');

  return (
    <div className="flex flex-col gap-4">
      <div>
        <Link
          href={LIST_PATH}
          className="text-muted-foreground text-sm hover:underline"
        >
          템플릿 목록
        </Link>
        <h1 className="mt-1 text-xl font-bold">템플릿 게시하기</h1>
      </div>

      {!validId && (
        <Notice
          title="템플릿을 찾을 수 없어요"
          body="주소가 올바른지 확인해 주세요."
        />
      )}

      {isLoading && (
        <p className="text-muted-foreground py-10 text-center text-sm">
          불러오는 중…
        </p>
      )}

      {isError && (
        <div className="rounded-xl border py-16 text-center">
          <p className="text-muted-foreground text-sm">
            템플릿을 불러오지 못했어요.
          </p>
          <Button
            variant="outline"
            className="mt-4"
            onClick={() => void refetch()}
          >
            다시 시도
          </Button>
        </div>
      )}

      {template &&
        (isPrintKind(template.kind) ? (
          <PublishFlow
            key={template.id}
            template={template}
            kind={template.kind}
            refreshTemplate={async () => {
              const result = await refetch({ throwOnError: true });
              if (!result.data) throw new Error('template missing');

              return result.data;
            }}
            rechecking={isFetching}
          />
        ) : (
          <Unsupported />
        ))}
    </div>
  );
}
