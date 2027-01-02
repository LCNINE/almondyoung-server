import { displayReportPhone, privacyIncidentReportCsv } from './report-csv';

describe('유출 피해제보 CSV', () => {
  it('접수 시각은 한국 시각, 번호는 하이픈을 넣어 앞자리 0 이 지워지지 않게 한다', () => {
    const csv = privacyIncidentReportCsv([
      {
        id: 'r1',
        name: '김원장',
        phoneNumber: '01012345678',
        createdAt: '2026-12-15T01:02:03.000Z',
        damageDescription: '스팸 전화, "대출" 문자',
        imageCount: 2,
      },
      { id: 'r2', name: '=cmd', phoneNumber: '0112345678', createdAt: '2026-12-15T15:30:00.000Z', damageDescription: null, imageCount: 1 },
    ]);

    expect(csv).toBe(
      '﻿접수시각,이름,휴대폰번호,피해내용,캡처수\r\n' +
        '2026-12-15 10:02,김원장,010-1234-5678,"스팸 전화, ""대출"" 문자",2\r\n' +
        "2026-12-16 00:30,'=cmd,011-234-5678,,1\r\n",
    );
  });

  it('서버가 가린 번호는 그대로 보인다', () => {
    expect(displayReportPhone('010****5678')).toBe('010****5678');
  });
});
