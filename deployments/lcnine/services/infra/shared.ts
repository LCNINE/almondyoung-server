/// <reference path="../../../../.sst/platform/config.d.ts" />

// lcnine-services: 커머스/물류/결제 도메인 서비스. VPC와 Kafka(Redpanda)는 lcnine-platform이
// 소유하고 여기서는 SSM으로 id/브로커 주소만 읽어 공유한다. DB/Redis/ALB는 services 전용으로
// 이 앱이 직접 소유한다.

import { albAccessLogs } from '../../alb-access-logs';

export function setup(opts?: { baseDomain?: string }) {
  // "live" 외의 모든 stage는 비운영으로 취급 (도메인 .dev. 접두사 등).
  const isDev = $app.stage !== 'live';

  // Dockerfile은 모노레포 루트 기준 경로로 작성되어 있으므로 context를 repo root로 올린다.
  const dockerContext = '../../../';

  // ─── Platform 공유 자원 (lcnine-platform이 publish) ───
  const platformVpcId = aws.ssm.getParameterOutput({
    name: `/lcnine-platform/${$app.stage}/vpc-id`,
  }).value;
  const kafkaBrokers = aws.ssm.getParameterOutput({
    name: `/lcnine-platform/${$app.stage}/kafka-brokers`,
  }).value;

  const vpc = sst.aws.Vpc.get('Vpc', platformVpcId);
  const cluster = new sst.aws.Cluster('Cluster', {
    vpc: {
      id: vpc.id,
      securityGroups: vpc.securityGroups,
      publicSubnets: vpc.publicSubnets,
      loadBalancerSubnets: vpc.publicSubnets,
      containerSubnets: vpc.privateSubnets,
      cloudmapNamespaceId: vpc.nodes.cloudmapNamespace.id,
      cloudmapNamespaceName: vpc.nodes.cloudmapNamespace.name,
    },
  });

  // ─── Domain helper ───
  const baseDomain = opts?.baseDomain ?? (isDev ? 'lcnine-dev.com' : 'almondyoung.com');
  const domain = (slug: string) => (isDev ? `${slug}.dev.${baseDomain}` : `${slug}.${baseDomain}`);
  const url = (slug: string) => `https://${domain(slug)}`;

  // ─── Shared ALB (wildcard) ───
  // auth 앱은 specific hostname(id./auth.)으로 같은 zone에 ALB를 잡는다. Route53에서
  // specific A record가 wildcard alias보다 우선되므로 충돌 없음.
  const wildcardDomain = isDev ? `*.dev.${baseDomain}` : `*.${baseDomain}`;

  const alb = new sst.aws.Alb('SharedAlb', {
    vpc,
    // `*.almondyoung.com` 인증서의 ACM 검증 CNAME(`_xxx.almondyoung.com`)은 apex `almondyoung.com`
    // 인증서(Storefront)와 **동일 레코드를 공유**한다 — ACM 은 도메인과 그 wildcard 에 같은 검증
    // 레코드를 발급하기 때문. Storefront 는 `override:true`(upsert)로 그 레코드를 쓰므로, 이쪽도
    // override 로 맞춰야 create 충돌(InvalidChangeBatch: "already exists")을 피한다.
    domain: { name: wildcardDomain, dns: sst.aws.dns({ override: true }) },
    listeners: [
      { port: 80, protocol: 'http' },
      { port: 443, protocol: 'https' },
    ],
    transform: albAccessLogs('SharedAlb'),
  });

  // ─── Database ───
  const db = new sst.aws.Postgres('Db', {
    vpc,
    // t4g.medium(4GB, max_connections ≤450): core 는 테넌트마다 풀 10 을 따로 연다(배포 중 태스크 2 벌).
    // small(≤225)로는 테넌트 둘에서 배포 중 연결이 상한에 닿는다. 클래스 변경은 in-place modify
    // (applyImmediately) 라 그 배포 중 수 분 끊긴다.
    instance: 't4g.medium',
  });

  const dbUrl = (dbName: string) =>
    $interpolate`postgresql://${db.username}:${db.password}@${db.host}:${db.port}/${dbName}?sslmode=require`;

  // ─── Redis (ElastiCache Valkey, 노드형) ───
  // ADR-0037 (#855): Medusa 를 store/admin 두 서비스로 나누면서 사이드카 valkey 를 버리고
  // 공유 Redis 를 복원한다 (2026-07 의 「ElastiCache 제거」 결정을 번복). 클러스터 모드는 끈다 —
  // Medusa 의 Redis 모듈 다섯이 전부 단일 노드 ioredis 클라이언트이고 BullMQ 키에 해시태그가 없어
  // 클러스터 프로토콜(Serverless 포함)에서는 CROSSSLOT 위험 (ADR-0037 추기). sst.aws.Redis 는
  // 기본이 클러스터 모드 «켬»(nodes: 1)이라 cluster: false 를 명시해야 한다.
  // 영속 정책은 노드형 기본값(스냅샷 없음). 인스턴스는 SST 기본 t4g.micro.
  const redis = new sst.aws.Redis('Redis', { vpc, engine: 'valkey', cluster: false });
  const encodedRedisPassword = redis.password?.apply((p) => encodeURIComponent(p));
  const redisUrl = (dbIndex: number) =>
    $interpolate`rediss://${redis.username}:${encodedRedisPassword}@${redis.host}:${redis.port}/${dbIndex}`;

  // ─── OpenSearch (VPC, single-AZ) ───
  // 2026-05 에 연결 트러블슈팅으로 외부 인스턴스로 폴백했다가 07-05 에 고아 자원이라 삭제했던
  // 도메인을 되살린다. 그 외부 인스턴스는 백업도 인증도 없었고 검색 이력(search_query_events)의
  // 유일본을 들고 있었다 — 저장소가 하나뿐인 구조라 사실상 단일 장애점이었다.
  //
  // 부하 검증용 기준 사양은 m7g.medium × 1 / 10 GB. 노드가 하나라 코드가 요구하는
  // number_of_replicas: 1 은 배정되지 않고 클러스터는 yellow 로 남는다 (정상 동작).
  // 이중화가 필요해지면 instanceCount 2 + zoneAwarenessEnabled 로 올린다.
  //
  // sst.aws.OpenSearch 는 vpc 옵션을 직접 받지 않아 transform.domain 으로 vpcOptions 를 주입한다.
  // 한국어 형태소 분석은 AWS-managed `analysis-nori` 패키지를 도메인에 associate 해서 활성화 (built-in 아님).
  // 패키지 ID 는 region + EngineVersion 별로 다름 — 아래 값은 ap-northeast-2 / OpenSearch_2.17
  // (2026-09-16 `aws opensearch describe-packages` 로 여전히 AVAILABLE 확인).
  // 엔진 버전을 올리면 같은 명령으로 새 ID 를 조회해 함께 바꿀 것.
  const vpcInfo = aws.ec2.getVpcOutput({ id: vpc.id });
  const opensearchSg = new aws.ec2.SecurityGroup('OpensearchSg', {
    vpcId: vpc.id,
    description: 'Allow HTTPS to OpenSearch domain from within VPC',
    ingress: [
      {
        protocol: 'tcp',
        fromPort: 443,
        toPort: 443,
        cidrBlocks: [vpcInfo.cidrBlock],
      },
    ],
    egress: [{ protocol: '-1', fromPort: 0, toPort: 0, cidrBlocks: ['0.0.0.0/0'] }],
  });
  const opensearch = new sst.aws.OpenSearch('Opensearch', {
    instance: 'm7g.medium',
    storage: '10 GB',
    transform: {
      domain: (args) => {
        args.vpcOptions = {
          subnetIds: vpc.privateSubnets.apply((ids) => [ids[0]]),
          securityGroupIds: [opensearchSg.id],
        };
      },
    },
  });
  // Pulumi-aws 의 PackageAssociation 기본 wait 가 10분이라 t3.small 도메인 plugin install +
  // rolling restart 에 부족할 때가 많다 — 60분으로 늘려둔다.
  new aws.opensearch.PackageAssociation(
    'OpensearchNoriAssociation',
    {
      packageId: 'G267799487',
      domainName: opensearch.nodes.domain!.domainName,
    },
    {
      customTimeouts: { create: '60m', update: '60m', delete: '60m' },
    },
  );

  // ─── Common env builders ───
  let otelExporterOtlpEndpoint: $util.Output<string> | string | undefined;

  const setOtelExporterOtlpEndpoint = (endpoint: $util.Output<string> | string) => {
    otelExporterOtlpEndpoint = endpoint;
  };

  const baseEnv = (serviceName: string) => ({
    NODE_ENV: 'production',
    OTEL_SERVICE_NAME: serviceName,
    ...(otelExporterOtlpEndpoint ? { OTEL_EXPORTER_OTLP_ENDPOINT: otelExporterOtlpEndpoint } : {}),
  });

  const serviceDiscoveryName = (serviceName: string) =>
    $interpolate`${serviceName}.${$app.stage}.${$app.name}.${vpc.nodes.cloudmapNamespace.name}`;

  // platform Redpanda는 VPC 내부 PLAINTEXT. kafka-config.util은 API key/SASL 미지정 시
  // plaintext로 자동 fallback하므로 브로커 주소와 prefix/group만 주입하면 된다.
  const kafkaEnv = (prefix: string, groupId: string) => ({
    KAFKA_BROKERS: kafkaBrokers,
    KAFKA_CLIENT_ID_PREFIX: prefix,
    KAFKA_GROUP_ID: groupId,
  });

  // ─── Service helper ───
  // cpu/memory/scaling 은 sst.aws.Service 가 그대로 받아 Fargate 에 적용한다.
  // 백필 등 일시적 부하 대응 시 services.ts 에서 옵션으로 지정 → 끝나면 원복.
  const createService = (
    name: string,
    opts: {
      dockerfile: string;
      domainSlug: string;
      port: number;
      priority: number;
      environment: Record<string, $util.Output<string> | string>;
      buildArgs?: Record<string, $util.Output<string> | string>;
      link?: sst.Linkable<any>[];
      loadBalancerHealth?: Record<string, any>;
      transform?: any;
      cpu?: string; // e.g. "0.25 vCPU", "1 vCPU", "2 vCPU"
      memory?: string; // e.g. "0.5 GB", "2 GB", "4 GB"
      scaling?: { min: number; max: number };
      architecture?: 'x86_64' | 'arm64'; // 기본 x86_64. arm64(Graviton) = 동일 성능 ~20% 저렴.
      // 메인 앱 옆에 붙는 보조 컨테이너 (예: Medusa 의 valkey). 지정 시 image/environment 는
      // 'main' 컨테이너로 내려가고 ALB 룰도 'main' 으로 향한다. 같은 태스크라 localhost 로 통신.
      sidecars?: { name: string; image: string; command?: string[] }[];
      // 같은 호스트 안에서 경로로 갈라 붙는 서비스 (예: Medusa admin 의 `/admin/*`).
      // hostHeader 조건에 pathPattern 조건을 AND 로 더한다. priority 를 기본 서비스보다 작게 줘야 먼저 매칭된다.
      pathPattern?: string;
      // 다른 서비스가 이미 빌드한 이미지 URI (imageOf 로 얻는다). 주면 dockerfile·buildArgs 로 다시 빌드하지 않는다.
      image?: $util.Input<string>;
      // 'spot' 이면 Fargate Spot 으로만 띄운다 (services.ts 의 Spot 절 참고). 바꾸면 ECS 서비스가 재생성된다.
      capacity?: 'spot';
    },
  ) => {
    const image = opts.image ?? {
      context: dockerContext,
      dockerfile: opts.dockerfile,
      args: opts.buildArgs,
    };
    return new sst.aws.Service(name, {
      cluster,
      link: opts.link,
      ...(opts.cpu ? { cpu: opts.cpu as any } : {}),
      ...(opts.memory ? { memory: opts.memory as any } : {}),
      ...(opts.scaling ? { scaling: opts.scaling } : {}),
      ...(opts.architecture ? { architecture: opts.architecture } : {}),
      ...(opts.capacity ? { capacity: opts.capacity } : {}),
      loadBalancer: {
        instance: alb,
        rules: [
          {
            listen: '443/https',
            forward: `${opts.port}/http` as const,
            // 다중 컨테이너일 때만 SST 가 container 지정을 요구한다.
            ...(opts.sidecars?.length ? { container: 'main' } : {}),
            conditions: { path: '/*' },
            priority: opts.priority,
          },
        ],
        health: opts.loadBalancerHealth,
      },
      ...(opts.sidecars?.length
        ? {
            containers: [
              {
                name: 'main',
                image,
                environment: {
                  ...baseEnv(opts.domainSlug),
                  PORT: String(opts.port),
                  ...opts.environment,
                },
              },
              ...opts.sidecars,
            ],
          }
        : {
            image,
            environment: {
              ...baseEnv(opts.domainSlug),
              PORT: String(opts.port),
              ...opts.environment,
            },
          }),
      transform: {
        ...opts.transform,
        service: (args: Record<string, any>) => {
          // Route outbound traffic through NAT EC2 (fixed EIP) instead of per-task public IP.
          // SST defaults to public subnets + assignPublicIp=true for its own Vpc; override here.
          args.networkConfiguration = vpc.privateSubnets.apply((subnets) =>
            vpc.securityGroups.apply((sgs) => ({
              assignPublicIp: false,
              subnets,
              securityGroups: sgs,
            })),
          );
          // Forward any caller-provided transform.service (function or partial object)
          const orig = opts.transform?.service;
          if (typeof orig === 'function') orig(args);
          else if (orig != null) Object.assign(args, orig);
        },
        listenerRule: (args: Record<string, any>) => {
          args.conditions = [
            { hostHeader: { values: [domain(opts.domainSlug)] } },
            ...(opts.pathPattern ? [{ pathPattern: { values: [opts.pathPattern] } }] : []),
          ];
        },
      },
    });
  };

  // 같은 Dockerfile·buildArgs 로 두 서비스를 띄울 때 두 번째 서비스가 첫 서비스의 이미지를 그대로 쓰게 한다.
  // SST 는 서비스마다 이미지를 따로 빌드하고 캐시 ref 도 서비스 이름별이라, 그냥 두면 같은 이미지를
  // 처음부터 두 번 빌드한다 (Medusa/MedusaAdmin 각 ~20분). 사이드카 없는 단일 컨테이너 서비스만 넘길 것.
  const imageOf = (service: sst.aws.Service) =>
    service.nodes.taskDefinition.containerDefinitions.apply((defs) => JSON.parse(defs)[0].image as string);

  // ─── Bundle service helper (다중 호스트 → 다중 룰) ───
  // 경량 서비스 여러 개를 한 태스크에 묶는 전용 헬퍼. createService(단일 룰)와 별개로 둬서
  // 기존 단일 서비스(Core/Wallet 등)에 영향 없음. SharedAlb 에 앱별 hostHeader 룰을 priority
  // 로 구분해 얹는다. host-header 는 SST conditions 가 직접 표현 못 하므로 (기존 단일 룰과 동일하게)
  // transform.listenerRule 로 주입하되, 룰이 여러 개라 args.priority → hostname 매핑으로 룰별 지정.
  const createBundleService = (
    name: string,
    opts: {
      dockerfile: string;
      apps: { slug: string; port: number; priority: number; healthPath?: string }[];
      environment: Record<string, $util.Output<string> | string>;
      link?: sst.Linkable<any>[];
      cpu?: string;
      memory?: string;
      scaling?: { min: number; max: number };
      architecture?: 'x86_64' | 'arm64';
      // createService 의 image 와 같다 — 주면 dockerfile 로 다시 빌드하지 않는다.
      image?: $util.Input<string>;
    },
  ) => {
    const hostByPriority: Record<number, string> = {};
    for (const a of opts.apps) hostByPriority[a.priority] = domain(a.slug);

    return new sst.aws.Service(name, {
      cluster,
      link: opts.link,
      ...(opts.cpu ? { cpu: opts.cpu as any } : {}),
      ...(opts.memory ? { memory: opts.memory as any } : {}),
      ...(opts.scaling ? { scaling: opts.scaling } : {}),
      ...(opts.architecture ? { architecture: opts.architecture } : {}),
      loadBalancer: {
        instance: alb,
        rules: opts.apps.map((a) => ({
          listen: '443/https' as const,
          forward: `${a.port}/http` as const,
          conditions: { path: '/*' }, // 검증 통과용 placeholder — transform 이 hostHeader 로 덮어씀
          priority: a.priority,
        })),
        health: Object.fromEntries(
          opts.apps.map((a) => [
            `${a.port}/http`,
            {
              path: a.healthPath ?? '/health',
              interval: '30 seconds',
              timeout: '5 seconds',
              healthyThreshold: 2,
              unhealthyThreshold: 5,
            },
          ]),
        ) as Record<string, any>,
      },
      image: opts.image ?? {
        context: dockerContext,
        dockerfile: opts.dockerfile,
      },
      environment: {
        // 공유 env (프리픽스 없음) — supervisor 가 모든 자식에 상속시킨다.
        NODE_ENV: 'production',
        ...(otelExporterOtlpEndpoint ? { OTEL_EXPORTER_OTLP_ENDPOINT: otelExporterOtlpEndpoint } : {}),
        // 앱별 env 는 호출부에서 `<PREFIX>__KEY` 로 병합해 넘긴다.
        ...opts.environment,
      },
      transform: {
        service: (args: Record<string, any>) => {
          args.networkConfiguration = vpc.privateSubnets.apply((subnets) =>
            vpc.securityGroups.apply((sgs) => ({
              assignPublicIp: false,
              subnets,
              securityGroups: sgs,
            })),
          );
        },
        listenerRule: (args: Record<string, any>) => {
          // args.priority 는 위 rules 에서 넘긴 리터럴 숫자. 매핑이 없으면 hostHeader 없이 '/*'
          // 로 남아 해당 포트가 모든 host 를 받아 라우팅이 오염되므로 조용히 넘기지 말고 크게 실패.
          const host = hostByPriority[args.priority];
          if (!host) throw new Error(`ServicesBundle: priority ${args.priority} 에 매핑된 hostname 이 없음`);
          args.conditions = [{ hostHeader: { values: [host] } }];
        },
      },
    });
  };

  return {
    isDev,
    vpc,
    cluster,
    db,
    dbUrl,
    redis,
    redisUrl,
    opensearch,
    baseDomain,
    domain,
    url,
    baseEnv,
    setOtelExporterOtlpEndpoint,
    serviceDiscoveryName,
    kafkaEnv,
    createService,
    createBundleService,
    imageOf,
  };
}

export type SharedInfra = ReturnType<typeof setup>;
