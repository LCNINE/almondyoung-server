'use client';

import { useMemo, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { ExternalLink, ImageIcon } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { LIST_LINK, LIST_TABLE } from '@/components/common/list-styles';
import { Pagination } from '@/components/common/pagination';
import { almondTemplatesClient } from '@/lib/api/domains/products/almond-templates.client';
import {
  useAlmondTemplates,
  useDeleteAlmondTemplate,
  useLinkAlmondTemplateProduct,
  usePreviewAlmondTemplateImage,
  usePrintQuotes,
  usePublishPrintProduct,
  useRepublishPrintProduct,
  useUpdateAlmondTemplateStatus,
} from '@/lib/services/products';
import { useMe, useOptionalAdminUser } from '@/lib/services/users';
import { usePermissionCheck } from '@/hooks/use-permission';
import type { AdminAlmondTemplateDto } from '@/lib/types/dto/products';
import { formatDateTime } from '@/lib/utils/date';
import { cn } from '@/lib/utils/ui';
import {
  ALMOND_TEMPLATE_STATUS_LABELS,
  ALMOND_TEMPLATE_STATUS_TABS,
  DEFAULT_COUNTRY,
  KIND_FILTER_ALL,
  STOREFRONT_URL,
  almondTemplateEditorUrl,
  almondTemplateKindLabel,
  almondTemplatePublishPath,
  countByTab,
  filterAlmondTemplates,
  kindFilterOptions,
  type AlmondTemplateTab,
} from '../lib/almond-template-rules';
import { PublishDialog } from '../publish/publish-dialog';
import { isPrintKind } from '../publish/publish-model';
import { TemplatePreviewDialog } from './template-preview-dialog';

const PER_PAGE = 20;
const FILTER_ROW = 'flex border-b border-[#e3e3e3] last:border-b-0';
const FILTER_LABEL =
  'flex w-[92px] shrink-0 items-center border-r border-[#e3e3e3] bg-[#f5f5f5] px-3 font-bold';
const FILTER_FIELD =
  'flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1.5 px-3 py-1.5';
const ROW_BUTTON = 'h-[26px] rounded-[3px] px-2 text-xs shadow-none';
const FIRST_PUBLISH_CONTACT =
  '게시 권한이 필요해요. 개발 담당자에게 알려 주세요.';

function UserName({ id }: { id: string }) {
  const { data } = useOptionalAdminUser(id);
  return <>{data?.username ?? '-'}</>;
}

export default function AlmondTemplatesTemplate() {
  const [tab, setTab] = useState<AlmondTemplateTab>('all');
  const [kind, setKind] = useState(KIND_FILTER_ALL);
  const [mineOnly, setMineOnly] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [deleteTarget, setDeleteTarget] =
    useState<AdminAlmondTemplateDto | null>(null);
  const [republishTarget, setRepublishTarget] =
    useState<AdminAlmondTemplateDto | null>(null);

  const [previewId, setPreviewId] = useState<string | null>(null);

  const router = useRouter();
  const { data: me } = useMe();
  const { data, isLoading, isError, refetch } = useAlmondTemplates();
  const statusMutation = useUpdateAlmondTemplateStatus();
  const deleteMutation = useDeleteAlmondTemplate();
  const { canRun } = usePermissionCheck();

  const templates = useMemo(() => data ?? [], [data]);
  const kindOptions = useMemo(() => kindFilterOptions(templates), [templates]);
  const matched = useMemo(
    () =>
      filterAlmondTemplates(templates, {
        tab: 'all',
        kind,
        q,
        createdBy: mineOnly ? me?.id : undefined,
      }),
    [templates, kind, q, mineOnly, me?.id]
  );
  const counts = useMemo(() => countByTab(matched), [matched]);
  const filtered = useMemo(
    () => matched.filter((t) => tab === 'all' || t.status === tab),
    [matched, tab]
  );

  const totalPages = Math.max(1, Math.ceil(filtered.length / PER_PAGE));
  const currentPage = Math.min(page, totalPages);
  const pageItems = filtered.slice(
    (currentPage - 1) * PER_PAGE,
    currentPage * PER_PAGE
  );

  const search = (event: FormEvent) => {
    event.preventDefault();
    setQ(keyword);
    setPage(1);
  };

  const resetFilter = () => {
    setMineOnly(false);
    setKind(KIND_FILTER_ALL);
    setKeyword('');
    setQ('');
    setTab('all');
    setPage(1);
  };

  const newTemplateUrl = almondTemplateEditorUrl(
    STOREFRONT_URL,
    DEFAULT_COUNTRY
  );

  const canPublishProduct = canRun(
    usePreviewAlmondTemplateImage,
    usePrintQuotes,
    usePublishPrintProduct,
    useLinkAlmondTemplateProduct
  );
  const canRepublishProduct = canRun(
    usePreviewAlmondTemplateImage,
    usePrintQuotes,
    useRepublishPrintProduct
  );

  const handleToggleStatus = async (template: AdminAlmondTemplateDto) => {
    if (template.status === 'draft' && isPrintKind(template.kind)) {
      if (canPublishProduct)
        router.push(almondTemplatePublishPath(template.id));
      else toast.info(FIRST_PUBLISH_CONTACT);

      return;
    }

    const next = template.status === 'published' ? 'draft' : 'published';
    try {
      await statusMutation.mutateAsync({ id: template.id, status: next });
      toast.success(
        next === 'published' ? '게시했습니다.' : '게시를 내렸습니다.'
      );
    } catch {
      toast.error('상태 변경에 실패했습니다.');
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await deleteMutation.mutateAsync(deleteTarget.id);
      toast.success('삭제했습니다.');
      setDeleteTarget(null);
    } catch {
      toast.error('삭제에 실패했습니다.');
    }
  };

  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">아몬드템플릿</h1>
        {newTemplateUrl ? (
          <Button asChild>
            <a href={newTemplateUrl} target="_blank" rel="noopener noreferrer">
              새 템플릿 만들기
              <ExternalLink className="ml-1 h-4 w-4" />
            </a>
          </Button>
        ) : (
          <div className="flex flex-col items-end gap-1">
            <Button disabled>새 템플릿 만들기</Button>
            <span className="text-muted-foreground text-xs">
              NEXT_PUBLIC_STOREFRONT_URL 환경변수 필요
            </span>
          </div>
        )}
      </div>

      <form
        onSubmit={search}
        className="border border-t-2 border-[#ccc] border-t-[#2c6a9b] text-[13px] text-[#333]"
      >
        <div className={FILTER_ROW}>
          <span className={FILTER_LABEL}>만든 사람</span>
          <div
            className={FILTER_FIELD}
            role="radiogroup"
            aria-label="만든 사람"
          >
            {[
              { mine: false, label: '전체' },
              { mine: true, label: '내가 만든 것' },
            ].map((option) => (
              <label
                key={option.label}
                className="flex cursor-pointer items-center gap-1"
              >
                <input
                  type="radio"
                  name="almond-template-creator"
                  className="accent-blue-600"
                  checked={mineOnly === option.mine}
                  disabled={option.mine && !me}
                  onChange={() => {
                    setMineOnly(option.mine);
                    setPage(1);
                  }}
                />
                {option.label}
              </label>
            ))}
          </div>
        </div>
        <div className={FILTER_ROW}>
          <span className={FILTER_LABEL}>상품유형</span>
          <div className={FILTER_FIELD}>
            <Select
              value={kind}
              onValueChange={(value) => {
                setKind(value);
                setPage(1);
              }}
            >
              <SelectTrigger
                size="sm"
                aria-label="상품유형"
                className="w-[200px] rounded-[3px] bg-white text-[13px]"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={KIND_FILTER_ALL}>전체</SelectItem>
                {kindOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className={FILTER_ROW}>
          <span className={FILTER_LABEL}>제목</span>
          <div className={FILTER_FIELD}>
            <Input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              aria-label="제목"
              placeholder="제목 검색"
              className="h-8 max-w-[420px] min-w-[160px] flex-1 rounded-[3px] bg-white text-[13px]"
            />
            <Button type="submit" size="sm" className="rounded-[3px] px-5">
              검색
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="rounded-[3px]"
              onClick={resetFilter}
            >
              초기화
            </Button>
          </div>
        </div>
      </form>

      <div className="flex border-b">
        {ALMOND_TEMPLATE_STATUS_TABS.map((item) => (
          <button
            key={item.value}
            type="button"
            aria-pressed={tab === item.value}
            onClick={() => {
              setTab(item.value);
              setPage(1);
            }}
            className={cn(
              '-mb-px border-b-2 px-4 py-2 text-sm',
              tab === item.value
                ? 'border-[#1c84c6] font-semibold text-gray-900'
                : 'border-transparent text-gray-500'
            )}
          >
            {item.label}{' '}
            <span className="font-bold">
              {counts[item.value].toLocaleString()}
            </span>
          </button>
        ))}
      </div>

      {isLoading && (
        <p className="text-muted-foreground py-10 text-center text-sm">
          불러오는 중…
        </p>
      )}

      {isError && (
        <div className="rounded-lg border py-16 text-center">
          <p className="text-muted-foreground text-sm">
            템플릿 목록을 불러오지 못했어요.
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

      {!isLoading && !isError && filtered.length === 0 && (
        <div className="rounded-lg border py-16 text-center">
          <p className="text-muted-foreground text-sm">
            {templates.length === 0
              ? '아직 만든 템플릿이 없어요.'
              : '조건에 맞는 템플릿이 없어요.'}
          </p>
          {templates.length === 0 && newTemplateUrl && (
            <Button asChild className="mt-4">
              <a
                href={newTemplateUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                첫 템플릿 만들기
              </a>
            </Button>
          )}
        </div>
      )}

      {pageItems.length > 0 && (
        <div className="overflow-x-auto">
          <table className={cn(LIST_TABLE, 'min-w-[1080px] text-[13px]')}>
            <thead>
              <tr>
                <th>이미지</th>
                <th>제목</th>
                <th>상품유형</th>
                <th>크기(mm)</th>
                <th>상태</th>
                <th>만든 사람</th>
                <th>만든 날</th>
                <th>마지막 수정</th>
                <th>관리</th>
              </tr>
            </thead>
            <tbody>
              {pageItems.map((template) => {
                const editUrl = almondTemplateEditorUrl(
                  STOREFRONT_URL,
                  DEFAULT_COUNTRY,
                  template.id
                );
                const isToggling =
                  statusMutation.isPending &&
                  statusMutation.variables?.id === template.id;

                return (
                  <tr
                    key={template.id}
                    className="text-center whitespace-nowrap hover:bg-[#ecf5ff]"
                  >
                    <td>
                      <button
                        type="button"
                        aria-label={`${template.title} 미리보기`}
                        onClick={() => setPreviewId(template.id)}
                        className="relative mx-auto flex h-11 w-11 cursor-pointer items-center justify-center"
                      >
                        <ImageIcon className="text-muted-foreground h-4 w-4" />
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={almondTemplatesClient.thumbnailUrl(
                            template.id,
                            template.updatedAt
                          )}
                          alt=""
                          loading="lazy"
                          className="absolute inset-0 h-full w-full object-contain"
                        />
                      </button>
                    </td>
                    <td className="min-w-[220px] text-left whitespace-normal">
                      <button
                        type="button"
                        onClick={() => setPreviewId(template.id)}
                        className={cn(LIST_LINK, 'cursor-pointer text-left')}
                      >
                        {template.title}
                      </button>
                    </td>
                    <td>{almondTemplateKindLabel(template.kind)}</td>
                    <td>{template.size}</td>
                    <td
                      className={
                        template.status === 'published'
                          ? 'font-bold text-gray-900'
                          : 'text-gray-500'
                      }
                    >
                      {ALMOND_TEMPLATE_STATUS_LABELS[template.status]}
                    </td>
                    <td>
                      {template.createdBy === me?.id ? (
                        me.username
                      ) : (
                        <UserName id={template.createdBy} />
                      )}
                    </td>
                    <td>{formatDateTime(template.createdAt).slice(0, 10)}</td>
                    <td>{formatDateTime(template.updatedAt)}</td>
                    <td>
                      <div className="flex gap-1">
                        {(template.status === 'draft' &&
                        isPrintKind(template.kind)
                          ? canPublishProduct || canRepublishProduct
                          : canRun(useUpdateAlmondTemplateStatus)) && (
                          <Button
                            variant={
                              template.status === 'published'
                                ? 'outline'
                                : 'default'
                            }
                            size="sm"
                            className={ROW_BUTTON}
                            disabled={isToggling}
                            onClick={() => void handleToggleStatus(template)}
                          >
                            {template.status === 'published'
                              ? '게시 내리기'
                              : '게시하기'}
                          </Button>
                        )}
                        {template.status === 'published' &&
                          isPrintKind(template.kind) &&
                          template.productId &&
                          canRepublishProduct && (
                            <Button
                              variant="outline"
                              size="sm"
                              className={ROW_BUTTON}
                              onClick={() => setRepublishTarget(template)}
                            >
                              다시 게시
                            </Button>
                          )}
                        {editUrl ? (
                          <Button
                            variant="outline"
                            size="sm"
                            className={ROW_BUTTON}
                            asChild
                          >
                            <a
                              href={editUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              편집
                            </a>
                          </Button>
                        ) : (
                          <Button
                            variant="outline"
                            size="sm"
                            className={ROW_BUTTON}
                            disabled
                          >
                            편집
                          </Button>
                        )}
                        {canRun(useDeleteAlmondTemplate) && (
                          <Button
                            variant="outline"
                            size="sm"
                            className={ROW_BUTTON}
                            onClick={() => setDeleteTarget(template)}
                          >
                            삭제
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {totalPages > 1 && (
        <Pagination
          currentPage={currentPage}
          totalPages={totalPages}
          totalItems={filtered.length}
          itemsPerPage={PER_PAGE}
          onPageChange={setPage}
        />
      )}

      {previewId && (
        <TemplatePreviewDialog
          templates={pageItems}
          templateId={previewId}
          onMove={setPreviewId}
          onClose={() => setPreviewId(null)}
        />
      )}

      {republishTarget && isPrintKind(republishTarget.kind) && (
        <PublishDialog
          key={`re-${republishTarget.id}`}
          template={republishTarget}
          kind={republishTarget.kind}
          republishMasterId={republishTarget.productId}
          onClose={() => setRepublishTarget(null)}
        />
      )}

      <AlertDialog
        open={!!deleteTarget}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>템플릿을 삭제할까요?</AlertDialogTitle>
            <AlertDialogDescription>
              <strong>{deleteTarget?.title}</strong> 템플릿을 삭제합니다. 되돌릴
              수 없어요.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteMutation.isPending}>
              취소
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void handleDelete()}
              disabled={deleteMutation.isPending}
            >
              삭제
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
