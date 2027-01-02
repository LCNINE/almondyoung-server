import { cn } from "@/lib/utils"
import styles from "./flow.module.css"

const STEP_PER_DIGIT = 4
const DELAY_PER_DIGIT_S = 0.25

function strip(target: number, index: number): number[] {
  const steps = 10 + STEP_PER_DIGIT * index

  return Array.from(
    { length: steps + 1 },
    (_, i) => (((target - steps + i) % 10) + 10) % 10
  )
}

export function SlotNumber({
  value,
  className,
}: {
  value: number
  className?: string
}) {
  const text = value.toLocaleString("ko-KR")
  let digitIndex = 0

  return (
    <span
      role="img"
      aria-label={text}
      className={cn("inline-flex align-bottom tabular-nums", className)}
    >
      {Array.from(text).map((char, i) => {
        if (!/\d/.test(char)) return <span key={i}>{char}</span>

        const digits = strip(Number(char), digitIndex)
        const duration = 1 + DELAY_PER_DIGIT_S * digitIndex
        digitIndex++

        return (
          <span key={i} className={styles.reel}>
            <span
              className={styles.strip}
              style={{
                transform: `translateY(-${((digits.length - 1) / digits.length) * 100}%)`,
                animationDuration: `${duration}s`,
              }}
            >
              {digits.map((d, j) => (
                <span key={j}>{d}</span>
              ))}
            </span>
          </span>
        )
      })}
    </span>
  )
}
