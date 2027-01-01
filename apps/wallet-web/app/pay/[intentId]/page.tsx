import { cookies, headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { isAccessTokenUsable, selfOrigin } from '@/lib/auth/access-token';
import { SESSION_COOKIE_NAMES, backendAuthCookieFromToken } from '@/lib/auth/session-cookies';
import {
  getPaymentIntent,
  getPaymentMethods,
  getPointsBalance,
  getBillingMethods,
  getAvailablePaymentMethods,
  getMyBusinessLicense,
  getBankTransferDepositAccount,
  getTossWidgetConfig,
} from '@/lib/wallet-api';
import { buildReturnUrl } from '@/lib/return-url';
import { orderRejectionText } from '@/lib/order-rejection';
import { buildStorefrontUrl } from '@/components/payment/utils';
import { isWalletSessionExpiredError } from '@/lib/auth-expired';
import { PayForm } from './pay-form';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { CheckCircle2, XCircle } from 'lucide-react';
import { createWebLogger } from '@packages/web-observability';

// 쿠키 기반 인증 가드 + 결제별 동적 데이터라 CloudFront/Next 캐시 금지.
// (이게 없으면 엣지가 옛 HTML 을 캐시해 옛 청크를 가리키는 stale 페이지가 서빙됨)
export const dynamic = 'force-dynamic';

const logger = createWebLogger({ component: 'wallet-web.payment.pay', route: '/pay/[intentId]' });

interface Props {
  params: Promise<{ intentId: string }>;
  searchParams: Promise<{
    region?: string;
    toss_fail?: string;
    brandpay_error?: string;
    code?: string;
    message?: string;
    orderId?: string;
  }>;
}

export default async function PayPage({ params, searchParams }: Props) {
  const { intentId } = await params;
  const { region, toss_fail, brandpay_error, code, message, orderId } = await searchParams;

  // 토스 failUrl 이 붙여 보내는 실패 사유. 인증 가드가 쿼리를 떨어뜨리므로 그 전에 남긴다.
  if (toss_fail === '1' && code) {
    logger.warn('wallet.toss_fail.returned', {
      attributes: {
        intent_id: intentId,
        order_id: orderId ?? null,
        code,
        toss_message: message ?? null,
        user_agent: (await headers()).get('user-agent'),
      },
    });
  }

  const cookieStore = await cookies();

  // 인증 가드 (구 Edge middleware 의 /pay 보호를 Node 런타임으로 이전).
  // access token 을 못 쓰면 /auth/ensure 로 보내 14일 refresh token 으로 먼저 갱신 시도한다.
  // (refresh 까지 죽었을 때만 ensure 가 /login silent SSO 로 떨어뜨린다.) Server Component 는
  // 쿠키를 못 바꾸므로 갱신은 Route Handler 인 ensure 가 수행. Node redirect 는 절대 URL Location
  // 을 유지해 iOS Chrome 에서도 정상 동작한다.
  const accessToken = cookieStore.get(SESSION_COOKIE_NAMES.ACCESS_TOKEN)?.value;
  if (!(await isAccessTokenUsable(accessToken))) {
    const internalPath = `/pay/${intentId}${region ? `?region=${region}` : ''}`;
    const ensurePath = `/auth/ensure?redirect_to=${encodeURIComponent(internalPath)}`;
    const origin = selfOrigin();
    redirect(origin ? `${origin}${ensurePath}` : ensurePath);
  }

  // 가드 통과 후: wallet-web 자기 access token 만 백엔드로 전달 (스토어프론트 부모도메인 쿠키 회피).
  const cookieHeader = backendAuthCookieFromToken(accessToken);

  let intent;
  try {
    intent = await getPaymentIntent(intentId, cookieHeader);
  } catch {
    notFound();
  }

  const isRecurring = intent.metadata?.billingMode === 'recurring';

  const [methods, billingMethods, availableMethods] = await Promise.all([
    getPaymentMethods(cookieHeader).catch(() => []),
    isRecurring ? getBillingMethods(cookieHeader) : Promise.resolve([]),
    // region 미지정 → null (필터 미적용, 하위호환).
    // region 명시 → 가용 결제수단 목록. 조회 실패해도 [] 로 막아, 설정 안 된 리전에 다른 리전(KR) 수단이 새지 않게 한다.
    region ? getAvailablePaymentMethods(region, cookieHeader).catch(() => []) : Promise.resolve(null),
  ]);

  if (['AUTHORIZED', 'CAPTURED', 'SUCCEEDED'].includes(intent.status)) {
    const returnUrl = intent.returnUrl
      ? buildReturnUrl(intent.returnUrl, {
          payment_intent_id: intent.id,
          status: 'succeeded',
        })
      : null;
    return (
      <div className="min-h-screen bg-muted/40 flex items-center justify-center p-4">
        <Card className="w-full max-w-sm shadow-sm border border-border/60">
          <CardContent className="pt-10 pb-8 flex flex-col items-center gap-5 text-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-full bg-emerald-50">
              <CheckCircle2 className="h-9 w-9 text-emerald-500" strokeWidth={1.5} />
            </div>
            <div className="space-y-1">
              <h1 className="text-xl font-semibold">결제가 완료되었어요</h1>
              <p className="text-sm text-muted-foreground">결제가 성공적으로 처리되었습니다.</p>
            </div>
            <Separator />
            {returnUrl ? (
              <Button asChild className="w-full h-10">
                <a href={returnUrl}>확인</a>
              </Button>
            ) : (
              <p className="text-xs text-muted-foreground">이 창을 닫아도 됩니다.</p>
            )}
          </CardContent>
        </Card>
      </div>
    );
  }

  if (isRecurring && billingMethods.length === 0) {
    redirect(`/pay/${intentId}/billing-setup?mode=initial&returnUrl=${encodeURIComponent(`/pay/${intentId}`)}`);
  }
  const billingMethodsExist = isRecurring;

  const pointsBalance = await getPointsBalance(cookieHeader).catch(() => ({ confirmed: 0, reserved: 0, available: 0 }));

  // 사업자 정보(사업자번호/대표자명) — 세금계산서·지출증빙 현금영수증 prefill 용. 없으면 null.
  const businessInfo = await getMyBusinessLicense(accessToken);

  if (intent.status === 'CANCELED') {
    const rejection = orderRejectionText(intent.metadata);
    const cartUrl = buildStorefrontUrl(intent.returnUrl, region, '/cart');
    return (
      <div className="min-h-screen bg-muted/40 flex items-center justify-center p-4">
        <Card className="w-full max-w-sm shadow-sm border border-border/60">
          <CardContent className="pt-10 pb-8 flex flex-col items-center gap-5 text-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-full bg-destructive/10">
              <XCircle className="h-9 w-9 text-destructive" strokeWidth={1.5} />
            </div>
            <div className="space-y-1">
              <h1 className="text-xl font-semibold">
                {rejection ? '주문이 접수되지 않았습니다' : '결제가 취소되었어요'}
              </h1>
              <p className="text-sm text-muted-foreground break-keep">{rejection ?? '결제 요청이 취소되었습니다.'}</p>
              {rejection && (
                <p className="text-sm font-medium break-keep">발급된 계좌는 닫혔으니 입금하지 말아 주세요.</p>
              )}
            </div>
            <Separator />
            {rejection && cartUrl ? (
              <Button asChild className="w-full h-10">
                <a href={cartUrl}>장바구니로 돌아가기</a>
              </Button>
            ) : (
              <p className="text-xs text-muted-foreground">이 창을 닫아도 됩니다.</p>
            )}
          </CardContent>
        </Card>
      </div>
    );
  }

  // 무통장 입금대기 상태로 재진입(새로고침/뒤로가기/링크 재방문)한 경우.
  // 계좌 안내는 confirm 응답으로만 채워지는 클라이언트 state 라 재진입하면 사라지고,
  // 결제 폼이 다시 떠서 고객이 "결제가 안 됐나" 하고 취소/재주문하는 사고가 났다.
  // 발급된 계좌를 서버에서 다시 읽어 넘겨 같은 안내 화면을 그대로 복원한다.
  const depositAccount =
    intent.status === 'AWAITING_DEPOSIT' ? await getBankTransferDepositAccount(intentId, cookieHeader) : null;

  let tossWidgetConfig = null;
  try {
    if (methods.some((method) => method.type === 'TOSS')) tossWidgetConfig = await getTossWidgetConfig(cookieHeader);
  } catch (error) {
    const retryPath = `/pay/${intentId}${region ? `?region=${encodeURIComponent(region)}` : ''}`;
    if (isWalletSessionExpiredError(error)) {
      redirect(`/auth/ensure?redirect_to=${encodeURIComponent(retryPath)}`);
    }
    return (
      <main className="flex min-h-screen items-center justify-center p-4">
        <Card className="w-full max-w-sm">
          <CardContent className="space-y-4 pt-6 text-center">
            <h1 className="text-lg font-semibold">결제 설정을 불러오지 못했어요</h1>
            <p role="alert" className="text-sm text-muted-foreground">
              잠시 후 다시 시도해주세요.
            </p>
            <Button asChild className="w-full">
              <a href={retryPath}>다시 시도</a>
            </Button>
          </CardContent>
        </Card>
      </main>
    );
  }

  return (
    <PayForm
      intent={intent}
      methods={methods}
      pointsBalance={pointsBalance}
      billingMethodsExist={billingMethodsExist}
      availableMethods={availableMethods}
      region={region ?? null}
      tossFailed={toss_fail === '1'}
      brandpayFailed={brandpay_error === '1'}
      businessInfo={businessInfo}
      depositAccount={depositAccount}
      tossWidgetConfig={tossWidgetConfig}
    />
  );
}
