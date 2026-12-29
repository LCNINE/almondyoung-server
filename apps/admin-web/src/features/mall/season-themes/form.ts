import type {
  CreateSeasonThemeDto,
  SeasonThemeDto,
  SeasonThemeIntensity,
} from '@/lib/types/dto/products';
import { isoToLocalInput, localInputToIso } from '@/lib/utils/datetime';

export type SeasonThemeFormValue = {
  intensity: SeasonThemeIntensity;
  displayStartAt: string;
  displayEndAt: string;
};

export const EMPTY_SEASON_THEME_FORM: SeasonThemeFormValue = {
  intensity: 'low',
  displayStartAt: '',
  displayEndAt: '',
};

export const INTENSITY_OPTIONS: {
  value: SeasonThemeIntensity;
  label: string;
}[] = [
  { value: 'low', label: '적게' },
  { value: 'medium', label: '보통' },
  { value: 'high', label: '많이' },
];

export const THEME_NAME: Record<SeasonThemeDto['kind'], string> = {
  snow: '눈 내리는 겨울',
};

const DAY_MS = 24 * 60 * 60 * 1000;

export function intensityLabel(intensity: SeasonThemeIntensity): string {
  return (
    INTENSITY_OPTIONS.find((option) => option.value === intensity)?.label ??
    intensity
  );
}

export function seasonThemeFormFromDto(
  dto: SeasonThemeDto
): SeasonThemeFormValue {
  return {
    intensity: dto.intensity,
    displayStartAt: isoToLocalInput(dto.displayStartAt),
    displayEndAt: isoToLocalInput(dto.displayEndAt),
  };
}

/** 분 단위 입력칸에서 바꾸지 않은 일시는 원래 값의 초까지 그대로 보낸다 */
function toIso(input: string, original?: string): string | undefined {
  return original && isoToLocalInput(original) === input
    ? original
    : localInputToIso(input);
}

/** 저장할 수 있으면 서버로 보낼 값, 아니면 고칠 점 */
export function parseSeasonThemeForm(
  value: SeasonThemeFormValue,
  original?: SeasonThemeDto | null
):
  | { dto: CreateSeasonThemeDto; error?: undefined }
  | { dto?: undefined; error: string } {
  const displayStartAt = toIso(value.displayStartAt, original?.displayStartAt);
  const displayEndAt = toIso(value.displayEndAt, original?.displayEndAt);

  if (!displayStartAt || !displayEndAt)
    return { error: '게시 시작과 종료를 모두 입력해 주세요.' };

  if (new Date(displayEndAt) <= new Date(displayStartAt)) {
    return { error: '게시 종료 일시는 시작 일시보다 뒤여야 합니다.' };
  }

  return {
    dto: {
      kind: 'snow',
      intensity: value.intensity,
      displayStartAt,
      displayEndAt,
    },
  };
}

/** 저장 버튼 옆에 보여 줄 기간 설명. 아직 기간이 완성되지 않았으면 null */
export function describePeriod(value: SeasonThemeFormValue): string | null {
  const { dto } = parseSeasonThemeForm(value);

  if (!dto) return null;

  const start = new Date(dto.displayStartAt);
  const end = new Date(dto.displayEndAt);
  const days = Math.ceil((end.getTime() - start.getTime()) / DAY_MS);
  const day = (date: Date) => `${date.getMonth() + 1}월 ${date.getDate()}일`;

  return `${day(start)}부터 ${day(end)}까지 ${days}일 동안 보입니다.`;
}

/** 기간까지 반영한 실제 노출 상태 */
export function seasonThemeDisplayState(
  theme: Pick<SeasonThemeDto, 'isActive' | 'displayStartAt' | 'displayEndAt'>,
  now: number = Date.now()
): { label: string; variant: 'default' | 'secondary' | 'outline' } {
  if (!theme.isActive) return { label: '미사용', variant: 'secondary' };
  if (now < new Date(theme.displayStartAt).getTime())
    return { label: '예약됨', variant: 'outline' };
  if (now >= new Date(theme.displayEndAt).getTime())
    return { label: '종료됨', variant: 'secondary' };

  return { label: '노출 중', variant: 'default' };
}
