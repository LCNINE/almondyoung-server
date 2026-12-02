import type { PermissionCheckpoints } from '@app/authorization';
import { PrintCatalogController } from './print-catalog.controller';
import type { RepublishPrintProductDto } from './dto/print-catalog.dto';
import type { PrintCatalogService } from './print-catalog.service';

describe('PrintCatalogController.republish', () => {
  const check = jest.fn();
  const republish = jest.fn();
  const controller = new PrintCatalogController(
    { republish } as unknown as PrintCatalogService,
    { check } as unknown as PermissionCheckpoints,
  );
  const body = { templateId: 'tpl-1', masterId: 'm-1' } as unknown as RepublishPrintProductDto;

  beforeEach(() => {
    check.mockReset();
    republish.mockReset();
  });

  it.each([true, false])('passes allowLegacyLink=%s from the product write permission', (allowed) => {
    check.mockReturnValue(allowed);

    void controller.republish(body, { userId: 'u-1', roles: ['designer'] });

    expect(check).toHaveBeenCalledWith('print_catalog.republish', { roles: ['designer'] }, ['catalog.product.write']);
    expect(republish).toHaveBeenCalledWith(body, 'u-1', { allowLegacyLink: allowed });
  });
});
