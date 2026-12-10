import { Controller, Logger, UseInterceptors } from '@nestjs/common';
import { EventEnvelope, EventPayload, On } from '@app/events';
import { EventTypeGuard } from '@app/events/guards/event-type.guard';
import {
  ProductMasterActiveVersionChangedPayload,
  ProductSnapshot,
  PRODUCT_STREAM,
} from '@packages/event-contracts/streams/product.stream';
import { ProductIndexService } from './product-index.service';
import { SearchProductDocument } from './types/product-document.type';
import { compactText, toJamo } from './utils/text.utils';
import { EventPayloadOf, EnvelopeOf } from '@packages/event-contracts/types';

@Controller()
@UseInterceptors(EventTypeGuard)
export class ProductEventsConsumer {
  private readonly logger = new Logger(ProductEventsConsumer.name);

  constructor(private readonly productIndexService: ProductIndexService) {}

  @On(PRODUCT_STREAM, 'ProductMasterActiveVersionChanged')
  async onProductMasterActiveVersionChanged(
    @EventEnvelope()
    envelope: EnvelopeOf<typeof PRODUCT_STREAM, 'ProductMasterActiveVersionChanged'>,
    @EventPayload() payload: EventPayloadOf<typeof PRODUCT_STREAM, 'ProductMasterActiveVersionChanged'>,
  ): Promise<void> {
    this.logger.log(`ProductMasterActiveVersionChanged received: ${payload.masterId} (${payload.changeReason})`);

    try {
      if (!payload.versionId || payload.changeReason === 'unpublished') {
        await this.productIndexService.deleteProduct(payload.masterId);
        this.logger.debug(`Product removed from index: ${payload.masterId} (${envelope.messageId})`);
        return;
      }

      if (!payload.snapshot) {
        this.logger.warn(`Snapshot missing for ${payload.masterId}, skipping indexing (${envelope.messageId})`);
        return;
      }

      const document = this.buildDocument(payload);
      await this.productIndexService.upsertProduct(payload.masterId, document);

      this.logger.debug(`Product indexed: ${payload.masterId}/${payload.versionId} (${envelope.messageId})`);
    } catch (error) {
      this.logger.error(`Failed to index product ${payload.masterId}: ${error.message}`, error.stack);
      throw error;
    }
  }

  @On(PRODUCT_STREAM, 'ProductMasterDeleted')
  async onProductMasterDeleted(
    @EventEnvelope() envelope: EnvelopeOf<typeof PRODUCT_STREAM, 'ProductMasterDeleted'>,
    @EventPayload() payload: EventPayloadOf<typeof PRODUCT_STREAM, 'ProductMasterDeleted'>,
  ): Promise<void> {
    this.logger.log(`ProductMasterDeleted received: ${payload.masterId}`);
    try {
      await this.productIndexService.deleteProduct(payload.masterId);
      this.logger.debug(`Product removed from index: ${payload.masterId} (${envelope.messageId})`);
    } catch (error) {
      this.logger.error(`Failed to delete product ${payload.masterId}: ${error.message}`, error.stack);
      throw error;
    }
  }

  private buildDocument(payload: ProductMasterActiveVersionChangedPayload): SearchProductDocument {
    const snapshot = payload.snapshot as ProductSnapshot;
    const categoryIds = payload.categoryIds ?? snapshot.categories?.map((category) => category.id) ?? [];
    const categoryNames = snapshot.categories?.map((category) => category.name) ?? [];
    const basePrices = snapshot.variants
      .map((variant) => variant.basePrice)
      .filter((price): price is number => typeof price === 'number' && Number.isFinite(price));
    const membershipPrices = snapshot.variants
      .map((variant) => variant.membershipPrice)
      .filter((price): price is number => typeof price === 'number' && Number.isFinite(price));

    return {
      master_id: payload.masterId,
      version_id: payload.versionId as string,
      name: snapshot.name,
      name_compact: compactText(snapshot.name),
      name_jamo: toJamo(snapshot.name),
      brand_jamo: toJamo(snapshot.brand ?? ''),
      description: snapshot.description ?? null,
      thumbnail: snapshot.thumbnail ?? null,
      brand: snapshot.brand ?? null,
      category_ids: categoryIds,
      category_names: categoryNames,
      tags: snapshot.tags ?? [],
      seo_keywords: snapshot.seoKeywords ?? '',
      min_base_price: basePrices.length > 0 ? Math.min(...basePrices) : null,
      max_base_price: basePrices.length > 0 ? Math.max(...basePrices) : null,
      min_membership_price: membershipPrices.length > 0 ? Math.min(...membershipPrices) : null,
      max_membership_price: membershipPrices.length > 0 ? Math.max(...membershipPrices) : null,
      status: snapshot.status ?? 'active',
      is_visible_to_members_only: snapshot.isVisibleToMembersOnly ?? false,
      is_addon_only: snapshot.isAddonOnly ?? false,
      changed_at: payload.changedAt,
      updated_at: payload.changedAt,
    };
  }
}
