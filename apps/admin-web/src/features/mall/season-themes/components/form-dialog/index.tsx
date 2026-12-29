'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Can } from '@/components/auth/can';
import { PermissionReadOnly } from '@/components/auth/permission-read-only';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  useCreateSeasonTheme,
  useUpdateSeasonTheme,
} from '@/lib/services/products';
import type { SeasonThemeDto } from '@/lib/types/dto/products';
import {
  describePeriod,
  EMPTY_SEASON_THEME_FORM,
  INTENSITY_OPTIONS,
  parseSeasonThemeForm,
  seasonThemeFormFromDto,
  type SeasonThemeFormValue,
} from '../../form';
import { SnowPreview, type PreviewDevice } from '../snow-preview';

type Props = {
  open: boolean;
  /** 없으면 등록, 있으면 수정 */
  target: SeasonThemeDto | null;
  onOpenChange: (open: boolean) => void;
};

export function SeasonThemeFormDialog({ open, target, onOpenChange }: Props) {
  const [form, setForm] = useState<SeasonThemeFormValue>(
    EMPTY_SEASON_THEME_FORM
  );
  const [device, setDevice] = useState<PreviewDevice>('pc');
  const [error, setError] = useState<string | null>(null);
  const createMutation = useCreateSeasonTheme();
  const updateMutation = useUpdateSeasonTheme();
  const isEdit = target !== null;
  const isPending = createMutation.isPending || updateMutation.isPending;

  useEffect(() => {
    if (!open) return;

    setForm(target ? seasonThemeFormFromDto(target) : EMPTY_SEASON_THEME_FORM);
    setDevice('pc');
    setError(null);
  }, [open, target]);

  const set = (next: Partial<SeasonThemeFormValue>) => {
    setForm((prev) => ({ ...prev, ...next }));
    setError(null);
  };

  const handleSubmit = async () => {
    const { dto, error: formError } = parseSeasonThemeForm(form);

    if (!dto) {
      setError(formError);
      return;
    }

    try {
      if (target) {
        const { intensity, displayStartAt, displayEndAt } = dto;
        await updateMutation.mutateAsync({
          id: target.id,
          dto: { intensity, displayStartAt, displayEndAt },
        });
        toast.success('시즌 테마가 수정되었습니다.');
      } else {
        await createMutation.mutateAsync(dto);
        toast.success('시즌 테마가 등록되었습니다.');
      }

      onOpenChange(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : '저장에 실패했습니다.');
    }
  };

  const period = describePeriod(form);

  const fields = (
    <div className="grid gap-5 px-6 pt-5 pb-6 md:grid-cols-3">
      <div className="grid content-start gap-2">
        <Label id="season-theme-intensity">눈의 양</Label>
        <Tabs
          value={form.intensity}
          onValueChange={(value) => {
            const option = INTENSITY_OPTIONS.find(
              (item) => item.value === value
            );
            if (option) set({ intensity: option.value });
          }}
        >
          <TabsList className="w-full" aria-labelledby="season-theme-intensity">
            {INTENSITY_OPTIONS.map(({ value, label }) => (
              <TabsTrigger key={value} value={value}>
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>
      <div className="grid content-start gap-2">
        <Label htmlFor="season-theme-start">게시 시작</Label>
        <Input
          id="season-theme-start"
          type="datetime-local"
          value={form.displayStartAt}
          onChange={(e) => set({ displayStartAt: e.target.value })}
        />
      </div>
      <div className="grid content-start gap-2">
        <Label htmlFor="season-theme-end">게시 종료</Label>
        <Input
          id="season-theme-end"
          type="datetime-local"
          value={form.displayEndAt}
          onChange={(e) => set({ displayEndAt: e.target.value })}
        />
      </div>
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-0 overflow-hidden p-0 sm:max-w-[960px]">
        <div className="flex items-center justify-between py-4 pr-14 pl-6">
          <DialogTitle>{isEdit ? '테마 수정' : '테마 등록'}</DialogTitle>
          <Tabs
            value={device}
            onValueChange={(value) =>
              setDevice(value === 'mobile' ? 'mobile' : 'pc')
            }
          >
            <TabsList aria-label="미리보기 화면">
              <TabsTrigger value="pc" className="px-4">
                PC
              </TabsTrigger>
              <TabsTrigger value="mobile" className="px-4">
                모바일
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
        <DialogDescription className="sr-only">
          기간과 눈의 양을 정합니다. 고객에게 보이는 모습을 미리 볼 수 있습니다.
        </DialogDescription>

        <div className="bg-muted flex h-[226px] items-center justify-center border-y px-6">
          <SnowPreview device={device} intensity={form.intensity} />
        </div>

        {isEdit ? (
          <PermissionReadOnly run={useUpdateSeasonTheme}>
            {fields}
          </PermissionReadOnly>
        ) : (
          fields
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 border-t px-6 py-3.5">
          <p
            role="status"
            className={
              error
                ? 'text-destructive flex-1 text-sm'
                : 'text-muted-foreground flex-1 text-sm'
            }
          >
            {error ??
              (period && `${period} 장바구니와 결제 화면에는 나오지 않습니다.`)}
          </p>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isPending}
          >
            취소
          </Button>
          <Can run={isEdit ? useUpdateSeasonTheme : useCreateSeasonTheme}>
            <Button onClick={handleSubmit} disabled={isPending}>
              {isEdit ? '저장' : '등록'}
            </Button>
          </Can>
        </div>
      </DialogContent>
    </Dialog>
  );
}
