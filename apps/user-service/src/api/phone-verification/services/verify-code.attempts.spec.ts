import { VerifyCodeService } from './verify-code.service';
import { PhoneVerificationException } from '../exceptions/phone-verification.exceptions';
import { readPhoneProof } from '../phone-proof';

const SECRET = 'proof-secret';
const PHONE = '+821012345678';

interface Row {
  id: number;
  code: string;
  attempts: number;
  maxAttempts: number;
  isVerified: boolean;
  verifiedAt: Date | null;
}

/**
 * 행 하나를 든 가짜 DB. 시도 횟수 쓰기(`.returning()` 이 붙은 update)는 실제 DB 처럼 «조건부로 한 번에» 한다 —
 * 서비스가 읽은 값으로 쓰지 않고 DB 에 맡기는지를 보려는 것이다.
 */
function makeService(row: Row | null) {
  const select = () => {
    const chain: Record<string, unknown> = {};
    for (const step of ['from', 'where', 'orderBy']) chain[step] = () => chain;
    // 읽기는 그 시점의 사본을 준다 — 동시 요청이 같은 옛 값을 읽는 상황.
    chain.limit = () => Promise.resolve(row ? [{ ...row }] : []);
    return chain;
  };

  const update = () => ({
    set: (values: Record<string, unknown>) => ({
      where: () => {
        const claim = {
          returning: () => {
            if (!row || row.attempts >= row.maxAttempts) return Promise.resolve([]);
            row.attempts += 1;
            return Promise.resolve([{ attempts: row.attempts, maxAttempts: row.maxAttempts }]);
          },
        };
        const settle = () => {
          if (row) {
            row.isVerified = values.isVerified as boolean;
            row.verifiedAt = values.verifiedAt as Date;
            row.attempts -= 1;
          }
          return Promise.resolve();
        };
        // 시도 쓰기는 .returning(), 인증 완료 쓰기는 await.
        return Object.assign({ then: (ok: () => void, bad: (e: unknown) => void) => settle().then(ok, bad) }, claim);
      },
    }),
  });

  const service = new VerifyCodeService({ db: { select, update } } as never, '1', {
    getOrThrow: () => SECRET,
  } as never);
  return service;
}

const row = (over: Partial<Row> = {}): Row => ({
  id: 7,
  code: '123456',
  attempts: 0,
  maxAttempts: 3,
  isVerified: false,
  verifiedAt: null,
  ...over,
});

const errorCodeOf = async (p: Promise<unknown>) => {
  const error = await p.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(PhoneVerificationException);
  return (error as PhoneVerificationException).getErrorCode();
};

describe('인증번호 확인 — 시도 횟수', () => {
  it('동시에 들어온 틀린 코드도 한도만큼만 비교된다', async () => {
    const state = row();
    const service = makeService(state);

    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        errorCodeOf(service.verifyCode({ phoneNumber: PHONE, code: String(200000 + i) })),
      ),
    );

    expect(results.filter((c) => c === 'INVALID_VERIFICATION_CODE')).toHaveLength(3);
    expect(results.filter((c) => c === 'MAX_ATTEMPTS_EXCEEDED')).toHaveLength(17);
    expect(state.attempts).toBe(3);
  });

  it('한도를 다 쓴 뒤에는 맞는 코드도 통과하지 못한다', async () => {
    const state = row({ attempts: 3 });
    const service = makeService(state);

    expect(await errorCodeOf(service.verifyCode({ phoneNumber: PHONE, code: '123456' }))).toBe('MAX_ATTEMPTS_EXCEEDED');
    expect(state.isVerified).toBe(false);
  });

  it('맞힌 시도는 횟수를 쓰지 않는다 — 같은 코드를 다시 내도 통과한다', async () => {
    const state = row({ attempts: 2 });
    const service = makeService(state);

    await service.verifyCode({ phoneNumber: PHONE, code: '123456' });
    await service.verifyCode({ phoneNumber: PHONE, code: '123456' });

    expect(state.attempts).toBe(2);
    expect(state.isVerified).toBe(true);
  });

  it('인증을 마친 기록에도 틀린 코드는 횟수를 쓴다', async () => {
    const state = row({ isVerified: true, verifiedAt: new Date() });
    const service = makeService(state);

    for (let i = 0; i < 3; i += 1) {
      expect(await errorCodeOf(service.verifyCode({ phoneNumber: PHONE, code: '000000' }))).toBe(
        'INVALID_VERIFICATION_CODE',
      );
    }
    expect(await errorCodeOf(service.verifyCode({ phoneNumber: PHONE, code: '123456' }))).toBe('MAX_ATTEMPTS_EXCEEDED');
  });

  it('기록이 없으면 다시 요청하라고 답한다', async () => {
    const service = makeService(null);
    expect(await errorCodeOf(service.verifyCode({ phoneNumber: PHONE, code: '123456' }))).toBe('NO_VALID_VERIFICATION');
  });
});

describe('인증번호 확인 — 증표', () => {
  it('맞히면 그 번호·테넌트·기록에 묶인 증표를 준다', async () => {
    const service = makeService(row());

    const result = await service.verifyCode({ phoneNumber: PHONE, code: '123456' });

    expect(result.message).toBe('인증이 완료되었습니다');
    expect(readPhoneProof(SECRET, result.verificationToken)).toMatchObject({ vid: 7, phone: PHONE, tenant: '1' });
  });

  it('다시 확인해도 증표의 만료는 처음 인증한 때부터 센다', async () => {
    const verifiedAt = new Date(Date.now() - 9 * 60 * 1000);
    const service = makeService(row({ isVerified: true, verifiedAt }));

    const result = await service.verifyCode({ phoneNumber: PHONE, code: '123456' });

    expect(readPhoneProof(SECRET, result.verificationToken)?.exp).toBe(verifiedAt.getTime() + 10 * 60 * 1000);
    expect(readPhoneProof(SECRET, result.verificationToken, Date.now() + 2 * 60 * 1000)).toBeNull();
  });

  it('다른 비밀로는 읽히지 않고, 손댄 증표도 읽히지 않는다', async () => {
    const service = makeService(row());
    const { verificationToken } = await service.verifyCode({ phoneNumber: PHONE, code: '123456' });

    expect(readPhoneProof('other', verificationToken)).toBeNull();
    const [body, signature] = verificationToken.split('.');
    const forged = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), phone: '+821099998888' }),
    ).toString('base64url');
    expect(readPhoneProof(SECRET, `${forged}.${signature}`)).toBeNull();
    expect(readPhoneProof(SECRET, 'garbage')).toBeNull();
  });
});
