import { Select } from '../core/design/Select';
import { useEffect, useState, type KeyboardEvent } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useWarehouse } from '../app/warehouse-context';
import { localStoragePrefs, type DevicePrefs } from '../core/data/devicePrefs';
import { errorMessage } from '../core/data/errorMessage';
import { useStockGroups } from './api';
import { AdjustDialog } from './AdjustDialog';
import { IoDialog } from './IoDialog';
import { OptionHistoryDialog } from './OptionHistoryDialog';
import { PrintDialog } from './PrintDialog';
import type { PrintRaw } from '../core/hardware/print/labelPrinter';
import { Pager } from '../core/design/Pager';
import { StockLayout } from './StockLayout';
import { Chevron, Menu, Off, UNSUPPORTED, type MenuItem } from './StockMenus';
import { StockRows } from './StockRows';
import { FormRow, StockWindow } from './StockWindow';
import type { StockFilter, StockGroup, StockSearchBy, StockSku } from './types';

const LIMIT = 20;
const SAVED_KEY = 'stock.savedSearches';
const HOWS: Array<{ value: StockSearchBy; name: string }> = [
  { value: 'all', name: '통합검색' },
  { value: 'name', name: '상품명' },
  { value: 'barcode', name: '바코드번호' },
  { value: 'location', name: '위치(포함)' },
  { value: 'supplier', name: '공급처' },
];

const FILTERS: Array<{ name: string; queue: StockFilter }> = [
  { name: '재고있는상품만표시', queue: 'in_stock' },
  { name: '재고없는상품만표시', queue: 'out_of_stock' },
  { name: '안정재고있는상품만표시', queue: 'has_safety_stock' },
  { name: '안정재고미만만표시', queue: 'below_safety_stock' },
  { name: '마이너스재고상품만표시', queue: 'negative' },
  { name: '미발송있는상품만표시', queue: 'unshipped' },
  { name: '미발송없는상품만표시', queue: 'no_unshipped' },
];

interface Terms {
  search: string;
  searchBy: StockSearchBy;
  search2: string;
  searchBy2: StockSearchBy;
  optionSearch: string;
  optionSearch2: string;
}

const NO_TERMS: Terms = {
  search: '',
  searchBy: 'all',
  search2: '',
  searchBy2: 'all',
  optionSearch: '',
  optionSearch2: '',
};

const STATES = [
  '미품절',
  '소진시품절',
  '공장소진품절',
  '판매',
  '미판매',
  '반송',
  '이월',
  '입고예정일 설정',
];
const PRODUCT_ACTIONS = [
  '품절처리',
  '일시품절처리',
  ...STATES,
  '상품게시일 설정',
  '상품설명 수정',
  '상품위치변경',
  '상품 삭제',
];
const OPTION_ACTIONS = [
  '관리등급설정',
  '품절',
  '일시품절',
  ...STATES,
  '미진열출고여부 설정',
  '옵션위치수정',
  '재고연동사용',
  '재고연동미사용',
  '옵션삭제',
];
const updown = (names: string[]) =>
  names.flatMap((x) => [`${x}(오름)`, `${x}(내림)`]);
const SORTS = [
  '상품정렬',
  ...updown(['상품명', '등록일']),
  '공급처(오름)',
  ...updown(['상품코드', '옵션현재재고', '상품현재재고', '미발송수량순']),
];
const OPTION_SORTS = [
  '상품내 옵션정렬',
  ...updown([
    '옵션명',
    '옵션등록일',
    '현재재고',
    '바코드번호',
    '사이즈정렬순서',
  ]),
];

interface Saved {
  name: string;
  how: string;
  q: string;
  filters: StockFilter[];
  how2?: string;
  q2?: string;
  opt?: string;
  opt2?: string;
}

const toSearchBy = (how: string | undefined): StockSearchBy =>
  HOWS.find((h) => h.value === how || h.name === how)?.value ?? 'all';

const savedTerms = (s: Saved): Terms => ({
  search: s.q ?? '',
  searchBy: toSearchBy(s.how),
  search2: s.q2 ?? '',
  searchBy2: toSearchBy(s.how2),
  optionSearch: s.opt ?? '',
  optionSearch2: s.opt2 ?? '',
});

function readSaved(prefs: DevicePrefs): Saved[] {
  try {
    const list: unknown = JSON.parse(prefs.get(SAVED_KEY) ?? '[]');

    return Array.isArray(list) ? (list as Saved[]) : [];
  } catch {
    return [];
  }
}

export type StockDialog =
  | { kind: 'adjust'; group: StockGroup }
  | { kind: 'history'; group: StockGroup; sku: StockSku }
  | { kind: 'print' };

export function StockListPage({
  prefs = localStoragePrefs,
  initialIo,
  print,
}: {
  prefs?: DevicePrefs;
  initialIo?: 'in' | 'out';
  print?: PrintRaw;
}) {
  const navigate = useNavigate();
  const { warehouseId } = useWarehouse();
  const [form, setForm] = useState<Terms>(NO_TERMS);
  const [more, setMore] = useState(false);
  const [terms, setTerms] = useState<Terms>(NO_TERMS);
  const [filters, setFilters] = useState<StockFilter[]>([]);
  const [page, setPage] = useState(1);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState('');
  const [tip, setTip] = useState('');
  const [ext, setExt] = useState(false);
  const [saved, setSaved] = useState<Saved[]>(() => readSaved(prefs));
  const [saving, setSaving] = useState<{
    name: string;
    error: string;
    confirm?: boolean;
  } | null>(null);
  const [dialog, setDialog] = useState<StockDialog | null>(null);
  const [msg, setMsg] = useState('');
  const [io, setIo] = useState<{
    mode: 'in' | 'out';
    group?: StockGroup;
  } | null>(() => (initialIo ? { mode: initialIo } : null));

  const groups = useStockGroups(
    warehouseId
      ? { warehouseId, ...terms, queue: filters, page, limit: LIMIT }
      : null
  );
  const data = groups.data;
  const last = Math.max(1, Math.ceil((data?.total ?? 0) / LIMIT));
  const settled = data && !groups.isPlaceholderData;

  useEffect(() => {
    if (settled && page > last) setPage(last);
  }, [settled, page, last]);

  const run = (next: {
    terms?: Terms;
    filters?: StockFilter[];
    page?: number;
  }) => {
    if (next.terms) setTerms(next.terms);
    if (next.filters) setFilters(next.filters);
    setPage(next.page ?? 1);
    setPicked(new Set());
    setTip('');
  };

  const field =
    <K extends keyof Terms>(key: K) =>
    (value: Terms[K]) =>
      setForm((now) => ({ ...now, [key]: value }));

  const toggleMore = () => {
    if (!more) return setMore(true);

    setMore(false);
    setForm({ ...form, search2: '', searchBy2: 'all' });

    if (terms.search2)
      run({ terms: { ...terms, search2: '', searchBy2: 'all' } });
  };

  const onPick = (ids: string[], on: boolean) =>
    setPicked((now) => {
      const next = new Set(now);
      ids.forEach((id) => (on ? next.add(id) : next.delete(id)));

      return next;
    });

  const enter = (go: () => void) => (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;

    e.preventDefault();
    go();
  };

  const closeMenuKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !menu) return;

    e.stopPropagation();
    e.nativeEvent.stopImmediatePropagation();
    setMenu('');
  };

  const toggle = (name: string) => () => {
    setMenu(menu === name ? '' : name);
    setTip('');
  };
  const pickedHead = picked.size
    ? `옵션 ${picked.size}개 선택됨`
    : '선택한 항목이 없어요';
  const off = (names: string[]): MenuItem[] => names.map((name) => ({ name }));
  const menuProps = (name: string) => ({
    open: menu === name,
    onToggle: toggle(name),
    onPick: () => setMenu(''),
  });

  const printItems: MenuItem[] = [
    {
      name: '선택항목옵션 바코드인쇄',
      run: () =>
        picked.size
          ? setDialog({ kind: 'print' })
          : setTip('먼저 인쇄할 상품을 선택해 주세요'),
    },
    { name: '바코드인쇄 환경설정' },
  ];

  const storeSaved = (next: Saved[], text: string) => {
    prefs.set(SAVED_KEY, JSON.stringify(next));
    setSaved(next);
    setTip(text);
  };

  const saveSearch = (overwrite = false) => {
    const name = saving?.name.trim();

    if (!name) return setSaving({ name: '', error: '조건 이름을 넣어 주세요' });

    const exists = saved.some((s) => s.name === name);

    if (exists && !overwrite)
      return setSaving({ name, error: '', confirm: true });

    const entry: Saved = {
      name,
      how: form.searchBy,
      q: form.search,
      filters,
      how2: form.searchBy2,
      q2: form.search2,
      opt: form.optionSearch,
      opt2: form.optionSearch2,
    };

    storeSaved(
      exists
        ? saved.map((s) => (s.name === name ? entry : s))
        : [...saved, entry],
      '검색조건을 저장했어요'
    );
    setSaving(null);
  };

  const removeSaved = (name: string) =>
    storeSaved(
      saved.filter((s) => s.name !== name),
      `'${name}' 조건을 지웠어요`
    );

  const actions = {
    adjust: (group: StockGroup) => setDialog({ kind: 'adjust', group }),
    io: (group: StockGroup, mode: 'in' | 'out') => setIo({ mode, group }),
    history: (group: StockGroup, sku: StockSku) =>
      setDialog({ kind: 'history', group, sku }),
  };

  return (
    <StockLayout
      page="list"
      io={io?.mode}
      onOpenIo={(mode) => setIo({ mode })}
      onEscape={() => {
        if (!menu) return false;

        setMenu('');

        return true;
      }}
    >
      <div className="shead" onKeyDown={closeMenuKey}>
        <h2>
          <i aria-hidden="true" />
          검색
        </h2>
        <div className="row" style={{ gap: 6 }}>
          <div className="mwrap r">
            <button
              type="button"
              className={menu === '도움말' ? 'btn sm mbtn open' : 'btn sm mbtn'}
              aria-expanded={menu === '도움말'}
              onClick={toggle('도움말')}
            >
              도움말
            </button>
            {menu === '도움말' && (
              <div className="menu help">
                <b>통합검색</b>
                <div>
                  상품명·옵션명·상품코드에 검색어가 들어간 상품을 보여 줘요
                </div>
                <b>표기 방식</b>
                <div>여러 개를 누르면 모두 해당하는 상품만 보여 줘요</div>
                <b>목록 색</b>
                <div>
                  재고가 안정재고보다 적은 옵션은 연한 빨간색으로 보여요
                </div>
              </div>
            )}
          </div>
          <button
            type="button"
            className="btn sm mbtn"
            onClick={() => setSaving({ name: '', error: '' })}
          >
            검색조건저장
          </button>
          <div className="mwrap r">
            <button
              type="button"
              className={
                menu === '저장된 조건' ? 'btn sm mbtn open' : 'btn sm mbtn'
              }
              aria-haspopup="menu"
              aria-expanded={menu === '저장된 조건'}
              onClick={toggle('저장된 조건')}
            >
              저장된 조건
              <Chevron />
            </button>
            {menu === '저장된 조건' && (
              <div className="menu" role="menu">
                {saved.length === 0 && (
                  <div className="mnone">저장된 조건이 없습니다</div>
                )}
                <div className="mgrid">
                  {saved.map((s) => (
                    <div key={s.name} className="mrow">
                      <button
                        type="button"
                        role="menuitem"
                        className="mi"
                        onClick={() => {
                          const next = savedTerms(s);

                          setMenu('');
                          setForm(next);
                          setMore(next.search2 !== '');
                          run({ terms: next, filters: s.filters });
                        }}
                      >
                        {s.name}
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="mx"
                        aria-label={`${s.name} 조건 지우기`}
                        title="조건 지우기"
                        onClick={() => removeSaved(s.name)}
                      >
                        <svg
                          aria-hidden="true"
                          width="12"
                          height="12"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.6"
                          strokeLinecap="round"
                        >
                          <path d="M6 6l12 12M18 6 6 18" />
                        </svg>
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      <section className="card srch">
        <div className="frow">
          <div className="fl">통합검색</div>
          <div className="fstack">
            <div className="fc">
              <Select
                label="검색 기준"
                className="w-[140px]"
                value={form.searchBy}
                options={HOWS}
                onChange={field('searchBy')}
              />
              <input
                className="field grow"
                aria-label="검색어"
                data-f="search"
                value={form.search}
                onChange={(e) => field('search')(e.target.value)}
                onKeyDown={enter(() => run({ terms: form }))}
              />
              <button
                type="button"
                className="btn mbtn"
                aria-expanded={more}
                onClick={toggleMore}
              >
                + 키워드 검색 추가
              </button>
            </div>
            {more && (
              <div className="fc">
                <Select
                  label="두 번째 검색 기준"
                  className="w-[140px]"
                  value={form.searchBy2}
                  options={HOWS}
                  onChange={field('searchBy2')}
                />
                <input
                  className="field grow"
                  aria-label="두 번째 검색어"
                  value={form.search2}
                  onChange={(e) => field('search2')(e.target.value)}
                  onKeyDown={enter(() => run({ terms: form }))}
                />
              </div>
            )}
            <div className="fc">
              <span className="olbl">옵션 검색</span>
              <input
                className="field"
                style={{ width: 180 }}
                aria-label="옵션 검색"
                value={form.optionSearch}
                onChange={(e) => field('optionSearch')(e.target.value)}
                onKeyDown={enter(() => run({ terms: form }))}
              />
              <span className="olbl">AND</span>
              <input
                className="field"
                style={{ width: 180 }}
                aria-label="옵션 검색 추가"
                value={form.optionSearch2}
                onChange={(e) => field('optionSearch2')(e.target.value)}
                onKeyDown={enter(() => run({ terms: form }))}
              />
            </div>
          </div>
        </div>
        <button
          type="button"
          className={ext ? 'ext on' : 'ext'}
          aria-expanded={ext}
          onClick={() => setExt(!ext)}
        >
          확장필터
          <Chevron />
        </button>
        {ext && (
          <>
            <FormRow label="공급처">
              <ExtSelect label="전체공급처" />
            </FormRow>
            <FormRow label="상품">
              <ExtSelect label="관리등급" />
              <ExtSelect label="판매상태" />
              <ExtSelect label="전체품절여부" />
            </FormRow>
            <FormRow label="상품등록일자">
              <ExtDates label="상품등록일자" />
            </FormRow>
            <FormRow label="입고예정일">
              <ExtDates label="입고예정일" />
            </FormRow>
          </>
        )}
      </section>
      <div
        style={{ display: 'flex', justifyContent: 'center', padding: '8px 0' }}
      >
        <button
          type="button"
          className="btn lg dark"
          onClick={() => run({ terms: form })}
        >
          검색
        </button>
      </div>
      <section className="card flts">
        <div className="frow">
          <div className="fl">표기 방식</div>
          <div className="fc">
            {FILTERS.map((f) => {
              const on = filters.includes(f.queue);

              return (
                <button
                  key={f.name}
                  type="button"
                  className={on ? 'flt on' : 'flt'}
                  aria-pressed={on}
                  onClick={() =>
                    run({
                      filters: on
                        ? filters.filter((x) => x !== f.queue)
                        : [...filters, f.queue],
                    })
                  }
                >
                  {f.name}
                </button>
              );
            })}
          </div>
        </div>
      </section>
      {msg && (
        <div className="msg" role="status">
          <span className="dotg" />
          {msg}
          <button
            type="button"
            className="btn sm"
            onClick={() => void navigate({ to: '/stock/log' })}
          >
            입출고 목록 보기
          </button>
        </div>
      )}
      {menu && <div className="mback" onClick={() => setMenu('')} />}
      <div className="tools" onKeyDown={closeMenuKey}>
        <Off className="btn sm mbtn">합계수량, 합계금액 보기</Off>
        <Menu
          name="바코드 인쇄"
          items={printItems}
          head={pickedHead}
          {...menuProps('바코드 인쇄')}
        />
        <Menu
          name="선택된 상품 설정"
          items={off(PRODUCT_ACTIONS)}
          head={pickedHead}
          {...menuProps('선택된 상품 설정')}
        />
        <Menu
          name="선택된 옵션 설정"
          items={off(OPTION_ACTIONS)}
          head={pickedHead}
          {...menuProps('선택된 옵션 설정')}
        />
        <Menu
          name="엑셀 다운로드"
          items={off(['검색결과 전체 다운로드', '선택항목 다운로드'])}
          {...menuProps('엑셀 다운로드')}
        />
        {picked.size > 0 && <b className="picked">옵션 {picked.size}개 선택</b>}
        <span style={{ flex: 1 }} />
        <Select
          label="상품정렬"
          align="right"
          value="상품정렬"
          options={SORTS.map((sort) => ({
            value: sort,
            name: sort,
            disabled: sort !== '상품정렬',
            title: sort === '상품정렬' ? undefined : UNSUPPORTED,
          }))}
          onChange={() => {}}
        />
        <Select
          label="상품내 옵션정렬"
          align="right"
          value="상품내 옵션정렬"
          options={OPTION_SORTS.map((sort) => ({
            value: sort,
            name: sort,
            disabled: sort !== '상품내 옵션정렬',
            title: sort === '상품내 옵션정렬' ? undefined : UNSUPPORTED,
          }))}
          onChange={() => {}}
        />
      </div>
      {tip && (
        <div className="tip" role="status">
          {tip}
        </div>
      )}
      {groups.isError && (
        <div className="errline" role="alert">
          {errorMessage(groups.error)}
        </div>
      )}
      {data && (
        <StockRows
          groups={data.data}
          picked={picked}
          onPick={onPick}
          actions={actions}
        />
      )}
      <div className="tools b" onKeyDown={closeMenuKey}>
        <Menu
          name="선택된 상품 설정"
          items={off(PRODUCT_ACTIONS)}
          head={pickedHead}
          {...menuProps('아래 상품')}
        />
        <Menu
          name="선택된 옵션 설정"
          items={off(OPTION_ACTIONS)}
          head={pickedHead}
          {...menuProps('아래 옵션')}
        />
      </div>
      <Pager current={page} last={last} onPage={(p) => run({ page: p })} />
      {dialog?.kind === 'adjust' && (
        <AdjustDialog
          group={dialog.group}
          onClose={() => setDialog(null)}
          onDone={(text) => {
            setDialog(null);
            setMsg(text);
          }}
        />
      )}
      {io && (
        <IoDialog
          mode={io.mode}
          group={io.group}
          onClose={() => setIo(null)}
          onHistory={(group, sku) => setDialog({ kind: 'history', group, sku })}
          onGoLog={() => void navigate({ to: '/stock/log' })}
        />
      )}
      {dialog?.kind === 'print' && (
        <PrintDialog
          picked={(data?.data ?? []).flatMap((group) =>
            group.skus
              .filter((sku) => picked.has(sku.skuId))
              .map((sku) => ({ group, sku }))
          )}
          prefs={prefs}
          print={print}
          onClose={() => setDialog(null)}
          onDone={(text) => {
            setDialog(null);
            setMsg(text);
          }}
        />
      )}
      {dialog?.kind === 'history' && (
        <OptionHistoryDialog
          group={dialog.group}
          sku={dialog.sku}
          onClose={() => setDialog(null)}
        />
      )}
      {saving?.confirm && (
        <StockWindow
          title="같은 이름의 조건이 있어요"
          size="w1"
          onClose={() => setSaving({ ...saving, confirm: false })}
          footer={
            <>
              <button
                type="button"
                className="btn dark"
                onClick={() => saveSearch(true)}
              >
                덮어쓰기
              </button>
              <button
                type="button"
                className="btn"
                autoFocus
                onClick={() => setSaving({ ...saving, confirm: false })}
              >
                취소
              </button>
            </>
          }
        >
          <div className="wtext">
            '{saving.name}' 조건을 지금 검색조건으로 덮어쓸까요?
          </div>
        </StockWindow>
      )}
      {saving && !saving.confirm && (
        <StockWindow
          title="검색조건저장"
          error={saving.error}
          onClose={() => setSaving(null)}
          footer={
            <>
              <button
                type="button"
                className="btn dark"
                onClick={() => saveSearch()}
              >
                저장
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => setSaving(null)}
              >
                취소
              </button>
            </>
          }
        >
          <div className="wbox">
            <FormRow label="조건 이름">
              <input
                className="field"
                style={{ width: 260 }}
                aria-label="조건 이름"
                autoFocus
                value={saving.name}
                onChange={(e) => setSaving({ name: e.target.value, error: '' })}
                onKeyDown={enter(() => saveSearch())}
              />
            </FormRow>
          </div>
        </StockWindow>
      )}
    </StockLayout>
  );
}

function ExtSelect({ label }: { label: string }) {
  return (
    <Select
      label={label}
      value={label}
      options={[label]}
      onChange={() => {}}
      disabled
      title={UNSUPPORTED}
    />
  );
}

function ExtDates({ label }: { label: string }) {
  return (
    <>
      <input
        className="field"
        type="date"
        aria-label={`${label} 시작`}
        disabled
        title={UNSUPPORTED}
      />
      <span className="lbl">-</span>
      <input
        className="field"
        type="date"
        aria-label={`${label} 끝`}
        disabled
        title={UNSUPPORTED}
      />
    </>
  );
}
