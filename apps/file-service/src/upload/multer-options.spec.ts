import { Controller, INestApplication, Post, UploadedFile, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import {
  BATCH_UPLOAD_MAX_FILE_BYTES,
  BATCH_UPLOAD_MAX_FILES,
  BATCH_UPLOAD_MULTER_OPTIONS,
  PROXY_UPLOAD_MAX_FILE_BYTES,
  UPLOAD_MULTER_OPTIONS,
} from './multer-options';

const KOREAN_FILENAME = '상품일괄양식_2026-08-04.xlsx';

/**
 * 업로드 경계에서 한글 파일명이 살아남는지만 본다. UploadController 를 그대로 띄우면
 * UploadService → DB/S3 의존까지 끌고 와야 하는데, 검증 대상은 그 앞단(multipart 파라미터
 * 디코딩)이라 인터셉터만 태우는 최소 컨트롤러로 충분하다.
 */
@Controller('probe')
class ProbeController {
  @Post()
  @UseInterceptors(FileInterceptor('file', UPLOAD_MULTER_OPTIONS))
  echo(@UploadedFile() file: Express.Multer.File): { originalname: string } {
    return { originalname: file.originalname };
  }

  @Post('batch')
  @UseInterceptors(FilesInterceptor('files', BATCH_UPLOAD_MAX_FILES, BATCH_UPLOAD_MULTER_OPTIONS))
  count(@UploadedFiles() files: Express.Multer.File[]): { count: number } {
    return { count: files.length };
  }
}

/**
 * supertest 의 `res.body` 는 `any` 다 — 캐스팅 대신 `in` 내로잉으로 실제 검증한다
 * (form-export-file.client.ts 의 추출기들과 같은 관례).
 */
function readOriginalName(body: unknown): string {
  if (typeof body === 'object' && body !== null && 'originalname' in body && typeof body.originalname === 'string') {
    return body.originalname;
  }
  throw new Error('응답 본문에 originalname 이 없습니다');
}

describe('업로드 multer 옵션', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ controllers: [ProbeController] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  /**
   * busboy 는 defParamCharset 이 없으면 multipart 파라미터를 latin-1 로 읽는다
   * (busboy/lib/types/multipart.js 의 nullDecoder). 그러면 `상품…` 의 UTF-8 바이트가
   * `ì\x83\x81…` 로 들어와 그대로 uploads.original_name 에 저장되고, 다운로드가
   * RFC 5987 로 정확히 실어 보내도 사용자에게는 깨진 이름이 떨어진다.
   */
  it('한글 파일명을 UTF-8 로 디코딩한다', async () => {
    const res = await request(app.getHttpServer())
      .post('/probe')
      .attach('file', Buffer.from('xlsx-bytes'), { filename: KOREAN_FILENAME });

    expect(res.status).toBe(201);
    expect(readOriginalName(res.body)).toBe(KOREAN_FILENAME);
  });

  it('ASCII 파일명을 그대로 둔다', async () => {
    const res = await request(app.getHttpServer())
      .post('/probe')
      .attach('file', Buffer.from('xlsx-bytes'), { filename: 'plain-form.xlsx' });

    expect(res.status).toBe(201);
    expect(readOriginalName(res.body)).toBe('plain-form.xlsx');
  });

  /**
   * 본문을 메모리에 받는 경로라, 받는 동안의 상한이 없으면 요청 하나가 프로세스를 죽인다.
   * 컨텍스트별 크기 검사는 다 받은 뒤에 돈다 — 여기서 보는 것은 그 앞의 천장이다.
   */
  describe('받는 동안의 상한', () => {
    it('단건: 천장까지는 받고, 넘으면 413', async () => {
      const atLimit = await request(app.getHttpServer())
        .post('/probe')
        .attach('file', Buffer.alloc(PROXY_UPLOAD_MAX_FILE_BYTES), { filename: 'at-limit.bin' });
      expect(atLimit.status).toBe(201);

      const over = await request(app.getHttpServer())
        .post('/probe')
        .attach('file', Buffer.alloc(PROXY_UPLOAD_MAX_FILE_BYTES + 1), { filename: 'over.bin' });
      expect(over.status).toBe(413);
    });

    it('단건 경로에 파일을 둘 실으면 거절한다', async () => {
      const res = await request(app.getHttpServer())
        .post('/probe')
        .attach('file', Buffer.from('a'), { filename: 'a.bin' })
        .attach('file', Buffer.from('b'), { filename: 'b.bin' });
      expect(res.status).toBe(400);
    });

    it('여러 장: 한 장이 상한을 넘으면 413', async () => {
      const res = await request(app.getHttpServer())
        .post('/probe/batch')
        .attach('files', Buffer.alloc(BATCH_UPLOAD_MAX_FILE_BYTES + 1), { filename: 'over.bin' });
      expect(res.status).toBe(413);
    });

    it('여러 장: 장수 상한까지는 받고, 넘으면 거절한다', async () => {
      const send = (n: number) => {
        let req = request(app.getHttpServer()).post('/probe/batch');
        for (let i = 0; i < n; i += 1) req = req.attach('files', Buffer.from('x'), { filename: `${i}.bin` });
        return req;
      };

      const atLimit = await send(BATCH_UPLOAD_MAX_FILES);
      expect(atLimit.status).toBe(201);
      expect(atLimit.body).toEqual({ count: BATCH_UPLOAD_MAX_FILES });

      expect((await send(BATCH_UPLOAD_MAX_FILES + 1)).status).toBe(400);
    });
  });
});
