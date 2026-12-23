import { useQueryClient } from '@tanstack/react-query';
import { userApi } from '@/lib/api/domains/users';
import { authQueryKeys } from '@/lib/services/auth/query-keys';
import { useMe } from '@/lib/services/users';
import { StockError } from '../utils/stock-write';

export const ME_UNREAD =
  '내 계정을 확인하지 못해 보내지 않았어요. 잠시 뒤 다시 확인해 주세요';

export function useCurrentUser() {
  const qc = useQueryClient();
  const { data: me } = useMe();

  const read = async () => {
    const now = await userApi.getMe().catch(() => {
      throw new StockError(ME_UNREAD);
    });

    if (now.id !== me?.id) {
      qc.setQueryData(authQueryKeys.me(), now);
      void qc.invalidateQueries({ queryKey: authQueryKeys.myPermissions() });
    }

    return now.id;
  };

  return {
    userId: me?.id ?? '',
    /** 새로 보낼 때 쓸 사람. 아직 모르면 읽어 온다. */
    getUserId: async () => me?.id ?? read(),
    /** 남은 요청을 다시 보내기 바로 앞에서 부른다. 계정이 바뀌었으면 던진다. */
    assertSameUser: async (what: string) => {
      if ((await read()) !== me?.id) {
        throw new StockError(
          `로그인한 계정이 바뀌어 앞 사람의 ${what}를 다시 확인하지 않았어요`
        );
      }
    },
  };
}
