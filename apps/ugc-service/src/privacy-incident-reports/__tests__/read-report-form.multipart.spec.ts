import fastifyMultipart from '@fastify/multipart';
import { ApplicationException } from '@app/shared';
import Fastify, { type FastifyInstance } from 'fastify';
import { readReportForm, REPORT_MULTIPART_LIMITS } from '../read-report-form';

/**
 * 가짜 request 가 아니라 실제 `@fastify/multipart` 로 읽는다 — main.ts 와 같은 한도로 등록한 Fastify 에 진짜 multipart 본문을 넣는다.
 * 플러그인의 파트 모양·한도 오류 코드가 바뀌면 여기서 빨개진다.
 */
describe('readReportForm (실제 multipart)', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = Fastify();
    await app.register(fastifyMultipart, { limits: REPORT_MULTIPART_LIMITS });
    app.post('/', async (request, reply) => {
      try {
        const form = await readReportForm(request);
        return {
          name: form.name,
          phoneNumber: form.phoneNumber,
          damageDescription: form.damageDescription ?? null,
          consent: form.consent,
          images: form.images.map((image) => ({ name: image.originalName, size: image.buffer.length })),
        };
      } catch (error) {
        if (error instanceof ApplicationException)
          return reply.status(error.getHttpStatus()).send({ status: 'rejected' });
        throw error;
      }
    });
    await app.ready();
  });

  afterAll(() => app.close());

  const post = (form: FormData) => {
    const request = new Request('http://localhost/', { method: 'POST', body: form });
    return request.arrayBuffer().then((body) =>
      app.inject({
        method: 'POST',
        url: '/',
        headers: { 'content-type': request.headers.get('content-type') ?? '' },
        payload: Buffer.from(body),
      }),
    );
  };

  const image = (bytes: number) => new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' });
  const MB = 1024 * 1024;

  it('글자 칸과 캡처를 읽는다', async () => {
    const form = new FormData();
    form.append('name', '김원장');
    form.append('phoneNumber', '010-1234-5678');
    form.append('damageDescription', '스팸 전화가 늘었습니다');
    form.append('consent', 'true');
    form.append('images', image(1024), 'capture-1.jpg');
    form.append('images', image(2048), 'capture-2.jpg');

    const response = await post(form);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      name: '김원장',
      phoneNumber: '010-1234-5678',
      damageDescription: '스팸 전화가 늘었습니다',
      consent: true,
      images: [
        { name: 'capture-1.jpg', size: 1024 },
        { name: 'capture-2.jpg', size: 2048 },
      ],
    });
  });

  it('한 장이 4MB 를 넘으면 400', async () => {
    const form = new FormData();
    form.append('images', image(4 * MB + 1), 'big.jpg');

    expect((await post(form)).statusCode).toBe(400);
  });

  it('네 장을 보내면 400', async () => {
    const form = new FormData();
    for (let n = 1; n <= 4; n += 1) form.append('images', image(16), `${n}.jpg`);

    expect((await post(form)).statusCode).toBe(400);
  });

  it('합계가 4MB 를 넘으면 나머지를 받지 않고 400', async () => {
    const form = new FormData();
    form.append('images', image(3 * MB), 'a.jpg');
    form.append('images', image(3 * MB), 'b.jpg');
    form.append('images', image(3 * MB), 'c.jpg');

    expect((await post(form)).statusCode).toBe(400);
  });

  it('피해 내용이 칸 한도를 넘으면 잘라 받지 않고 400', async () => {
    const form = new FormData();
    form.append('damageDescription', '가'.repeat(10_000));

    expect((await post(form)).statusCode).toBe(400);
  });
});
