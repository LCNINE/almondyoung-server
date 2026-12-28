'use client';

import { useId } from 'react';
import { Checkbox } from '@/components/ui/checkbox';

export function CheckField({
  label,
  checked,
  blockedReason = null,
  onChange,
}: {
  label: string;
  checked: boolean;
  blockedReason?: string | null;
  onChange: (checked: boolean) => void;
}) {
  const reasonId = useId();

  return (
    <div>
      <label className="flex w-fit cursor-pointer items-center gap-2 text-sm">
        <Checkbox
          className="data-[state=checked]:border-[#1c84c6] data-[state=checked]:bg-[#1c84c6]"
          checked={checked}
          disabled={blockedReason !== null}
          aria-describedby={blockedReason === null ? undefined : reasonId}
          onCheckedChange={(next) => onChange(next === true)}
        />
        {label}
      </label>
      {blockedReason !== null && (
        <p id={reasonId} className="mt-1 text-sm text-gray-600">
          {blockedReason}
        </p>
      )}
    </div>
  );
}
