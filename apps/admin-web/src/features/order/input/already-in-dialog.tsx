'use client';

import { LIST_BUTTON_PRIMARY } from '@/components/common/list-styles';
import { ListDialog } from '@/features/order/history/components/list/list-dialog';

export function AlreadyInDialog({
  title,
  body,
  details,
  guide,
  onClose,
}: {
  title: string;
  body: string;
  details: string[];
  guide: string;
  onClose: () => void;
}) {
  return (
    <ListDialog
      title={title}
      className="sm:max-w-[440px]"
      onClose={onClose}
      footer={
        <button type="button" className={LIST_BUTTON_PRIMARY} onClick={onClose}>
          확인
        </button>
      }
    >
      <div className="space-y-2 px-1 py-3 text-[13px] leading-5">
        <p className="font-bold">{body}</p>
        {details.map((detail) => (
          <p key={detail} className="text-[#666]">
            {detail}
          </p>
        ))}
        <p>{guide}</p>
      </div>
    </ListDialog>
  );
}
