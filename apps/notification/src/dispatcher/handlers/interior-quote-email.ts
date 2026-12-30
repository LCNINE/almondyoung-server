import type { InteriorQuoteRequestedPayload } from '@packages/event-contracts/streams/interior.stream';

type Quote = InteriorQuoteRequestedPayload;

const LIKES: Record<Quote['likes'][number], string> = {
  MOOD: '전체 분위기',
  COLOR: '색감',
  LIGHT: '조명',
  COUNTER: '카운터',
  LAYOUT: '자리 배치',
};
const TIMINGS: Record<Quote['timing'], string> = {
  NOW: '바로',
  IN_2_MONTHS: '1~2달 안',
  AFTER_3_MONTHS: '3달 뒤',
  UNKNOWN: '아직 몰라요',
};
const BUDGETS: Record<Quote['budget'], string> = {
  UNDER_10M: '1천만원 아래',
  '10M_30M': '1천~3천만원',
  '30M_50M': '3천~5천만원',
  OVER_50M: '5천만원 넘게',
  UNDECIDED: '상담하고 정할게요',
};
const FILES: Record<Quote['files'][number]['kind'], string> = {
  reference: '원하는 느낌 사진',
  site: '현장 사진·영상',
  plan: '도면',
  lease: '임대차계약서',
};

const M2_PER_PYEONG = 3.3058;
const round = (value: number) => Math.round(value * 10) / 10;

const escape = (text: string) =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    // 빈 줄이 남으면 메일 뼈대의 마크다운 변환이 고객 글을 마크다운으로 읽는다
    .replace(/\s*\n\s*/g, '<br>');

const heading = (text: string) => `<div style="margin:24px 0 8px;font-size:16px;font-weight:700">${text}</div>`;

// `<a ` 는 메일 뼈대가 찾아 색을 덮어쓴다. 줄바꿈으로 적어 제 스타일을 지킨다
const button = (href: string, text: string) =>
  `<a\nhref="${href}" style="display:inline-block;padding:12px 20px;border-radius:8px;background:#ffa500;color:#ffffff;font-size:15px;font-weight:700;text-decoration:none">${text}</a>`;
const link = (href: string, text: string) =>
  `<a\nhref="${href}" style="color:#20232a;font-size:15px;line-height:28px;text-decoration:underline">${text}</a>`;

export function interiorQuoteEmail(quote: Quote, storefrontUrl: string): { subject: string; body: string } {
  const base = storefrontUrl.replace(/\/+$/, '');
  const pyeong = quote.areaM2 === null ? null : round(quote.areaM2 / M2_PER_PYEONG);
  const category = [...new Set(quote.tours.map((tour) => tour.categoryName))].join('·');
  const what = [category, pyeong === null ? '' : `${pyeong}평`].filter(Boolean).join(' ');

  const tours = quote.tours.map(
    (tour) =>
      `<div style="margin:0 0 16px">${tour.photoUrl ? `<img src="${tour.photoUrl}" alt="" width="510">` : ''}<div style="margin-top:8px;font-size:15px;font-weight:700">${escape(tour.name)}</div>${link(`${base}/kr/interior/${tour.id}`, tour.has3d ? '3D로 둘러보기' : '사진 보기')}</div>`,
  );
  const liked = quote.likes.map((like) => LIKES[like]).join(', ');

  const rows = [
    ['업종', category],
    ['위치', quote.region],
    ['넓이', pyeong === null ? '임대차계약서를 봐 주세요' : `${pyeong}평 (${round(quote.areaM2 ?? 0)}㎡)`],
    ['시기', TIMINGS[quote.timing]],
    ['예산', BUDGETS[quote.budget]],
    ['더 할 말', quote.note ?? ''],
  ]
    .filter(([, value]) => value)
    .map(([name, value]) => `<tr><th>${name}</th><td>${escape(value)}</td></tr>`);

  const counts = new Map<string, number>();
  const files = quote.files.map(({ fileId, kind, isImage }) => {
    const index = (counts.get(kind) ?? 0) + 1;
    counts.set(kind, index);
    const href = `${base}/api/interior-quote-file/${quote.shareToken}/${fileId}`;
    // 계약서와 도면은 메일이 전달돼도 바로 드러나지 않게 링크로만 준다
    const photo = isImage && (kind === 'site' || kind === 'reference');

    return `<div>${photo ? `<img src="${href}" alt="${FILES[kind]} ${index}" width="510"><br>` : ''}${link(href, `${FILES[kind]} ${index}${photo ? ' 크게 보기' : ''}`)}</div>`;
  });

  const body = [
    `<div><div style="font-size:20px;font-weight:700">${escape(quote.customerName)}님이 견적을 신청했어요</div>`,
    `<div style="margin:4px 0 16px;font-size:16px">${escape(quote.customerPhone)}</div>`,
    button(`tel:${quote.customerPhone.replace(/\D/g, '')}`, '전화하기'),
    heading('이런 느낌을 원해요'),
    ...tours,
    quote.files.some((file) => file.kind === 'reference')
      ? '<div style="font-size:15px;line-height:24px">직접 고른 사진은 아래 «올린 자료»에 있어요.</div>'
      : '',
    liked ? `<div style="font-size:15px;line-height:24px">마음에 든 점: ${liked}</div>` : '',
    heading('신청 내용'),
    `<table>${rows.join('')}</table>`,
    files.length > 0
      ? `${heading('올린 자료')}${files.join('')}<div style="margin-top:8px;font-size:13px;color:#6b7280">사진과 링크는 90일 동안 열려요.</div>`
      : '',
    '</div>',
  ]
    .filter(Boolean)
    .join('');

  return { subject: `[아몬드영] ${what ? `${what}, ` : ''}${quote.region} 견적 신청`, body };
}
