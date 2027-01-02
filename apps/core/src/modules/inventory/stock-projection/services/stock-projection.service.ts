import { Injectable } from '@nestjs/common';
import { InjectTypedDb, DbService } from '@app/db';
import { wmsSchema, DbTx } from '../../schema/inventory.schema';
import { GetStockQueryDto } from '../dto/get-stock-query.dto';
import { GetStockSummaryListQueryDto } from '../dto/stock-summary-list.dto';
import { GetStockSummaryByGroupQueryDto } from '../dto/stock-summary-by-group.dto';
import { InboundPipelineResponseDto } from '../dto/inbound-pipeline.dto';
import { StockEventEditListQueryDto } from '../dto/stock-event-edit-list.dto';
import { CancelStockEventDto, StockEventListQueryDto } from '../dto/stock-event-list.dto';
import { StockProjectionReader } from './stock-projection.reader';
import { ShelfOccupantsQuery } from './shelf-occupants';
import { StockProjectionManager } from './stock-projection.manager';
import { InboundPipelineReader } from './inbound-pipeline.reader';
import { ExpectedArrivalsReader } from './expected-arrivals.reader';
import { StockEventListReader } from './stock-event-list.reader';
import { StockEventEditListReader } from './stock-event-edit-list.reader';

@Injectable()
export class StockProjectionService {
  constructor(
    private readonly reader: StockProjectionReader,
    private readonly manager: StockProjectionManager,
    private readonly inboundPipeline: InboundPipelineReader,
    private readonly expectedArrivals: ExpectedArrivalsReader,
    @InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>,
    private readonly eventList: StockEventListReader,
    private readonly eventEditList: StockEventEditListReader,
  ) {}

  getCurrentStock(query: GetStockQueryDto, tx?: DbTx) {
    return this.reader.getCurrentStock(query, tx);
  }

  listStockSummaries(query: GetStockSummaryListQueryDto, tx?: DbTx) {
    return this.reader.listStockSummaries(query, tx);
  }

  listStockSummariesByGroup(query: GetStockSummaryByGroupQueryDto, options: { includeCost: boolean }, tx?: DbTx) {
    return this.reader.listStockSummariesByGroup(query, options, tx);
  }

  listStockSummarySuppliers(tx?: DbTx) {
    return this.reader.listStockSummarySuppliers(tx);
  }

  listUnshippedOrders(skuId: string, warehouseId: string, tx?: DbTx) {
    return this.reader.listUnshippedOrders(skuId, warehouseId, tx);
  }

  getTotalBySku(skuId: string, tx?: DbTx) {
    return this.reader.getTotalBySku(skuId, tx);
  }

  getBySkuAndWarehouse(skuId: string, warehouseId: string, tx?: DbTx) {
    return this.reader.getBySkuAndWarehouse(skuId, warehouseId, tx);
  }

  getLocationContents(locationId: string, tx?: DbTx) {
    return this.reader.getLocationContents(locationId, tx);
  }

  getReturnZoneGoods(warehouseId: string, tx?: DbTx) {
    return this.reader.getReturnZoneGoods(warehouseId, tx);
  }

  getWarehouseShelves(warehouseId: string, tx?: DbTx) {
    return this.reader.getWarehouseShelves(warehouseId, tx);
  }

  getShelfOccupants(query: ShelfOccupantsQuery, tx?: DbTx) {
    return this.reader.getShelfOccupants(query, tx);
  }

  getLocationHistory(locationId: string, limit: number, tx?: DbTx) {
    return this.reader.getLocationHistory(locationId, limit, tx);
  }

  getHistory(skuId: string, warehouseId?: string, startDate?: string, endDate?: string) {
    return this.reader.getHistory(skuId, warehouseId, startDate, endDate);
  }

  listWarehouseEvents(query: StockEventListQueryDto, options: { includeCost: boolean }, tx?: DbTx) {
    return this.eventList.listWarehouseEvents(query, options, tx);
  }

  listStockEventEdits(query: StockEventEditListQueryDto, options: { includeCost: boolean }, tx?: DbTx) {
    return this.eventEditList.listStockEventEdits(query, options, tx);
  }

  getSkuSummary(skuId: string, tx?: DbTx) {
    return this.reader.getSkuSummary(skuId, tx);
  }

  /**
   * 판독은 열린 tx 를 요구한다(Reader 가 tx 를 필수로 받는 형태). 여기서 열어 넘겨
   * Controller 가 DbService 를 직접 주입받지 않게 한다 — WarehouseTransferService 와 같은 형태.
   */
  getInboundPipeline(
    input: { skuIds: string[]; toWarehouseId: string },
    tx?: DbTx,
  ): Promise<InboundPipelineResponseDto> {
    return this.dbService.run(async (trx) => ({ items: await this.inboundPipeline.read(trx, input) }), tx);
  }

  listExpectedArrivals(warehouseId: string, opts: { includeShipments: boolean }, tx?: DbTx) {
    return this.expectedArrivals.listByWarehouse(warehouseId, opts, tx);
  }

  cancelEvent(eventId: string, dto?: CancelStockEventDto, actorId?: string, tx?: DbTx) {
    return this.manager.cancelEvent(eventId, dto, actorId, tx);
  }
}
