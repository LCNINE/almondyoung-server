import { Check } from 'lucide-react';

export interface WorkStep {
  title: string;
  value?: string;
}

export function WorkSteps({
  steps,
  current,
  instruction,
  hint,
  compact = false,
  label,
}: {
  steps: WorkStep[];
  current: number;
  instruction: string;
  hint?: string;
  compact?: boolean;
  label?: string;
}) {
  return (
    <div className="space-y-3">
      <ol
        aria-label={label}
        className={`grid gap-2 ${compact ? 'rounded-2xl border border-[#e3e6ea] bg-white p-2' : ''}`}
        style={{
          gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))`,
        }}
      >
        {steps.map((step, index) => {
          const done = index < current;
          const now = index === current;

          return (
            <li
              key={step.title}
              aria-current={now ? 'step' : undefined}
              aria-label={`${step.title}${done ? ' 완료' : now ? ' 지금' : ''}${step.value ? ` ${step.value}` : ''}`}
              className={
                compact
                  ? 'flex flex-col items-center gap-1 py-1 text-center'
                  : `flex items-center gap-3 rounded-2xl px-4 py-3 ${now ? 'bg-[#eff6ff] shadow-[inset_0_0_0_2px_#2563eb]' : 'border border-[#e3e6ea] bg-white'}`
              }
            >
              <span
                aria-hidden
                className={`grid h-6 w-6 shrink-0 place-items-center rounded-full text-xs font-bold ${done ? 'bg-[#16a34a] text-white' : now ? 'bg-[#2563eb] text-white' : 'bg-[#e4e4e7] text-[#71717a]'}`}
              >
                {done ? <Check className="h-3.5 w-3.5" /> : index + 1}
              </span>
              <span className="min-w-0" aria-hidden>
                <span
                  className={`block truncate font-semibold ${compact ? 'text-[11px]' : 'text-[13px]'} ${now ? 'text-[#1d4ed8]' : done ? 'text-[#18181b]' : 'text-[#71717a]'}`}
                >
                  {step.title}
                </span>
                {!compact && step.value ? (
                  <span className="block truncate text-xs text-[#71717a]">
                    {step.value}
                  </span>
                ) : null}
              </span>
            </li>
          );
        })}
      </ol>
      <div>
        <h2
          className={`font-bold tracking-[-0.6px] text-[#18181b] ${compact ? 'text-[21px]' : 'text-[26px]'}`}
        >
          {instruction}
        </h2>
        {hint ? (
          <p className="mt-1 text-[13px] text-[#71717a]">{hint}</p>
        ) : null}
      </div>
    </div>
  );
}
