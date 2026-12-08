/// <reference path="../../.sst/platform/config.d.ts" />

// ALB 접근 로그. 요청마다 출발지 IP·경로·응답 코드가 남는 곳은 여기뿐이다 — 앱 로그는 서비스마다 남기는 것이
// 다르고(요청 로그가 없는 앱도 있다) 보존이 30일이다.
//
// live 에서만 켠다. 버킷은 스택마다 하나, 이름은 SST 가 짓는다. 로그에는 출발지 IP 와 쿼리스트링이 그대로
// 들어가므로 버킷은 비공개이고 `ALB_ACCESS_LOG_RETENTION_DAYS` 뒤에 지운다.
//
// 쓰는 법: `new sst.aws.Alb(name, { ..., transform: albAccessLogs(name) })`.

export const ALB_ACCESS_LOG_RETENTION_DAYS = 90;

const PREFIX = 'alb';

export function albAccessLogs(albName: string): { loadBalancer?: (args: aws.lb.LoadBalancerArgs, opts: $util.CustomResourceOptions) => void } {
  if ($app.stage !== 'live') return {};

  const bucket = new aws.s3.BucketV2(`${albName}AccessLogs`, { forceDestroy: false });

  new aws.s3.BucketPublicAccessBlock(`${albName}AccessLogsPublicAccess`, {
    bucket: bucket.id,
    blockPublicAcls: true,
    blockPublicPolicy: true,
    ignorePublicAcls: true,
    restrictPublicBuckets: true,
  });

  new aws.s3.BucketLifecycleConfigurationV2(`${albName}AccessLogsLifecycle`, {
    bucket: bucket.id,
    rules: [
      {
        id: 'expire',
        status: 'Enabled',
        filter: {},
        expiration: { days: ALB_ACCESS_LOG_RETENTION_DAYS },
        abortIncompleteMultipartUpload: { daysAfterInitiation: 7 },
      },
    ],
  });

  // ALB 는 리전의 ELB 계정으로 버킷에 쓴다. 정책이 먼저 있어야 접근 로그 설정이 받아들여진다.
  const accountId = aws.getCallerIdentityOutput({}).accountId;
  const policy = new aws.s3.BucketPolicy(`${albName}AccessLogsPolicy`, {
    bucket: bucket.id,
    policy: $jsonStringify({
      Version: '2012-10-17',
      Statement: [
        {
          Effect: 'Allow',
          Principal: { AWS: aws.elb.getServiceAccountOutput({}).arn },
          Action: 's3:PutObject',
          Resource: $interpolate`${bucket.arn}/${PREFIX}/AWSLogs/${accountId}/*`,
        },
      ],
    }),
  });

  return {
    loadBalancer: (args, opts) => {
      args.accessLogs = { bucket: bucket.id, prefix: PREFIX, enabled: true };
      opts.dependsOn = [policy];
    },
  };
}
