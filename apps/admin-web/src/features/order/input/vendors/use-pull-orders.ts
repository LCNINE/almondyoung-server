'use client';

import { useEffect, useRef, useState } from 'react';
import { siteLabel } from '@/lib/api/domains/sales-channel/vocabulary';
import type { CollectedChannel } from '@/lib/api/domains/orders/order-inputs.client';
import { getServerDenyMessage } from '@/lib/api/server-error';
import { useRunOrderCollection } from '@/lib/services/channel/mutations';
import { useOrderCollectionStatus } from '@/lib/services/channel/queries';
import { useRefreshOrderInputs } from '@/lib/services/orders/order-inputs';
import { finishedText, type PullBusy } from './collection-view';

type Outcome = { ok: boolean; text: string };

/** 자동가져오기를 누르고 끝날 때까지 수집 상태를 따라간다 */
export function usePullOrders() {
  const run = useRunOrderCollection();
  const refreshInputs = useRefreshOrderInputs();
  // 요청을 보낸 채널과 접수된 시각. 접수 전이면 null
  const [following, setFollowing] = useState<
    ReadonlyMap<CollectedChannel, number | null>
  >(new Map());
  const [outcomes, setOutcomes] = useState<
    ReadonlyMap<CollectedChannel, Outcome>
  >(new Map());
  const [busy, setBusy] = useState<readonly PullBusy[]>([]);
  const sent = useRef(new Set<CollectedChannel>());
  const status = useOrderCollectionStatus({ following: following.size > 0 });
  const { data, dataUpdatedAt } = status;

  const follow = (channel: CollectedChannel, acceptedAt: number | null) =>
    setFollowing((prev) => new Map(prev).set(channel, acceptedAt));

  const stop = (channels: CollectedChannel[]) => {
    channels.forEach((channel) => sent.current.delete(channel));
    setFollowing(
      (prev) =>
        new Map([...prev].filter(([channel]) => !channels.includes(channel)))
    );
  };

  useEffect(() => {
    const done = (data ?? []).filter((row) => {
      const acceptedAt = following.get(row.channel) ?? null;

      return acceptedAt !== null && dataUpdatedAt >= acceptedAt && !row.running;
    });

    if (done.length === 0) {
      return;
    }

    stop(done.map((row) => row.channel));
    setOutcomes(
      (prev) =>
        new Map([
          ...prev,
          ...done.map((row) => [row.channel, finishedText(row)] as const),
        ])
    );
    void refreshInputs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, dataUpdatedAt, following]);

  const pullOne = async (channel: CollectedChannel) => {
    if (sent.current.has(channel)) {
      return;
    }

    sent.current.add(channel);
    follow(channel, null);
    setOutcomes(
      (prev) => new Map([...prev].filter(([other]) => other !== channel))
    );

    try {
      const response = await run.mutateAsync(channel);
      follow(channel, Date.now());

      if (response.result === 'already_running') {
        setBusy((prev) => [
          ...prev.filter((other) => other.channel !== channel),
          {
            channel,
            runningSince: response.runningSince ?? null,
            startedBy: response.startedBy ?? null,
          },
        ]);
      }
    } catch (error) {
      stop([channel]);
      setOutcomes((prev) =>
        new Map(prev).set(channel, {
          ok: false,
          text: `${siteLabel(channel)} : ${getServerDenyMessage(error, '가져오기를 시작하지 못했습니다.')}`,
        })
      );
    }
  };

  return {
    status,
    outcomes: [...outcomes.values()],
    busy: busy[0] ?? null,
    dismissBusy: () => setBusy((prev) => prev.slice(1)),
    isPulling: (channel: CollectedChannel) =>
      following.has(channel) ||
      (data ?? []).some((row) => row.channel === channel && row.running),
    pull: (channels: CollectedChannel[]) =>
      channels.forEach((channel) => void pullOne(channel)),
  };
}
