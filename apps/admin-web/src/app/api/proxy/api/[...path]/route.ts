import { NextRequest } from 'next/server';
import { forwardRequest } from '../../_lib/forward';

const ALMONDYOUNG_API_URL =
  process.env.ALMONDYOUNG_API_URL ?? 'http://localhost:3000';

type Params = { params: Promise<{ path: string[] }> };

const BULK_MATCHING_TIMEOUT_MS = 55_000;
const PUBLISH_TIMEOUT_MS = 55_000;
const PUBLISH_PATH = /^masters\/[^/]+\/versions\/[^/]+\/publish$/;

export async function GET(request: NextRequest, { params }: Params) {
  const { path } = await params;
  return forwardRequest(request, ALMONDYOUNG_API_URL, path);
}

export async function POST(request: NextRequest, { params }: Params) {
  const { path } = await params;
  return forwardRequest(request, ALMONDYOUNG_API_URL, path);
}

export async function PUT(request: NextRequest, { params }: Params) {
  const { path } = await params;
  const isBulkMatching = path.join('/') === 'matchings/variants/bulk';

  return forwardRequest(request, ALMONDYOUNG_API_URL, path, {
    timeoutMs: isBulkMatching ? BULK_MATCHING_TIMEOUT_MS : undefined,
  });
}

export async function PATCH(request: NextRequest, { params }: Params) {
  const { path } = await params;
  const isPublish = PUBLISH_PATH.test(path.join('/'));

  return forwardRequest(request, ALMONDYOUNG_API_URL, path, {
    timeoutMs: isPublish ? PUBLISH_TIMEOUT_MS : undefined,
  });
}

export async function DELETE(request: NextRequest, { params }: Params) {
  const { path } = await params;
  return forwardRequest(request, ALMONDYOUNG_API_URL, path);
}
