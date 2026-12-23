import { ShellLink } from '@/components/layout/tenant-shell/shell-link';
import { formatDateTime } from '@/lib/utils/date';
import type { LoadedEditor } from '../lib/save-plan';
import { toVersionPath } from '../lib/version-address';

const NOTICE = 'shadow-card rounded-lg bg-white px-6 py-4 text-sm';

export function LiveNotice({ version, live, drafts }: LoadedEditor) {
  if (!live) {
    return null;
  }

  if (version.id !== live.version.id) {
    return version.parentVersionId === live.version.id ? null : (
      <div role="status" className={NOTICE}>
        <p className="font-semibold">
          이 드래프트를 쓰는 동안 쇼핑몰 내용이 바뀌었어요.
        </p>
        <p className="mt-1 text-gray-600">
          반영하면 지금 쇼핑몰 내용이 이 드래프트 내용으로 바뀌어요. 반영하기
          전에 바뀐 내용을 꼭 확인해 주세요.
        </p>
      </div>
    );
  }

  if (!drafts?.length) {
    return null;
  }

  return (
    <div role="status" className={NOTICE}>
      <p className="font-semibold">쓰던 드래프트가 있어요.</p>
      <p className="mt-1 text-gray-600">
        여기서 새로 고치면 드래프트가 하나 더 생겨요.
      </p>
      <ul className="mt-2 flex flex-col gap-1">
        {drafts.map((draft) => (
          <li key={draft.id}>
            <ShellLink
              href={toVersionPath(version.masterId, draft.id)}
              className="font-medium underline underline-offset-4"
            >
              {`${draft.name || '이름 없는 상품'} 이어 쓰기 (${formatDateTime(draft.updatedAt)})`}
            </ShellLink>
          </li>
        ))}
      </ul>
    </div>
  );
}
