'use client';

// Since QueryClientProvider relies on useContext under the hood, we have to put 'use client' on top
import {
  isServer,
  MutationCache,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';

export function makeQueryClient() {
  // 무엇을 저장하든 사이드바 단계 숫자를 다시 센다. 진행 중인 조회는 이어 받아 연속 저장이 요청을 쌓지 않는다
  const client: QueryClient = new QueryClient({
    mutationCache: new MutationCache({
      onSuccess: () =>
        client.invalidateQueries(
          { predicate: (query) => query.meta?.menuCount === true },
          { cancelRefetch: false }
        ),
    }),
    defaultOptions: {
      queries: {
        staleTime: 5 * 60 * 1000, // 5분
        gcTime: 10 * 60 * 1000, // 10분 (이전 cacheTime)
        retry: 2,
        refetchOnWindowFocus: false,
        refetchOnMount: true,
        refetchOnReconnect: true,
      },
      mutations: {
        // mutation 은 재시도하지 않는다(#963). 재시도가 안전한지는 메서드·멱등 키를 보는
        // axios 인터셉터(lib/api/client.ts)가 판단하는데, 여기서 mutationFn 을 다시 부르면
        // 그 판단을 건너뛴 새 요청이 나간다 — 커밋 후 응답만 잃은 요청이 두 번 처리되거나
        // (생성 중복) 상태 전이 409 로 돌아와 성공한 동작이 실패로 보인다.
        retry: false,
      },
    },
  });

  return client;
}

let browserQueryClient: QueryClient | undefined = undefined;

function getQueryClient() {
  if (isServer) {
    // Server: always make a new query client
    return makeQueryClient();
  } else {
    // Browser: make a new query client if we don't already have one
    // This is very important, so we don't re-make a new client if React
    // suspends during the initial render. This may not be needed if we
    // have a suspense boundary BELOW the creation of the query client
    if (!browserQueryClient) browserQueryClient = makeQueryClient();
    return browserQueryClient;
  }
}

export default function QueryProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  // NOTE: Avoid useState when initializing the query client if you don't
  //       have a suspense boundary between this and the code that may
  //       suspend because React will throw away the client on the initial
  //       render if it suspends and there is no boundary
  const queryClient = getQueryClient();

  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}
