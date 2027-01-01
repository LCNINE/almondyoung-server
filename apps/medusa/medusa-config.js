const { loadEnv, defineConfig, Modules, ContainerRegistrationKeys } = require('@medusajs/framework/utils');
const { logger } = require('./src/utils/otel-logger');
const path = require('path');

// apps/medusa/ 폴더
const medusaDir = __dirname;
loadEnv(process.env.NODE_ENV || 'development', medusaDir);

module.exports = defineConfig({
  logger,
  projectConfig: {
    databaseUrl: process.env.DATABASE_URL,
    // Neon serverless DB용 connection pool 최적화
    databaseDriverOptions: {
      connection: {
        // 로컬 docker postgres 는 SSL 미지원 (docs/local-dev.md)
        ssl: /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL || '')
          ? false
          : { rejectUnauthorized: false },
      },
      pool: {
        min: 2,
        max: 20,
        idleTimeoutMillis: 30000,
        acquireTimeoutMillis: 10000, // 연결 획득 타임아웃
      },
    },
    redisUrl: process.env.REDIS_URL,
    // ADR-0037 (#855): store 인스턴스는 `server`(API 만, subscriber·job·BullMQ 워커 없음),
    // admin 인스턴스는 `shared`. 미지정(로컬·테스트) 은 shared.
    workerMode: process.env.MEDUSA_WORKER_MODE || 'shared',
    http: {
      storeCors: process.env.STORE_CORS || '',
      adminCors: process.env.ADMIN_CORS || '',
      authCors: process.env.AUTH_CORS || '',
      jwtSecret: process.env.JWT_SECRET || 'supersecret',
      cookieSecret: process.env.COOKIE_SECRET || 'supersecret',
      jwtExpiresIn: process.env.JWT_EXPIRES_IN || '30d',
      // AUTH_WEB_URL이 설정된 환경(df 등)에서만 user-service-sso 활성화.
      // customer는 OIDC(user-service-sso)만 사용. emailpass는 admin 전용으로 좁힘.
      ...(process.env.AUTH_WEB_URL
        ? {
            authMethodsPerActor: {
              user: ['emailpass', 'my-auth'],
              customer: ['user-service-sso'],
            },
          }
        : {}),
    },
  },
  presets: [require('@medusajs/ui-preset')],

  modules: [
    // Modules.CACHE ("cache") — 옛 캐시 모듈. Medusa 2.24 부터 auth 의 OIDC state 는 아래 caching 모듈에 저장된다.
    // 기본값(cache-inmemory)으로 떨어지지 않게 Redis 로 둔다. 쓰는 곳이 없다고 확인되면 걷어 낸다.
    {
      resolve: '@medusajs/medusa/cache-redis',
      options: {
        redisUrl: process.env.REDIS_URL,
        ttl: 1800,
      },
    },
    // Modules.CACHING ("caching") — 상품/카탈로그 등 일반 캐시용 (Redis, 새로운 provider API)
    {
      resolve: '@medusajs/medusa/caching',
      options: {
        providers: [
          {
            resolve: '@medusajs/caching-redis',
            id: 'caching-redis',
            is_default: true,
            options: {
              redisUrl: process.env.REDIS_URL,
              namespace: '{medusa-cache}',
            },
          },
        ],
      },
    },
    {
      resolve: '@medusajs/medusa/product',
      options: {},
    },
    {
      resolve: '@medusajs/medusa/auth',
      // OIDC state·로그인 실패 횟수가 caching 에 저장된다. 인메모리면 재시작·다중 인스턴스에서 "No state found" 가 난다.
      dependencies: [Modules.CACHING, Modules.LOCKING, ContainerRegistrationKeys.LOGGER],
      options: {
        providers: [
          // default provider
          {
            resolve: '@medusajs/medusa/auth-emailpass',
            dependencies: [Modules.CACHING, ContainerRegistrationKeys.LOGGER],
            id: 'emailpass',
            options: {
              hashConfig: {
                logN: 15,
                r: 8,
                p: 1,
              },
            },
          },
          {
            resolve: './src/modules/auth',
            id: 'my-auth',
            options: {
              jwtSecret: process.env.JWT_SECRET,
            },
          },
          // AUTH_WEB_URL이 설정된 환경(df 등)에서만 user-service-sso 활성화
          ...(process.env.AUTH_WEB_URL
            ? [
                {
                  resolve: './src/modules/user-service-sso',
                  id: 'user-service-sso',
                  options: {
                    issuerUrl: process.env.OIDC_ISSUER_URL || process.env.USER_SERVICE_URL,
                    clientId: process.env.OIDC_CLIENT_ID,
                    clientSecret: process.env.OIDC_CLIENT_SECRET,
                    scopes: process.env.OIDC_SCOPES || 'openid email profile',
                    authWebUrl: process.env.AUTH_WEB_URL,
                    userServiceUrl: process.env.USER_SERVICE_URL,
                    defaultCallbackUrl: process.env.SSO_DEFAULT_CALLBACK_URL,
                  },
                },
              ]
            : []),
        ],
      },
    },

    {
      resolve: '@medusajs/medusa/payment',
      options: {
        providers: [
          {
            resolve: './src/modules/almond-payment',
            id: 'almond-payment',
            options: {
              walletBaseUrl: process.env.WALLET_BASE_URL || 'http://localhost:3100',
              walletApiKey: process.env.WALLET_API_KEY || 'dev-secret',
            },
          },
        ],
      },
    },

    {
      resolve: '@medusajs/medusa/file',
      options: {
        providers: [
          {
            resolve: '@medusajs/medusa/file-s3',
            id: 's3',
            options: {
              file_url: process.env.S3_FILE_URL,
              region: process.env.S3_REGION,
              bucket: process.env.S3_BUCKET,
              // 명시적 키가 있으면 access-key 인증, 없으면 iam 인증(SDK 기본 provider chain → ECS task role).
              ...(process.env.S3_ACCESS_KEY_ID && process.env.S3_SECRET_ACCESS_KEY
                ? {
                    authentication_method: 'access-key',
                    access_key_id: process.env.S3_ACCESS_KEY_ID,
                    secret_access_key: process.env.S3_SECRET_ACCESS_KEY,
                  }
                : { authentication_method: 'iam' }),
              ...(process.env.S3_ENDPOINT && {
                endpoint: process.env.S3_ENDPOINT,
              }),
            },
          },
        ],
      },
    },
    // fulfillment 는 지금까지 기본값(manual provider 만)으로 돌았다. 배송비 그룹 계산을 위해
    // 명시 등록으로 바꾸고 almond provider 를 추가한다. manual 은 기존 배송옵션이 참조하므로 유지.
    {
      resolve: '@medusajs/medusa/fulfillment',
      // almond provider 가 배송비 그룹을 판정하려면 상품→shipping profile 을 조회해야 한다.
      // dependencies 는 모듈 레벨에서만 모듈 컨테이너에 등록된다 (provider 항목에 적으면 무시됨).
      dependencies: [ContainerRegistrationKeys.QUERY],
      options: {
        providers: [
          {
            resolve: '@medusajs/medusa/fulfillment-manual',
            id: 'manual',
          },
          {
            resolve: './src/modules/almond-fulfillment',
            id: 'almond',
          },
        ],
      },
    },
    {
      resolve: '@medusajs/api-key',
      options: {},
    },
    {
      resolve: './src/modules/product-sorting',
    },
    {
      resolve: './src/modules/promotion-meta',
    },
    {
      resolve: './src/modules/purchase-limit',
    },
    {
      resolve: './src/modules/time-sale',
    },
    {
      resolve: './src/modules/quantity-discount',
    },
    {
      resolve: '@medusajs/medusa/promotion',
    },
    // 통합테스트(TEST_TYPE)에서는 redis/BullMQ 대신 in-memory 로컬 이벤트 버스 사용
    // (redis 커넥션 라이프사이클 레이스 회피). 운영/개발은 항상 redis.
    process.env.TEST_TYPE
      ? { key: 'event_bus', resolve: '@medusajs/event-bus-local' }
      : {
          resolve: '@medusajs/medusa/event-bus-redis',
          options: {
            redisUrl: process.env.REDIS_URL,
            queueOptions: {
              prefix: '{medusa-events}',
            },
            workerOptions: {
              prefix: '{medusa-events}',
            },
          },
        },
    {
      resolve: '@medusajs/medusa/workflow-engine-redis',
      options: {
        redis: {
          redisUrl: process.env.REDIS_URL,
        },
        queueOptions: {
          prefix: '{medusa-wf}',
        },
        workerOptions: {
          prefix: '{medusa-wf}',
        },
      },
    },
    {
      resolve: '@medusajs/medusa/locking',
      options: {
        providers: [
          {
            resolve: '@medusajs/medusa/locking-redis',
            id: 'locking-redis',
            is_default: true,
            options: {
              redisUrl: process.env.REDIS_URL,
            },
          },
        ],
      },
    },
  ],
  admin: {
    // Admin UI fetch base — Vite inlines this at build time.
    // Without it the bundle ships with the default `http://localhost:9000`,
    // which mixed-content-blocks once the page is served over HTTPS.
    backendUrl: process.env.MEDUSA_BACKEND_URL,
    // Custom Vite config is needed because the admin bundler sometimes
    // fails to resolve `@medusajs/admin-sdk` during Docker builds.
    // Point directly to the installed package to avoid rollup resolution errors.
    vite: () => {
      const adminSdkPath = path.resolve(__dirname, 'node_modules/@medusajs/admin-sdk');

      return {
        resolve: {
          alias: {
            '@medusajs/admin-sdk': adminSdkPath,
          },
        },
        optimizeDeps: {
          include: ['@medusajs/admin-sdk'],
        },
        server: {
          allowedHosts: ['localhost', '127.0.0.1', 'medusa-dev.up.railway.app'],
        },
      };
    },
  },

  plugins: [
    {
      resolve: '@medusajs/draft-order',
      options: {},
    },
  ],
});
