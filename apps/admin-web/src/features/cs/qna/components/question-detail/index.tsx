'use client';

import React, { Suspense, useState } from 'react';
import { Container } from '@/components/admin-ui-experimental/common/container';
import { Spinner } from '@/components/ui/spinner';
import { useQuestion } from '@/lib/services/qna';
import {
  CATEGORY_LABELS,
  SOURCE_LABELS,
  SUB_CATEGORY_LABELS,
  getQuestionSource,
} from '@/lib/types/dto/qna';
import { QnaStatusCell } from '@/components/table/table-cells/qna';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselPrevious,
  CarouselNext,
  type CarouselApi,
} from '@/components/ui/carousel';
import { ChevronRight, LockIcon, PackageIcon, ReceiptIcon } from 'lucide-react';
import Link from 'next/link';
import { useMastersByIds } from '@/lib/services/products/queries';
import { useMedusaOrderById } from '@/lib/services/medusa-customers';
import {
  formatCurrency,
  fulfillmentStatusLabel,
} from '@/features/customers/detail-window/lib/order-labels';
import { resolvePublicFileUrl } from '@/lib/utils/file-url';
import Image from 'next/image';

function Chip({ children }: { children: React.ReactNode }) {
  return (
    <span className="bg-muted text-foreground inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-xs font-medium">
      {children}
    </span>
  );
}

function ProductStrip({ productId }: { productId: string }) {
  const { data, isLoading } = useMastersByIds([productId]);
  const product = data?.data?.[0];
  const thumbnail = resolvePublicFileUrl(product?.thumbnail);
  // active 버전이 없는 상품은 GET /masters/:id 가 404 라 versionId 로 연다 (상품 목록과 같은 규칙)
  const href =
    product && product.status !== 'active'
      ? `/mall/products-list/${productId}?versionId=${product.versionId}`
      : `/mall/products-list/${productId}`;

  return (
    <Link
      href={href}
      target="_blank"
      className="hover:bg-muted/60 mb-5 flex items-center gap-3 rounded-lg border p-3 transition-colors"
    >
      <div className="bg-muted relative flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-md">
        {thumbnail ? (
          <Image
            src={thumbnail}
            alt=""
            fill
            unoptimized
            className="object-cover"
          />
        ) : (
          <PackageIcon className="text-muted-foreground size-5" />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-muted-foreground text-xs">
          {product?.brand || '문의한 상품'}
        </p>
        <p className="truncate text-sm font-medium">
          {product?.name ??
            (isLoading ? '불러오는 중…' : '상품 정보를 불러오지 못했어요')}
        </p>
      </div>
      <ChevronRight className="text-muted-foreground size-4 shrink-0" />
    </Link>
  );
}

function OrderStrip({
  orderId,
  orderDisplayId,
  lineItemIds,
}: {
  orderId: string;
  orderDisplayId: number | null;
  lineItemIds: string[];
}) {
  const { data, isLoading, isError } = useMedusaOrderById(orderId);
  const order = data?.order;
  const picked = new Set(lineItemIds);
  // 고객이 고른 상품을 위로 올린다
  const items = [...(order?.items ?? [])].sort(
    (a, b) => Number(picked.has(b.id)) - Number(picked.has(a.id))
  );

  return (
    <div className="mb-5 overflow-hidden rounded-lg border">
      <div className="bg-muted/40 flex items-center gap-3 border-b p-3">
        <div className="bg-background flex size-10 shrink-0 items-center justify-center rounded-md border">
          <ReceiptIcon className="text-muted-foreground size-4" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-muted-foreground text-xs">
            {order
              ? `문의한 주문 · ${new Date(order.created_at).toLocaleDateString('ko-KR')} 주문 · ${fulfillmentStatusLabel(order.fulfillment_status)}`
              : '문의한 주문'}
          </p>
          <p className="text-sm font-semibold">
            주문 #{order?.display_id ?? orderDisplayId}
            {order &&
              ` · ${order.items?.length ?? 0}건 · ${formatCurrency(order.total, order.currency_code)}`}
          </p>
        </div>
        <Link
          href={`/order/history?orderNo=${encodeURIComponent(orderId)}`}
          target="_blank"
          className="flex shrink-0 items-center gap-0.5 text-sm font-medium hover:underline"
        >
          주문 상세
          <ChevronRight className="size-4" />
        </Link>
      </div>

      {isLoading ? (
        <p className="text-muted-foreground p-3 text-sm">불러오는 중…</p>
      ) : isError || !order ? (
        <p className="text-muted-foreground p-3 text-sm">
          주문 정보를 불러오지 못했어요
        </p>
      ) : (
        <ul className="divide-y">
          {items.map((item) => {
            const thumbnail = resolvePublicFileUrl(item.thumbnail);

            return (
              <li key={item.id} className="flex items-center gap-3 px-3 py-2.5">
                <div className="bg-muted relative flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-md">
                  {thumbnail ? (
                    <Image
                      src={thumbnail}
                      alt=""
                      fill
                      unoptimized
                      className="object-cover"
                    />
                  ) : (
                    <PackageIcon className="text-muted-foreground size-4" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p
                    className={
                      picked.has(item.id)
                        ? 'truncate text-sm font-semibold'
                        : 'text-muted-foreground truncate text-sm'
                    }
                  >
                    {item.product_title ?? item.title}
                  </p>
                  <p className="text-muted-foreground text-xs">
                    {[item.variant_title, `${item.quantity}개`]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
                {picked.has(item.id) && (
                  <span className="bg-foreground text-background inline-flex h-[22px] shrink-0 items-center rounded-full px-2 text-[11px] font-semibold">
                    문의한 상품
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function QuestionDetailContent({ questionId }: { questionId: string }) {
  const { data } = useQuestion(questionId);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [carouselApi, setCarouselApi] = useState<CarouselApi>();

  const imageUrls = data.mediaFileIds.map(
    (fileId) => resolvePublicFileUrl(fileId) ?? ''
  );

  // 캐러셀이 열릴 때 선택한 이미지로 이동
  React.useEffect(() => {
    if (carouselApi && selectedIndex !== null) {
      carouselApi.scrollTo(selectedIndex);
    }
  }, [carouselApi, selectedIndex]);

  const category = data.category
    ? [
        CATEGORY_LABELS[data.category],
        data.subCategory &&
          (SUB_CATEGORY_LABELS[data.category][data.subCategory] ??
            data.subCategory),
      ]
        .filter(Boolean)
        .join(' · ')
    : null;

  return (
    <article className="p-6">
      {data.deletedAt && (
        <p className="bg-muted text-muted-foreground mb-4 rounded-md px-4 py-3 text-sm">
          고객에게 보이지 않는 삭제된 문의예요
        </p>
      )}

      {data.orderId ? (
        <OrderStrip
          orderId={data.orderId}
          orderDisplayId={data.orderDisplayId}
          lineItemIds={data.orderLineItemIds}
        />
      ) : (
        data.productId && <ProductStrip productId={data.productId} />
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        <QnaStatusCell status={data.status} />
        <Chip>{SOURCE_LABELS[getQuestionSource(data)]}</Chip>
        {category && <Chip>{category}</Chip>}
        {data.isSecret && (
          <Chip>
            <LockIcon className="size-3" /> 비밀글
          </Chip>
        )}
      </div>

      <h2 className="mt-3 text-xl leading-snug font-bold break-keep">
        {data.title}
      </h2>
      <p className="text-muted-foreground mt-1 text-sm">
        {new Date(data.createdAt).toLocaleString('ko-KR')}
      </p>

      <p className="mt-6 text-[15px] leading-7 break-keep whitespace-pre-wrap">
        {data.content}
      </p>

      {imageUrls.length > 0 && (
        <ul className="mt-6 flex flex-wrap gap-2">
          {imageUrls.map((url, index) => (
            <li key={url}>
              <button
                type="button"
                onClick={() => setSelectedIndex(index)}
                className="cursor-pointer"
              >
                <Image
                  unoptimized
                  width={96}
                  height={96}
                  src={url}
                  alt={`첨부 이미지 ${index + 1}`}
                  className="aspect-square rounded-md border object-cover transition-opacity hover:opacity-80"
                />
              </button>
            </li>
          ))}
        </ul>
      )}

      <Dialog
        open={selectedIndex !== null}
        onOpenChange={() => setSelectedIndex(null)}
      >
        <DialogContent className="max-w-2xl p-4">
          <Carousel setApi={setCarouselApi} className="w-full">
            <CarouselContent>
              {imageUrls.map((url, index) => (
                <CarouselItem key={url}>
                  <div className="relative flex h-[70vh] w-full items-center justify-center">
                    <Image
                      fill
                      unoptimized
                      src={url}
                      alt={`첨부 이미지 ${index + 1}`}
                      className="object-contain"
                    />
                  </div>
                </CarouselItem>
              ))}
            </CarouselContent>
            <CarouselPrevious className="left-2" />
            <CarouselNext className="right-2" />
          </Carousel>
        </DialogContent>
      </Dialog>
    </article>
  );
}

export function QuestionDetail({ questionId }: { questionId: string }) {
  return (
    <Container>
      <Suspense
        fallback={
          <div className="flex justify-center p-6">
            <Spinner />
          </div>
        }
      >
        <QuestionDetailContent questionId={questionId} />
      </Suspense>
    </Container>
  );
}
