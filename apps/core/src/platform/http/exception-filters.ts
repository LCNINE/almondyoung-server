import { ArgumentsHost, Catch, ConflictException, ExceptionFilter } from '@nestjs/common';
import { GlobalExceptionFilter } from '@app/shared';
import { SkuNameTakenError } from '../../modules/inventory/sku-catalog/sku-catalog.errors';
import {
  HeldStockChangedError,
  HeldStockNotAppliedError,
  VariantLinksChangedError,
} from '../../modules/product-matching/product-matching.errors';

@Catch(SkuNameTakenError)
export class SkuNameTakenFilter extends GlobalExceptionFilter {
  catch(exception: SkuNameTakenError, host: ArgumentsHost) {
    const response = new ConflictException({
      code: exception.getErrorCode(),
      message: exception.message,
      errors: exception.duplicates,
    });

    return super.catch(response, host);
  }
}

@Catch(HeldStockChangedError, HeldStockNotAppliedError)
export class HeldStockChangedFilter extends GlobalExceptionFilter {
  catch(exception: HeldStockChangedError | HeldStockNotAppliedError, host: ArgumentsHost) {
    const response = new ConflictException({
      code: exception.getErrorCode(),
      message: exception.message,
      errors: exception.variantIds.map((variantId) => ({ variantId })),
    });

    return super.catch(response, host);
  }
}

@Catch(VariantLinksChangedError)
export class VariantLinksChangedFilter extends GlobalExceptionFilter {
  catch(exception: VariantLinksChangedError, host: ArgumentsHost) {
    const response = new ConflictException({
      code: exception.getErrorCode(),
      message: exception.message,
      errors: exception.variants,
    });

    return super.catch(response, host);
  }
}

export function createGlobalExceptionFilters(): ExceptionFilter[] {
  return [
    new GlobalExceptionFilter(),
    new SkuNameTakenFilter(),
    new HeldStockChangedFilter(),
    new VariantLinksChangedFilter(),
  ];
}
