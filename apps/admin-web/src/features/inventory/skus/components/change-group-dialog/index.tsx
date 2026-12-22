'use client';

import { useState, useEffect } from 'react';
import { toast } from 'sonner';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/common/form/form-field';
import {
  isSkuGroupMemberMoved,
  removeSkuFromGroupErrorText,
  useAddSkuToGroup,
  useRemoveSkuFromGroup,
  useSkuGroups,
} from '@/lib/services/inventory';
import type { SkuResponseDto } from '@/lib/types/dto/inventory';
import { GroupSelect } from '../sku-form-dialog/group-select';

type Props = {
  sku: SkuResponseDto | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

export function ChangeGroupDialog({ sku, open, onOpenChange }: Props) {
  const [selectedGroupId, setSelectedGroupId] = useState('');
  const { data: groups } = useSkuGroups();
  const addMutation = useAddSkuToGroup();
  const removeMutation = useRemoveSkuFromGroup();

  useEffect(() => {
    if (open && sku) {
      setSelectedGroupId(sku.groupId ?? '');
    }
  }, [open, sku]);

  if (!sku) return null;

  const initialGroupId = sku.groupId ?? '';
  const unchanged = selectedGroupId === initialGroupId;

  const handleSave = async () => {
    if (unchanged) return;

    try {
      if (selectedGroupId) {
        await addMutation.mutateAsync({ groupId: selectedGroupId, skuId: sku.id });
      } else {
        await removeMutation.mutateAsync({ skuId: sku.id, groupId: initialGroupId });
      }
      toast.success('그룹이 변경되었습니다.');
      onOpenChange(false);
    } catch (e) {
      toast.error(removeSkuFromGroupErrorText(e, '그룹 변경에 실패했습니다.'));

      if (isSkuGroupMemberMoved(e)) {
        onOpenChange(false);
      }
    }
  };

  const isPending = addMutation.isPending || removeMutation.isPending;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>그룹 변경</DialogTitle>
        </DialogHeader>

        <div className="py-2 space-y-1">
          <p className="text-sm text-muted-foreground mb-3">
            <span className="font-medium text-foreground">{sku.code}</span> 의 그룹을 변경합니다.
          </p>
          <FormField label="SKU 그룹" htmlFor="change-group-select">
            <GroupSelect
              id="change-group-select"
              groups={groups ?? []}
              value={selectedGroupId}
              onChange={setSelectedGroupId}
            />
          </FormField>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            취소
          </Button>
          <Button onClick={handleSave} disabled={isPending || unchanged}>
            {isPending ? '저장 중…' : '저장'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
