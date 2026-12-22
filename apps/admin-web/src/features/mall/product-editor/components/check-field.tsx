'use client';

import { Checkbox } from '@/components/ui/checkbox';

export function CheckField({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex w-fit cursor-pointer items-center gap-2 text-sm">
      <Checkbox
        className="data-[state=checked]:border-[#1c84c6] data-[state=checked]:bg-[#1c84c6]"
        checked={checked}
        onCheckedChange={(next) => onChange(next === true)}
      />
      {label}
    </label>
  );
}
