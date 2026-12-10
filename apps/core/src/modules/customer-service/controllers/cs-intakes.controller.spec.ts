import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { CsIntakesController } from './cs-intakes.controller';

describe('CS 접수 경로', () => {
  it('키 분실 복구와 결과 조회의 식별자를 URL에 넣지 않는다', () => {
    const proto = CsIntakesController.prototype as unknown as Record<string, unknown>;
    const routes = new Set<string>();

    for (const name of Object.getOwnPropertyNames(proto)) {
      const handler = proto[name];
      if (typeof handler !== 'function') continue;

      const path = Reflect.getMetadata(PATH_METADATA, handler);
      const method = Reflect.getMetadata(METHOD_METADATA, handler);
      if (path === undefined || method === undefined) continue;

      routes.add(`${RequestMethod[method]} ${path}`);
    }

    expect(routes).toEqual(new Set(['POST /', 'POST resume', 'POST recent', 'POST outcome']));
  });
});
