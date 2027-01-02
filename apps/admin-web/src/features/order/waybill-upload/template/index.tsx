'use client';

// 임시: WMS 출고가 시작되면 지운다(셀메이트 송장 업로드)
import Link from 'next/link';
import { useId, useRef, useState } from 'react';
import { FileSpreadsheet } from 'lucide-react';
import { toast } from 'sonner';
import { Can } from '@/components/auth/can';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type {
  SellmateWaybillApplied,
  SellmateWaybillPreview,
  SellmateWaybillRow,
} from '@/lib/api/domains/orders/sellmate-waybills.client';
import {
  getServerDenyMessage,
  useApplySellmateWaybills,
  usePreviewSellmateWaybills,
  useSellmateWaybillUploads,
} from '@/lib/services/orders';
import { formatDateTime } from '@/lib/utils/date';
import { parseSellmateShipFile } from '../lib/parse-sellmate-ship-file';
import { ERROR_TEXT, VERDICT_LABEL } from '../lib/waybill-upload-text';

type Picked = { fileName: string; rows: SellmateWaybillRow[] };

export default function WaybillUploadTemplate() {
  const inputRef = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [preview, setPreview] = useState<SellmateWaybillPreview | null>(null);
  const [applied, setApplied] = useState<SellmateWaybillApplied | null>(null);
  const [tipOpen, setTipOpen] = useState(false);
  const tipId = useId();
  const readSeq = useRef(0);
  const runPreview = usePreviewSellmateWaybills();
  const runApply = useApplySellmateWaybills();
  const uploads = useSellmateWaybillUploads();
  const busy = runPreview.isPending || runApply.isPending;

  const choose = async (file: File | undefined) => {
    if (!file) return;

    // 고르는 즉시 옛 파일·미리보기를 비워 읽는 동안 옛 파일이 적용되지 않게, 늦게 끝난 옛 읽기는 버린다
    const seq = ++readSeq.current;
    setPicked(null);
    setPreview(null);
    setApplied(null);

    const parsed = parseSellmateShipFile(await file.arrayBuffer());
    if (seq !== readSeq.current) return;

    if (!parsed.ok) {
      setPicked(null);
      toast.error(parsed.message);

      return;
    }

    const next = { fileName: file.name, rows: parsed.rows };
    setPicked(next);

    try {
      const result = await runPreview.mutateAsync(next);
      if (seq === readSeq.current) setPreview(result);
    } catch (error) {
      if (seq === readSeq.current)
        toast.error(getServerDenyMessage(error, '미리보기에 실패했습니다.'));
    }
  };

  const onApply = async () => {
    if (!picked) return;

    try {
      setApplied(await runApply.mutateAsync(picked));
    } catch (error) {
      toast.error(getServerDenyMessage(error, '적용에 실패했습니다.'));
    }
  };

  return (
    <div className="flex max-w-[1120px] flex-col gap-4 p-1">
      <div>
        <h1 className="flex items-center text-xl font-bold">
          송장번호 업로드
          <span className="group relative ml-1.5 inline-flex">
            <button
              type="button"
              aria-label="이 화면 안내"
              aria-describedby={tipId}
              onClick={() => setTipOpen((open) => !open)}
              className="size-[18px] cursor-pointer rounded-full border border-gray-300 bg-white p-0 text-xs font-bold leading-4 text-gray-500"
            >
              ?
            </button>
            <span
              id={tipId}
              role="tooltip"
              className={`${tipOpen ? 'block' : 'hidden'} absolute left-[26px] top-1/2 z-10 -translate-y-1/2 whitespace-nowrap rounded bg-gray-900 px-2 py-1.5 text-xs font-normal text-white group-focus-within:block group-hover:block`}
            >
              WMS로 출고를 시작하면 이 화면은 없어집니다.
            </span>
          </span>
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          셀메이트에서 출고한 자사몰 주문의 송장번호를 우리 주문에 붙여요. 붙인
          송장은 고객 주문 목록의 &apos;배송 조회&apos;에 바로 보여요. 출고
          처리만 하고 송장을 올리지 않은 주문은 &apos;상품 준비 중&apos;으로
          보여요.
        </p>
      </div>

      <section
        aria-label="엑셀 받는 법"
        className="rounded-md border bg-[#f8f9fb] p-4 text-sm"
      >
        <p className="mb-1.5 font-bold">셀메이트에서 엑셀 받는 법</p>
        <ol className="flex list-decimal flex-col gap-0.5 pl-[18px]">
          <li>주문관리 → 4-4 발송처리 화면을 열어요.</li>
          <li>발송처리 전 목록에서 판매처가 자사몰인 주문을 체크해요.</li>
          <li>
            &apos;선택 웹 수동발송&apos;을 누르면 엑셀(.xls)이 내려받아져요.
          </li>
        </ol>
      </section>

      <Can run={usePreviewSellmateWaybills}>
        <section
          aria-label="파일 올리기"
          className="flex flex-col gap-3 rounded-md border p-4"
        >
          <h2 className="text-[15px] font-bold">1. 파일 올리기</h2>
          <input
            ref={inputRef}
            type="file"
            accept=".xls,.xlsx"
            className="hidden"
            onChange={(e) => {
              void choose(e.target.files?.[0]);
              // 같은 파일을 다시 골라도 onChange 가 오게 비운다
              e.target.value = '';
            }}
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => inputRef.current?.click()}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              void choose(e.dataTransfer.files[0]);
            }}
            className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-md border-[1.5px] border-dashed border-[#c9ced6] bg-white px-4 py-7"
          >
            <FileSpreadsheet
              className="size-7 text-gray-500"
              strokeWidth={1.6}
            />
            <span className="text-sm font-medium">
              {picked
                ? picked.fileName
                : '엑셀 파일을 여기로 끌어 놓거나 눌러서 고르세요'}
            </span>
            <span className="text-xs text-muted-foreground">
              {runPreview.isPending
                ? '미리보기를 불러오는 중입니다'
                : picked
                  ? '다른 파일로 바꾸려면 다시 누르세요'
                  : '.xls, .xlsx'}
            </span>
          </button>
          <div className="flex items-center justify-end gap-2">
            <Can run={useApplySellmateWaybills}>
              <Button
                size="sm"
                onClick={() => void onApply()}
                disabled={!preview || busy || !!applied}
              >
                적용
              </Button>
            </Can>
          </div>
          {applied && (
            <Alert>
              <AlertDescription className="flex items-center justify-between gap-3">
                <span>
                  <span className="font-semibold">
                    송장 {applied.counts.attach}개를 새로 붙였습니다.
                  </span>
                  <span className="ml-2 text-muted-foreground">
                    {[
                      applied.counts.unchanged > 0 &&
                        `이미 붙어 있던 ${applied.counts.unchanged}개는 건너뛰었어요.`,
                      applied.counts.error > 0 &&
                        `오류 ${applied.counts.error}건은 빼고 붙였어요.`,
                      applied.unknownItemWaybills > 0 &&
                        `상품을 확인하지 못한 송장 ${applied.unknownItemWaybills}개는 고객에게 주문 전체가 배송 중으로 보여요.`,
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  </span>
                </span>
                <Link
                  href="/order/history"
                  className="whitespace-nowrap text-sm text-[#1d4f91] hover:underline"
                >
                  주문내역 목록에서 보기
                </Link>
              </AlertDescription>
            </Alert>
          )}
        </section>
      </Can>

      {preview && (
        <section
          aria-label="미리보기"
          className="flex flex-col gap-3 rounded-md border p-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-[15px] font-bold">2. 미리보기</h2>
            <span className="text-xs text-muted-foreground">
              오류 줄을 맨 위에 모았어요
            </span>
          </div>
          <div className="grid grid-cols-4 gap-2">
            <Stat label="주문" value={`${preview.counts.orders}건`} />
            <Stat label="송장" value={`${preview.counts.waybills}개`} />
            <Stat
              label="붙일 주문"
              value={`${new Set(preview.rows.filter((r) => r.verdict === 'attach').map((r) => r.orderNo)).size}건`}
              tone="text-[#1d4f91]"
            />
            <Stat
              label="오류 (빼고 붙임)"
              value={`${preview.counts.error}건`}
              tone="text-[#bf2a1e]"
            />
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="text-right">행</TableHead>
                <TableHead>주문번호</TableHead>
                <TableHead>판정</TableHead>
                <TableHead>오류</TableHead>
                <TableHead>택배사</TableHead>
                <TableHead>송장번호</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {preview.rows.map((r) => (
                <TableRow
                  key={`${r.line}-${r.trackingNo}`}
                  className={
                    r.verdict === 'error'
                      ? 'bg-red-50 dark:bg-red-950/30'
                      : undefined
                  }
                >
                  <TableCell className="text-right">{r.line}</TableCell>
                  <TableCell>{r.orderNo}</TableCell>
                  <TableCell>{VERDICT_LABEL[r.verdict]}</TableCell>
                  <TableCell>{r.error ? ERROR_TEXT[r.error] : ''}</TableCell>
                  <TableCell>{r.carrier}</TableCell>
                  <TableCell className="font-mono text-xs">
                    {r.trackingNo}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <p className="text-xs text-muted-foreground">
            한 주문에 송장이 여러 개면 줄마다 따로 보여요. 이미 붙인 송장은 다시
            올려도 &apos;변경 없음&apos;으로 건너뛰고, 담긴 상품만 새로 채워요.
            주문한 상품 중 일부만 담겼으면 고객에게 &apos;일부 상품 배송
            중&apos;으로 보여요.
          </p>
        </section>
      )}

      <section
        aria-label="올린 기록"
        className="flex flex-col gap-3 rounded-md border p-4"
      >
        <h2 className="text-[15px] font-bold">올린 기록</h2>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>올린 시각</TableHead>
              <TableHead>파일</TableHead>
              <TableHead>올린 사람</TableHead>
              <TableHead className="text-right">붙인 주문</TableHead>
              <TableHead className="text-right">송장</TableHead>
              <TableHead className="text-right">오류</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(uploads.data ?? []).map((u) => (
              <TableRow key={u.id}>
                <TableCell>{formatDateTime(u.createdAt)}</TableCell>
                <TableCell>{u.fileName}</TableCell>
                <TableCell>{u.uploadedByName ?? '-'}</TableCell>
                <TableCell className="text-right">{u.orderCount}</TableCell>
                <TableCell className="text-right">{u.waybillCount}</TableCell>
                <TableCell className="text-right">{u.errorCount}</TableCell>
              </TableRow>
            ))}
            {uploads.data?.length === 0 && (
              <TableRow>
                <TableCell
                  colSpan={6}
                  className="py-6 text-center text-muted-foreground"
                >
                  아직 올린 파일이 없습니다.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </section>
    </div>
  );
}

function Stat({
  label,
  value,
  tone = '',
}: {
  label: string;
  value: string;
  tone?: string;
}) {
  return (
    <div className="rounded-md border p-3 text-center">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`text-xl font-bold ${tone}`}>{value}</div>
    </div>
  );
}
