import { BadRequestError } from '@app/shared';
import type { FastifyRequest } from 'fastify';
import { readReportForm } from '../read-report-form';

type Part =
  | { type: 'field'; fieldname: string; value: unknown }
  | { type: 'file'; fieldname: string; filename: string; toBuffer: () => Promise<Buffer> };

const field = (fieldname: string, value: unknown): Part => ({ type: 'field', fieldname, value });
const file = (fieldname: string, filename: string, bytes: string): Part => ({
  type: 'file',
  fieldname,
  filename,
  toBuffer: () => Promise.resolve(Buffer.from(bytes)),
});

const request = (parts: Part[], options: { multipart?: boolean; failWith?: string } = {}) =>
  ({
    isMultipart: () => options.multipart ?? true,
    parts: async function* () {
      for (const part of parts) yield await Promise.resolve(part);
      if (options.failWith) throw Object.assign(new Error('limit'), { code: options.failWith });
    },
  }) as unknown as FastifyRequest;

describe('readReportForm', () => {
  it('글자 칸과 images 파일을 순서대로 읽는다', async () => {
    const form = await readReportForm(
      request([
        field('name', '김원장'),
        field('phoneNumber', '010-1234-5678'),
        file('images', 'a.png', 'first'),
        field('damageDescription', '스팸 전화'),
        field('consent', 'true'),
        file('images', 'b.png', 'second'),
      ]),
    );

    expect(form).toEqual({
      name: '김원장',
      phoneNumber: '010-1234-5678',
      damageDescription: '스팸 전화',
      consent: true,
      images: [
        { buffer: Buffer.from('first'), originalName: 'a.png' },
        { buffer: Buffer.from('second'), originalName: 'b.png' },
      ],
    });
  });

  it("consent 는 'true' 일 때만 동의다", async () => {
    const form = await readReportForm(request([field('consent', 'on')]));

    expect(form).toMatchObject({ name: '', phoneNumber: '', consent: false, images: [] });
    expect(form.damageDescription).toBeUndefined();
  });

  it('images 가 아닌 파일 칸은 거절한다', async () => {
    await expect(readReportForm(request([file('avatar', 'a.png', 'x')]))).rejects.toBeInstanceOf(BadRequestError);
  });

  it('multipart 가 아니면 거절한다', async () => {
    await expect(readReportForm(request([], { multipart: false }))).rejects.toBeInstanceOf(BadRequestError);
  });

  it.each(['FST_FILES_LIMIT', 'FST_REQ_FILE_TOO_LARGE', 'FST_PARTS_LIMIT'])(
    '한도 초과(%s)는 400 이다',
    async (code) => {
      await expect(readReportForm(request([], { failWith: code }))).rejects.toBeInstanceOf(BadRequestError);
    },
  );

  it('한도와 상관없는 오류는 그대로 올린다', async () => {
    await expect(readReportForm(request([], { failWith: 'ECONNRESET' }))).rejects.toThrow('limit');
  });
});
