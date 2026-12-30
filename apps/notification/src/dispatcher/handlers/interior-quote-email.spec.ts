import type { InteriorQuoteRequestedPayload } from '@packages/event-contracts/streams/interior.stream';
import { markdownToEmailHtml } from '@packages/email-layout';
import { interiorQuoteEmail } from './interior-quote-email';

const quote: InteriorQuoteRequestedPayload = {
  requestId: 'r',
  contactId: 'c',
  recipientEmail: 'builder@example.com',
  customerName: '김원장',
  customerPhone: '010-0000-0000',
  tours: [{ id: 't1', name: '매장', categoryName: '네일', photoUrl: 'https://f/p', has3d: true }],
  likes: ['COLOR', 'LIGHT'],
  region: '부천 중동',
  areaM2: 39.67,
  timing: 'NOW',
  budget: '10M_30M',
  note: null,
  files: [
    { fileId: 'f1', kind: 'site', isImage: true },
    { fileId: 'f2', kind: 'site', isImage: false },
    { fileId: 'f3', kind: 'lease', isImage: true },
  ],
  shareToken: 'key',
  requestedAt: '2026-12-30T00:00:00.000Z',
};

describe('interiorQuoteEmail', () => {
  it('제목에 업종·평수·위치를 적고 자료는 열쇠가 든 링크로 준다', () => {
    const { subject, body } = interiorQuoteEmail(quote, 'https://shop.example/');

    expect(subject).toBe('[아몬드영] 네일 12평, 부천 중동 견적 신청');
    expect(body).toContain('href="tel:01000000000"');
    expect(body).toContain('마음에 든 점: 색감, 조명');
    expect(body).toContain('https://shop.example/api/interior-quote-file/key/f2');
    expect(body).toContain('현장 사진·영상 2');
  });

  it('현장 사진은 본문에 보이고 영상과 계약서는 링크로만 준다', () => {
    const { body } = interiorQuoteEmail(quote, 'https://shop.example');

    expect(body).toContain('<img src="https://shop.example/api/interior-quote-file/key/f1"');
    expect(body).not.toContain('<img src="https://shop.example/api/interior-quote-file/key/f2"');
    expect(body).not.toContain('<img src="https://shop.example/api/interior-quote-file/key/f3"');
    expect(body).toContain('href="https://shop.example/api/interior-quote-file/key/f3"');
  });

  it('넓이를 모르면 제목에서 빼고 계약서를 보라고 적는다', () => {
    const { subject, body } = interiorQuoteEmail({ ...quote, areaM2: null, tours: [] }, 'https://shop.example');

    expect(subject).toBe('[아몬드영] 부천 중동 견적 신청');
    expect(body).toContain('임대차계약서를 봐 주세요');
  });

  it('고객이 적은 글은 태그도 마크다운 링크도 되지 않는다', () => {
    const note = '<script>x</script>\n\n[누르세요](https://evil.example)';
    const html = markdownToEmailHtml(interiorQuoteEmail({ ...quote, note }, 'https://shop.example').body);

    expect(html).not.toContain('<script>');
    expect(html).not.toContain('href="https://evil.example"');
    expect(html).toContain('background:#ffa500');
  });
});
