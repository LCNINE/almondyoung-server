import { BadRequestError } from '@app/shared';
import type { FastifyRequest } from 'fastify';
import { MAX_IMAGE_BYTES, MAX_IMAGES, MAX_TOTAL_IMAGE_BYTES } from './privacy-incident-reports.constants';
import type { SubmitReportInput } from './types';

/** main.ts 가 `@fastify/multipart` 에 거는 한도 — 받는 동안 넘으면 스트림을 끊는다. */
export const REPORT_MULTIPART_LIMITS = {
  fileSize: MAX_IMAGE_BYTES,
  files: MAX_IMAGES,
  fields: 10,
  // 피해 내용 2,000자(한글 3바이트)에 여유를 둔 값. 넘으면 파서가 조용히 자르므로 아래에서 400 으로 바꾼다.
  fieldSize: 16 * 1024,
} as const;

const TEXT_FIELDS = ['name', 'phoneNumber', 'damageDescription', 'consent'] as const;
type TextField = (typeof TEXT_FIELDS)[number];

const isTextField = (name: string): name is TextField => TEXT_FIELDS.some((field) => field === name);

/** 제보 폼(multipart)을 읽는다. 값의 옳고 그름은 Manager 가 본다 — 여기서는 모양만 맞춘다. */
export async function readReportForm(request: FastifyRequest): Promise<Omit<SubmitReportInput, 'userId'>> {
  if (!request.isMultipart()) throw new BadRequestError('multipart/form-data 로 보내 주세요.');

  const text: Partial<Record<TextField, string>> = {};
  const images: SubmitReportInput['images'] = [];
  // 로그인 없이 열린 경로다 — 검증·횟수 제한보다 먼저 본문이 메모리에 쌓이므로, 합계 상한을 받는 도중에 건다.
  let receivedBytes = 0;
  try {
    for await (const part of request.parts()) {
      if (part.type === 'file') {
        if (part.fieldname !== 'images') throw new BadRequestError('알 수 없는 첨부입니다.');
        const buffer = await part.toBuffer();
        receivedBytes += buffer.length;
        if (receivedBytes > MAX_TOTAL_IMAGE_BYTES) throw new BadRequestError('캡처 용량이 너무 큽니다.');
        images.push({ buffer, originalName: part.filename });
      } else if (isTextField(part.fieldname) && typeof part.value === 'string') {
        if (part.valueTruncated) throw new BadRequestError('입력한 내용이 너무 깁니다.');
        text[part.fieldname] = part.value;
      }
    }
  } catch (error) {
    // 한도 초과를 그대로 올리면 500 이 된다 — 보낸 쪽이 고칠 수 있는 400 으로 바꾼다.
    const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : '';
    if (code.startsWith('FST_')) throw new BadRequestError('캡처는 3장까지, 장당 4MB 까지 올릴 수 있습니다.');
    throw error;
  }

  return {
    name: text.name ?? '',
    phoneNumber: text.phoneNumber ?? '',
    damageDescription: text.damageDescription,
    consent: text.consent === 'true',
    images,
  };
}
