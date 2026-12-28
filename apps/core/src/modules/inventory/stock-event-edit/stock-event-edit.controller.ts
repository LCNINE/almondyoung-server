import { Body, Controller, Get, Param, ParseUUIDPipe, Patch } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { PermissionCheckpoints, RequireAnyPermission, RequirePermission, User } from '@app/authorization';
import type { Permission } from '@app/authorization';
import { warehouseActorId, type WarehouseActor } from '../core/services/warehouse-operation-contract';
import { EditStockEventDto, StockEventDetailDto } from './stock-event-edit.dto';
import { StockEventEditManager } from './stock-event-edit.manager';
import { StockEventEditReader } from './stock-event-edit.reader';

type EditUser = (NonNullable<WarehouseActor> & { roles?: readonly string[] }) | undefined;

@ApiTags('Inventory')
@Controller('inventory/stocks/events')
export class StockEventEditController {
  constructor(
    private readonly reader: StockEventEditReader,
    private readonly manager: StockEventEditManager,
    private readonly checkpoints: PermissionCheckpoints,
  ) {}

  @Get(':eventId')
  @RequirePermission('inventory.stock.read')
  @ApiOperation({ summary: '입출고 기록 하나와 고칠 수 있는 범위' })
  @ApiResponse({ status: 200, type: StockEventDetailDto })
  get(@Param('eventId', ParseUUIDPipe) eventId: string, @User() user: EditUser): Promise<StockEventDetailDto> {
    return this.reader.getDetail(eventId.toLowerCase(), { includeCost: this.canReadCost(user) });
  }

  @Patch(':eventId')
  @RequireAnyPermission('inventory.stock.operate', 'inventory.stock.adjust')
  @ApiOperation({ summary: '입출고 기록의 수량·창고·공급처·원가·작업메모 고치기' })
  @ApiResponse({ status: 200, type: StockEventDetailDto })
  @ApiResponse({ status: 403, description: '바꾼 항목 가운데 권한이 없는 것이 있다. 아무것도 바뀌지 않는다' })
  @ApiResponse({ status: 409, description: '다른 사람이 먼저 고쳤거나, 고칠 수 없는 값이다' })
  edit(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Body() dto: EditStockEventDto,
    @User() user: EditUser,
  ): Promise<StockEventDetailDto> {
    const permissions = {
      operate: this.can(user, 'stock_events.edit_operate', 'inventory.stock.operate'),
      adjust: this.can(user, 'stock_events.edit_adjust', 'inventory.stock.adjust'),
      cost: this.canReadCost(user),
    };

    return this.manager.edit(eventId.toLowerCase(), dto, { permissions, actorId: warehouseActorId(user) });
  }

  private canReadCost(user: EditUser): boolean {
    return this.can(user, 'stock_events.cost_read', 'inventory.cost.read');
  }

  private can(user: EditUser, checkpoint: `stock_events.${string}`, permission: Permission): boolean {
    return this.checkpoints.check(checkpoint, { roles: user?.roles ?? [] }, [permission]);
  }
}
