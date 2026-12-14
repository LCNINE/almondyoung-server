import './tracing';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { UgcServiceModule } from './ugc-service.module';
import { ValidationPipe } from '@nestjs/common';
import { GlobalExceptionFilter } from '@app/shared';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import fastifyCookie from '@fastify/cookie';
import fastifyMultipart from '@fastify/multipart';
import { EventsModule, mountEventChainContext } from '@app/events';
import type { FastifyInstance } from 'fastify';
import { raiseAlmondRouteBodyLimits } from './almond-template/config/almond-template.body-limit';
import { REPORT_MULTIPART_LIMITS } from './privacy-incident-reports/read-report-form';

async function bootstrap() {
  const app = await NestFactory.create<NestFastifyApplication>(UgcServiceModule, new FastifyAdapter(), {
    bufferLogs: true,
  });
  // SIGTERM 때 Nest close() 가 컨슈머를 멈추고(마지막 오프셋 커밋) 그룹에서 빼낸다 (#1073)
  app.enableShutdownHooks();

  const fastify: FastifyInstance = app.getHttpAdapter().getInstance();
  raiseAlmondRouteBodyLimits(fastify);

  // HTTP 요청 하나 = 사슬 하나 (#612). CLS 컨텍스트가 없으면 한 요청 안의 두 발행이 서로
  // 다른 chainId 를 받는다. 다른 미들웨어·전역 파이프보다 앞이어야 한다.
  mountEventChainContext(app);
  app.useLogger(app.get(Logger));

  await app.register(fastifyCookie);
  // multipart 를 받는 경로는 유출 피해제보 접수 하나다 — 한도도 그 경로의 것을 쓴다.
  await app.register(fastifyMultipart, { limits: REPORT_MULTIPART_LIMITS });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: false,
      disableErrorMessages: false,
      validationError: { target: false, value: false },
    }),
  );

  app.useGlobalFilters(new GlobalExceptionFilter());

  app.enableCors({
    origin: true,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  });

  const config = new DocumentBuilder()
    .setTitle('UGC Service API')
    .setDescription(
      'UGC Service API\n\n' +
        'UGC Service는 리뷰, 게시판 등 사용자 생성 콘텐츠 (User Generated Content) 기능을 제공하는 서비스입니다.',
    )
    .setVersion('1.0.0')
    .build();

  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('docs', app, document, {
    yamlDocumentUrl: '/docs.yaml',
  });

  // YAML 문서 charset 헤더 설정
  app
    .getHttpAdapter()
    .getInstance()
    .addHook('onSend', (request, reply, payload, done) => {
      if (request.url === '/docs.yaml') {
        reply.header('Content-Type', 'application/x-yaml; charset=utf-8');
      }
      done();
    });

  // 주문 취소·탈퇴를 듣는다. 구독 집합은 `@On` 에서 도출된다 (ADR-0029 §3).
  // Kafka 는 필수다 — 적립 명령 아웃박스(`UgcEventsModule` 의 `forApp`)가 모듈 import 시점에
  // 설정을 요구하므로, KAFKA_BROKERS 가 없으면 여기 오기 전에 원인을 말하며 죽는다.
  await EventsModule.startConsumer(app, {
    groupId: process.env.KAFKA_GROUP_ID || 'ugc-service-consumer',
    tenancy: 'served-tenant',
  });

  // 3030 이 정본이다 — Dockerfile·Caddyfile·e2e-env-map·storefront `backend.ts` 가 모두 3030 을 본다.
  const port = process.env.PORT ?? 3030;

  await app.listen(port, '0.0.0.0');

  console.log(`🚀 UGC Service가 0.0.0.0:${port}에서 실행 중입니다.`);
}
bootstrap();
