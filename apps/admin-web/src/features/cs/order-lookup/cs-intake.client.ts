import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '@/lib/api/client';

export interface CreateCsIntakeInput {
  intakeId: string;
  salesOrderId: string;
  subject: string;
  description?: string;
  initialStatus: 'open' | 'closed';
  priority: 'normal' | 'high';
  /** 결과 불명 초안은 앞으로 추가될 코드값도 같은 본문으로 재시도한다. */
  contactReason?: string;
}

export interface CsIntakeResult {
  intakeId: string;
  caseId: string;
  linkId: string;
  result: 'created' | 'already_saved';
}

export async function createCsIntake(
  input: CreateCsIntakeInput
): Promise<CsIntakeResult> {
  const response = await client.post<unknown>(
    `${ALMONDYOUNG_API_BASE_URL}/cs-intakes`,
    input
  );
  const value = response.data;

  if (typeof value !== 'object' || value === null) {
    throw new Error('저장 여부를 확인할 수 없습니다.');
  }

  const row = value as Record<string, unknown>;
  if (
    row.intakeId !== input.intakeId ||
    row.caseId !== input.intakeId ||
    typeof row.linkId !== 'string' ||
    (row.result !== 'created' && row.result !== 'already_saved')
  ) {
    throw new Error('저장 여부를 확인할 수 없습니다.');
  }

  return {
    intakeId: row.intakeId,
    caseId: row.caseId,
    linkId: row.linkId,
    result: row.result,
  };
}
