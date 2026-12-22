import { ArgumentsHost, Catch, ConflictException, ExceptionFilter } from '@nestjs/common';
import { GlobalExceptionFilter } from '@app/shared';
import { SkuNameTakenError } from '../../modules/inventory/sku-catalog/sku-catalog.errors';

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

export function createGlobalExceptionFilters(): ExceptionFilter[] {
  return [new GlobalExceptionFilter(), new SkuNameTakenFilter()];
}
