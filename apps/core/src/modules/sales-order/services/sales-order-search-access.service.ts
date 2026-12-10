import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { PermissionCache } from '@app/authorization';
import { DbService, InjectTypedDb } from '@app/db';
import { OutboundTenant } from '@app/tenancy';
import { ApplicationException } from '@app/shared';
import { wmsSchema } from '../../inventory/schema/inventory.schema';
import { AuditService } from '../../inventory/shared/services/audit.service';
import { SalesOrderFilterDto } from '../dto/sales-order-filter.dto';
import { SalesOrderListViewService } from './sales-order-list-view.service';

type SearchTransport = 'get' | 'post';
type SearchUser = { id?: string; userId?: string; sub?: string; roles?: readonly string[] } | undefined;

@Injectable()
export class SalesOrderSearchAccessService {
  constructor(
    private readonly permissions: PermissionCache,
    private readonly tenant: OutboundTenant,
    private readonly audit: AuditService,
    @InjectTypedDb<typeof wmsSchema>() private readonly db: DbService<typeof wmsSchema>,
    private readonly listView: SalesOrderListViewService,
  ) {}

  async list(query: SalesOrderFilterDto, user: SearchUser, transport: SearchTransport) {
    const actorId = user?.id ?? user?.userId ?? user?.sub;
    if (typeof actorId !== 'string' || !actorId) throw new UnauthorizedException();

    const grants = this.permissions.permissionsFor(Array.isArray(user?.roles) ? user.roles : []);
    if (grants === null) throw new ServiceUnavailableException('Permission data is not loaded yet');
    if (!grants.has('order.order.read')) throw new ForbiddenException('Order read permission is required');

    const keyword = query.keyword?.trim();
    const kind = query.keywordType ?? 'all';
    const explicitPersonal = keyword && (kind === 'phone' || kind === 'receiver');
    const includesPersonal = keyword && (explicitPersonal || kind === 'all');

    // all은 입력 형태가 자유로워 URL에 개인 검색어를 실을 수 있다.
    if (transport === 'get' && keyword && (explicitPersonal || kind === 'all')) {
      throw new BadRequestException('Personal search requires POST');
    }
    if (transport === 'post' && explicitPersonal && !grants.has('customer.pii.read')) {
      throw new ForbiddenException('Personal search permission is required');
    }

    const personalKeywords =
      transport === 'post' && includesPersonal && grants.has('customer.pii.read') ? 'include' : 'exclude';

    if (personalKeywords === 'include') {
      const tenantId = this.tenant.tenantId();
      if (!tenantId || this.db.currentDatabaseKey() !== tenantId) {
        throw new ForbiddenException('Tenant database is required');
      }

      await this.db.run(async (tx) => {
        await this.audit.logUserActionRequired(
          'sales_order.personal_search',
          'sales_order',
          'sales_order.personal_search',
          { userId: actorId },
          { tenantId, kind },
          tx,
        );
      });
    }

    try {
      const result = await this.listView.list(query, personalKeywords);
      if (!keyword) return result;

      const keywordScope = kind === 'all' ? (personalKeywords === 'include' ? 'full' : 'order-product') : 'exact';

      return { ...result, keywordScope };
    } catch (error) {
      if (error instanceof HttpException || error instanceof ApplicationException) throw error;

      // DB driver 오류에는 바인드된 검색어가 들어갈 수 있으므로 전역 오류 로그로 넘기지 않는다.
      throw new ServiceUnavailableException('Search unavailable');
    }
  }
}
