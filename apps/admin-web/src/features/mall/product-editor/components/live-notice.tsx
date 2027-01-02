import { Button } from '@/components/ui/button';
import { ShellLink } from '@/components/layout/tenant-shell/shell-link';
import { formatDateTime } from '@/lib/utils/date';
import { useMe } from '@/lib/services/auth/queries';
import { useStaffNames } from '@/lib/services/users/queries';
import type { SaveWith } from '../../use-report-work';
import type { LoadedEditor } from '../lib/save-plan';
import { toVersionPath } from '../lib/version-address';
import { products } from '@/lib/api/domains';
import { findOwnerId, isOthersDraft } from '../model/editor-screen';
import { TakeOver } from './take-over';

const NOTICE = 'shadow-card rounded-lg bg-white px-6 py-4 text-sm';

export function AppliedElsewhereNotice({
  onOpenLatest,
}: {
  onOpenLatest: () => void;
}) {
  return (
    <div role="alert" className={NOTICE}>
      <p className="font-semibold">다른 곳에서 먼저 반영했어요.</p>
      <p className="mt-1 text-gray-600">
        그 내용을 덮어쓰지 않으려고 저장을 멈췄어요. 저장하지 못한 내용은 이
        화면에만 있어요. 최신 내용을 열면 사라져요.
      </p>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="mt-2"
        onClick={onOpenLatest}
      >
        최신 내용 보기
      </Button>
    </div>
  );
}

export function OpenElsewhereNotice({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className={NOTICE}>
      <p className="font-semibold">다른 탭에서 이 상품을 고치고 있어요.</p>
      <p className="mt-1 text-gray-600">
        여기서는 볼 수만 있어요. 고치던 탭을 닫은 뒤 다시 시도해 주세요.
      </p>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="mt-2"
        onClick={onRetry}
      >
        다시 시도
      </Button>
    </div>
  );
}

export function OptionsChangedNotice({ onReopen }: { onReopen: () => void }) {
  return (
    <div role="alert" className={NOTICE}>
      <p className="font-semibold">다른 곳에서 옵션이 바뀌었어요.</p>
      <p className="mt-1 text-gray-600">
        그 내용을 지우지 않으려고 저장을 멈췄어요. 저장하지 못한 내용은 이
        화면에만 있어요. 다시 열면 사라져요.
      </p>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="mt-2"
        onClick={onReopen}
      >
        다시 열기
      </Button>
    </div>
  );
}

export function TakenOverNotice({
  masterId,
  versionId,
  sendOverOwner,
  onTaken,
}: {
  masterId: string;
  versionId: string;
  sendOverOwner: SaveWith;
  onTaken: () => void;
}) {
  return (
    <div role="alert" className={NOTICE}>
      <p className="font-semibold">다른 직원이 이어서 작성하고 있어요.</p>
      <p className="mt-1 text-gray-600">
        저장을 멈췄어요. 저장하지 못한 내용은 이 화면에만 있어요.
      </p>
      <TakeOver
        masterId={masterId}
        versionId={versionId}
        readOwnerId={async () =>
          findOwnerId(await products.versions.listByMaster(masterId), versionId)
        }
        losesEdits
        sendOverOwner={sendOverOwner}
        onTaken={onTaken}
      />
    </div>
  );
}

export function LiveNotice({
  version,
  live,
  drafts = [],
  sendOverOwner,
  onTaken,
}: LoadedEditor & { sendOverOwner: SaveWith; onTaken: () => void }) {
  const { data: me, isError } = useMe();
  const owners = [version, ...drafts].flatMap((draft) =>
    isOthersDraft(draft, me?.id) && draft.draftOwnerId
      ? [draft.draftOwnerId]
      : []
  );
  const { data: names } = useStaffNames(owners);
  const nameOf = (ownerId: string | null | undefined) => {
    const name = names?.get(ownerId ?? '');

    return name ? `${name} 님` : '다른 사람';
  };

  if (me && isOthersDraft(version, me.id)) {
    const ownerName = names?.get(version.draftOwnerId ?? '');

    return (
      <div role="status" className={NOTICE}>
        <p className="font-semibold">다른 직원이 작성하던 상품입니다</p>
        <p className="mt-1 text-gray-600">
          {ownerName && `${ownerName} 님이 작성하고 있었어요. `}
          여기서는 볼 수만 있어요.
        </p>
        <TakeOver
          masterId={version.masterId}
          versionId={version.id}
          readOwnerId={async () => version.draftOwnerId ?? null}
          sendOverOwner={sendOverOwner}
          onTaken={onTaken}
        />
      </div>
    );
  }

  if (isError && isOthersDraft(version, undefined)) {
    return (
      <div role="status" className={NOTICE}>
        <p className="font-semibold">
          내 드래프트인지 확인하지 못해서 볼 수만 있어요.
        </p>
        <p className="mt-1 text-gray-600">새로고침한 뒤 다시 열어 주세요.</p>
      </div>
    );
  }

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

  if (drafts.length === 0) {
    return null;
  }

  const mine = drafts.filter((draft) => !isOthersDraft(draft, me?.id));
  const others = drafts.filter((draft) => isOthersDraft(draft, me?.id));

  return (
    <div role="status" className={NOTICE}>
      <p className="font-semibold">쓰던 드래프트가 있어요.</p>
      <p className="mt-1 text-gray-600">
        여기서 새로 고치면 드래프트가 하나 더 생겨요.
      </p>
      <ul className="mt-2 flex flex-col gap-1">
        {[...mine, ...others].map((draft) => (
          <li key={draft.id}>
            <ShellLink
              href={toVersionPath(version.masterId, draft.id)}
              className="font-medium underline underline-offset-4"
            >
              {`${draft.name || '이름 없는 상품'} ${others.includes(draft) ? '보기' : '이어 쓰기'} (${formatDateTime(draft.updatedAt)})`}
            </ShellLink>
            {others.includes(draft) && (
              <span className="text-gray-600">
                {` ${nameOf(draft.draftOwnerId)}이 쓰는 중`}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
