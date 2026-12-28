'use client';

import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '../../client';
import type {
  MasterVersionDto,
  CreateDraftVersionDto,
  MyDraftsQuery,
  MyDraftsResponse,
  ProductAddonRecommendation,
  ProductAddonView,
  SaveProductAddonsDto,
} from '../../../types/dto/products';
import type {
  BulkUpdateProductVariantDto,
  BulkUpdateProductVariantResultDto,
  DeleteDraftVersionResultDto,
  MasterVersionDetailDto,
  PublishProductVersionResultDto,
  UpdateProductVariantDto,
  UpdateProductVariantResultDto,
  UpdateMasterVersionDto,
} from '@/lib/services/products/products-detail.types';
import type { HeldStockChangeDto } from '@/lib/types/dto/matching';

export type PublishVersionOptions = {
  expectedActiveVersionId?: string | null;
  expectedOwnerId?: string | null;
  heldStock?: HeldStockChangeDto[];
};

const base = (masterId: string) =>
  `${ALMONDYOUNG_API_BASE_URL}/masters/${masterId}/versions`;

export const versionsClient = {
  listByMaster: async (masterId: string): Promise<MasterVersionDto[]> =>
    (await client.get(base(masterId))).data,

  listMyDrafts: async (query: MyDraftsQuery = {}): Promise<MyDraftsResponse> =>
    (
      await client.get(`${ALMONDYOUNG_API_BASE_URL}/versions/my-drafts`, {
        params: {
          page: query.page,
          limit: query.limit,
          q: query.q,
          sort: query.sort,
          order: query.order,
        },
      })
    ).data,

  getActive: async (masterId: string): Promise<MasterVersionDto> =>
    (await client.get(`${base(masterId)}/active`)).data,

  getById: async (
    masterId: string,
    versionId: string
  ): Promise<MasterVersionDetailDto> =>
    (await client.get(`${base(masterId)}/${versionId}`)).data,

  createDraft: async (
    masterId: string,
    dto: CreateDraftVersionDto
  ): Promise<MasterVersionDto> => (await client.post(base(masterId), dto)).data,

  update: async (
    masterId: string,
    versionId: string,
    dto: UpdateMasterVersionDto
  ): Promise<MasterVersionDetailDto> =>
    (await client.put(`${base(masterId)}/${versionId}`, dto)).data,

  publish: async (
    masterId: string,
    versionId: string,
    options: PublishVersionOptions = {}
  ): Promise<PublishProductVersionResultDto> => {
    const url = `${base(masterId)}/${versionId}/publish`;
    const body = {
      ...(options.expectedActiveVersionId !== undefined && {
        expectedActiveVersionId: options.expectedActiveVersionId,
      }),
      ...(options.expectedOwnerId !== undefined && {
        expectedOwnerId: options.expectedOwnerId,
      }),
      ...(options.heldStock !== undefined && { heldStock: options.heldStock }),
    };
    const { data } = await (Object.keys(body).length > 0
      ? client.patch(url, body)
      : client.patch(url));

    return data;
  },

  takeOver: async (
    masterId: string,
    versionId: string,
    expectedOwnerId: string | null
  ): Promise<{ id: string; draftOwnerId: string }> =>
    (
      await client.post(`${base(masterId)}/${versionId}/take-over`, {
        expectedOwnerId,
      })
    ).data,

  deleteDraft: async (
    masterId: string,
    versionId: string
  ): Promise<DeleteDraftVersionResultDto> =>
    (await client.delete(`${base(masterId)}/${versionId}`)).data,

  getAddons: async (
    masterId: string,
    versionId: string
  ): Promise<ProductAddonView[]> =>
    (await client.get(`${base(masterId)}/${versionId}/addons`)).data,

  getAddonRecommendations: async (
    masterId: string
  ): Promise<ProductAddonRecommendation[]> =>
    (
      await client.get(
        `${ALMONDYOUNG_API_BASE_URL}/masters/${masterId}/addon-recommendations`
      )
    ).data,

  saveAddons: async (
    masterId: string,
    versionId: string,
    dto: SaveProductAddonsDto
  ): Promise<ProductAddonView[]> =>
    (await client.put(`${base(masterId)}/${versionId}/addons`, dto)).data,

  updateVariant: async (
    masterId: string,
    versionId: string,
    variantId: string,
    dto: UpdateProductVariantDto
  ): Promise<UpdateProductVariantResultDto> =>
    (
      await client.put(
        `${base(masterId)}/${versionId}/variants/${variantId}`,
        dto
      )
    ).data,

  bulkUpdateVariants: async (
    masterId: string,
    versionId: string,
    dto: BulkUpdateProductVariantDto
  ): Promise<BulkUpdateProductVariantResultDto> =>
    (await client.put(`${base(masterId)}/${versionId}/variants/bulk`, dto))
      .data,
};
