import { Injectable, Optional } from '@nestjs/common';
import { DbService, InjectDb } from '@app/db';
import { OutboundTenant } from '@app/tenancy';
import { type MergedSchema } from '../../../platform/database/merged-schema';
import { requireTenantDatabase } from '../../../platform/tenancy/require-tenant-database';
import { type SearchCsCasesQueryDto } from '../dto/search-cs-cases.dto';
import { CsCaseSearchReader } from './cs-case-search.reader';

@Injectable()
export class CsCaseSearchService {
  constructor(
    private readonly reader: CsCaseSearchReader,
    @InjectDb() private readonly dbService: DbService<MergedSchema>,
    @Optional() private readonly tenant?: OutboundTenant,
  ) {}

  async search(query: SearchCsCasesQueryDto, orderLinksAvailable: boolean) {
    if (orderLinksAvailable) requireTenantDatabase(this.dbService, this.tenant?.tenantId());

    return this.reader.search(query, orderLinksAvailable);
  }
}
