import { Skeleton } from "@/components/ui/skeleton"

const CARD_COUNT = 5

/**
 * 높이는 실제 섹션을 잰 값이다(모바일 474, md 505, lg 531, xl 587). 다르면 섹션이 채워질 때 아래 화면이 밀린다.
 * 어드민에서 홈 타임세일 진열(줄 수·카드 구성)을 크게 바꾸면 다시 맞춘다.
 */
export function TimeSaleSkeleton() {
  return (
    <div
      aria-hidden
      className="h-[474px] overflow-hidden md:h-[505px] lg:h-[531px] xl:h-[587px]"
    >
      <div className="container mx-auto max-w-[1280px] px-4 py-8 md:px-[32px]">
        <Skeleton className="h-7 w-48 bg-gray-200" />
        <Skeleton className="mt-3 h-5 w-32 bg-gray-200" />

        <div className="mt-6 grid auto-cols-[42%] grid-flow-col gap-3 overflow-hidden md:auto-cols-[calc((100%_-_48px)/4)] md:gap-4 lg:auto-cols-[calc((100%_-_64px)/5)]">
          {Array.from({ length: CARD_COUNT }, (_, index) => (
            <div key={index} className="flex min-w-0 flex-col gap-2">
              <Skeleton className="aspect-square w-full bg-gray-200" />
              <Skeleton className="h-4 w-4/5 bg-gray-200" />
              <Skeleton className="h-4 w-2/5 bg-gray-200" />
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
