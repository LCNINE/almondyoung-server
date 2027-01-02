import { Injectable, Logger, BadRequestException, NotFoundException } from '@nestjs/common';
import { InjectTypedDb } from '@app/db/decorators';
import { wmsTables, wmsSchema, DbTx, LocationRack, LocationColumn, Location } from '../../schema/inventory.schema';
import { DbService } from '@app/db';
import { eq, and, like, desc, asc, count, sql, inArray } from 'drizzle-orm';
import {
  CreateColumnDto,
  CreateRackDto,
  CreateShelfDto,
  CreateZoneLocationDto,
  AddCustomBinDto,
  LocationCreateResultDto,
  SHELF_CODE_MESSAGE,
  ShelfDto,
} from '../dto/location-create.dto';
import { UpdateLocationDto, UpdateColumnDto, UpdateRackDto } from '../dto/location-update.dto';
import { LocationQueryDto } from '../dto/location-query.dto';
import { SystemLocationRole } from '../types';
import { SYSTEM_LOCATION_DEFAULTS } from '../constants/warehouse.constants';
import { autoBinIdentifier, isNumericBin, rackBinLocationCode } from '../location-code';
import { readShelfNumber } from '../shelf-code-reading';
import { normalizePositionCode } from '../../sku-field-capture/position-code';
import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import { RackBinChanges, syncRackBins } from './rack-bin-sync';

const SHELF_BUSY_MESSAGE = '다른 사람이 같은 선반을 바꾸고 있어요. 잠시 뒤 다시 시도해 주세요';

const SHELF_COLUMNS = {
  id: wmsTables.locations.id,
  code: wmsTables.locations.code,
  isActive: wmsTables.locations.isActive,
  isSystem: wmsTables.locations.isSystem,
};

type ShelfFacts = Pick<Location, keyof typeof SHELF_COLUMNS>;

@Injectable()
export class LocationService {
  private readonly logger = new Logger(LocationService.name);

  constructor(@InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>) {}

  private get db() {
    return this.dbService.db;
  }

  // 시스템 로케이션 존재 보장 (멱등)
  async ensureSystemLocations(warehouseId: string, tx?: DbTx) {
    const roles = Object.keys(SYSTEM_LOCATION_DEFAULTS) as SystemLocationRole[];

    await this.dbService.run(async (trx) => {
      // 시스템 자리는 화면에서 끄거나 지울 수 없다. 다 쓰고 있으면 잠그지 않아야 두 창고를 오가는 작업끼리 서로 기다리지 않는다.
      const ready = await trx
        .select({ systemRole: wmsTables.locations.systemRole })
        .from(wmsTables.locations)
        .where(
          and(
            eq(wmsTables.locations.warehouseId, warehouseId),
            inArray(wmsTables.locations.systemRole, roles),
            eq(wmsTables.locations.isActive, true),
          ),
        );
      if (roles.every((role) => ready.some((row) => row.systemRole === role))) return;

      for (const role of roles) {
        const def = SYSTEM_LOCATION_DEFAULTS[role];
        // (warehouse_id, system_role) unique 제약이 동시 bootstrap에서도 role당 한 행만
        // 남긴다. onConflictDoNothing 후 다시 잠가 비활성 legacy 행도 반드시 복구한다.
        await trx
          .insert(wmsTables.locations)
          .values({
            warehouseId,
            code: def.code,
            displayName: def.displayName,
            locationType: 'zone',
            rackId: null,
            binIdentifier: null,
            isSystem: true,
            systemRole: role,
            isActive: true,
          })
          .onConflictDoNothing();
      }
      // Movement/putaway lock locations in UUID order. Role-order row locks here
      // can deadlock with them even when the stock locks belong to different SKUs.
      const locations = await trx
        .select()
        .from(wmsTables.locations)
        .where(and(eq(wmsTables.locations.warehouseId, warehouseId), inArray(wmsTables.locations.systemRole, roles)))
        .orderBy(asc(wmsTables.locations.id))
        .for('update');
      for (const role of roles) {
        const location = locations.find((row) => row.systemRole === role);
        if (!location) {
          throw new Error(`System location bootstrap failed for role ${role} in warehouse ${warehouseId}`);
        }
        if (!location.isActive) {
          await trx
            .update(wmsTables.locations)
            .set({ isActive: true, updatedAt: new Date() })
            .where(eq(wmsTables.locations.id, location.id));
          this.logger.warn(`Inactive system location reactivated for ${warehouseId}: ${role}`);
        }
      }
    }, tx);
  }

  async getSystemLocationByRole(warehouseId: string, role: SystemLocationRole, tx?: DbTx) {
    const db = tx ?? this.db;
    const loc = await db.query.locations.findFirst({
      where: and(eq(wmsTables.locations.warehouseId, warehouseId), eq(wmsTables.locations.systemRole, role)),
    });
    if (!loc) {
      throw new NotFoundException(`System location not found for role ${role} in warehouse ${warehouseId}`);
    }
    return loc;
  }

  async createColumn(warehouseId: string, dto: CreateColumnDto) {
    this.logger.log(`Creating column ${dto.columnName} for warehouse ${warehouseId}`);

    const existing = await this.db
      .select()
      .from(wmsTables.locationColumns)
      .where(
        and(
          eq(wmsTables.locationColumns.warehouseId, warehouseId),
          eq(wmsTables.locationColumns.columnName, dto.columnName),
        ),
      )
      .limit(1);

    if (existing.length > 0) {
      throw new BadRequestException(`Column ${dto.columnName} already exists in this warehouse`);
    }

    const [column] = await this.db
      .insert(wmsTables.locationColumns)
      .values({
        warehouseId,
        columnName: dto.columnName,
        displayOrder: dto.displayOrder,
      })
      .returning();

    return column;
  }

  async getColumns(warehouseId: string, isActive?: boolean) {
    const conditions = [eq(wmsTables.locationColumns.warehouseId, warehouseId)];

    if (isActive !== undefined) {
      conditions.push(eq(wmsTables.locationColumns.isActive, isActive));
    }

    return this.db
      .select()
      .from(wmsTables.locationColumns)
      .where(and(...conditions))
      .orderBy(asc(wmsTables.locationColumns.displayOrder), asc(wmsTables.locationColumns.columnName));
  }

  async updateColumn(columnId: string, dto: UpdateColumnDto) {
    const [updated] = await this.db
      .update(wmsTables.locationColumns)
      .set({
        ...dto,
        updatedAt: new Date(),
      })
      .where(eq(wmsTables.locationColumns.id, columnId))
      .returning();

    if (!updated) {
      throw new NotFoundException(`Column with id ${columnId} not found`);
    }

    return updated;
  }

  async createRack(warehouseId: string, dto: CreateRackDto): Promise<LocationCreateResultDto> {
    this.logger.log(`Creating rack ${dto.columnName}-${dto.rackNumber} for warehouse ${warehouseId}`);

    return await this.db.transaction(async (tx) => {
      const [column] = await tx
        .select()
        .from(wmsTables.locationColumns)
        .where(
          and(
            eq(wmsTables.locationColumns.warehouseId, warehouseId),
            eq(wmsTables.locationColumns.columnName, dto.columnName),
          ),
        )
        .limit(1);

      if (!column) {
        throw new BadRequestException(`Column ${dto.columnName} not found in warehouse`);
      }

      const existing = await tx
        .select()
        .from(wmsTables.locationRacks)
        .where(
          and(eq(wmsTables.locationRacks.columnId, column.id), eq(wmsTables.locationRacks.rackNumber, dto.rackNumber)),
        )
        .limit(1);

      if (existing.length > 0) {
        throw new BadRequestException(`Rack ${dto.columnName}-${dto.rackNumber} already exists`);
      }

      const binStart = dto.binSettings.standardBins?.start || 1;
      const binEnd = dto.binSettings.standardBins?.end || 20;

      const [rack] = await tx
        .insert(wmsTables.locationRacks)
        .values({
          columnId: column.id,
          rackNumber: dto.rackNumber,
          defaultBinStart: binStart,
          defaultBinEnd: binEnd,
          autoGenerateBins: dto.binSettings.autoGenerate,
          physicalWidth: dto.physicalWidth,
          physicalHeight: dto.physicalHeight,
          notes: dto.notes,
        })
        .returning();

      const createdLocationCodes: string[] = [];

      if (dto.binSettings.autoGenerate && dto.binSettings.standardBins) {
        const locations: Array<typeof wmsTables.locations.$inferInsert> = [];
        for (let binNum = binStart; binNum <= binEnd; binNum++) {
          const binIdentifier = autoBinIdentifier(binNum);
          const locationCode = rackBinLocationCode(dto.columnName, dto.rackNumber, binIdentifier);

          locations.push({
            warehouseId,
            code: locationCode,
            locationType: 'standard',
            rackId: rack.id,
            binIdentifier,
            displayName: locationCode,
            isActive: true,
          });

          createdLocationCodes.push(locationCode);
        }

        if (locations.length > 0) {
          await tx.insert(wmsTables.locations).values(locations);
        }
      }

      if (dto.binSettings.customBins && dto.binSettings.customBins.length > 0) {
        const customLocations: Array<typeof wmsTables.locations.$inferInsert> = dto.binSettings.customBins.map(
          (customBinName) => {
            const locationCode = rackBinLocationCode(dto.columnName, dto.rackNumber, customBinName);
            createdLocationCodes.push(locationCode);

            return {
              warehouseId,
              code: locationCode,
              locationType: 'standard',
              rackId: rack.id,
              binIdentifier: customBinName,
              displayName: locationCode,
              isActive: true,
            };
          },
        );

        await tx.insert(wmsTables.locations).values(customLocations);
      }

      this.logger.log(`Created rack ${dto.columnName}-${dto.rackNumber} with ${createdLocationCodes.length} bins`);

      return {
        success: true,
        createdCount: createdLocationCodes.length,
        createdLocationCodes,
      };
    });
  }

  async createZoneLocation(warehouseId: string, dto: CreateZoneLocationDto) {
    this.logger.log(`Creating zone location ${dto.code} for warehouse ${warehouseId}`);

    return await this.db.transaction(async (tx) => {
      const existing = await tx
        .select()
        .from(wmsTables.locations)
        .where(
          and(
            eq(wmsTables.locations.warehouseId, warehouseId),
            eq(wmsTables.locations.displayName, dto.displayName || dto.code),
          ),
        )
        .limit(1);

      if (existing.length > 0) {
        throw new BadRequestException(
          `Zone location "${dto.displayName || dto.code}" already exists in this warehouse`,
        );
      }

      let locationCode = dto.code;

      if (/[ㄱ-ㅎ|ㅏ-ㅣ|가-힣]/.test(dto.code)) {
        const [countResult] = await tx
          .select({ count: count() })
          .from(wmsTables.locations)
          .where(
            and(
              eq(wmsTables.locations.warehouseId, warehouseId),
              eq(wmsTables.locations.locationType, 'zone'),
              like(wmsTables.locations.code, 'zone-%'),
            ),
          );

        const zoneNumber = (countResult?.count || 0) + 1;
        locationCode = `zone-${zoneNumber}`;

        this.logger.log(`Korean characters detected in "${dto.code}", generated code: ${locationCode}`);
      }

      const [location] = await tx
        .insert(wmsTables.locations)
        .values({
          ...dto,
          warehouseId,
          code: locationCode,
          locationType: 'zone',
          rackId: null,
          binIdentifier: null,
          displayName: dto.displayName || dto.code,
          isActive: true,
        })
        .returning();

      this.logger.log(`Created zone location: ${location.displayName} (code: ${location.code})`);
      return location;
    });
  }

  async getLocations(warehouseId: string, query: LocationQueryDto) {
    const { page = 1, limit = 20, sortBy = 'code', sortOrder = 'asc' } = query;
    const offset = (page - 1) * limit;

    const baseQuery = this.db
      .select({
        location: wmsTables.locations,
        rack: wmsTables.locationRacks,
        column: wmsTables.locationColumns,
      })
      .from(wmsTables.locations)
      .leftJoin(wmsTables.locationRacks, eq(wmsTables.locations.rackId, wmsTables.locationRacks.id))
      .leftJoin(wmsTables.locationColumns, eq(wmsTables.locationRacks.columnId, wmsTables.locationColumns.id));

    const conditions = [eq(wmsTables.locations.warehouseId, warehouseId)];

    if (query.type) {
      conditions.push(eq(wmsTables.locations.locationType, query.type));
    }
    if (query.columnName) {
      conditions.push(eq(wmsTables.locationColumns.columnName, query.columnName));
    }
    if (query.rackNumber) {
      conditions.push(eq(wmsTables.locationRacks.rackNumber, query.rackNumber));
    }
    if (query.isActive !== undefined) {
      conditions.push(eq(wmsTables.locations.isActive, query.isActive));
    }
    if (query.isSystem !== undefined) {
      conditions.push(eq(wmsTables.locations.isSystem, query.isSystem));
    }
    if (query.search) {
      conditions.push(
        sql`(${wmsTables.locations.code} ILIKE ${'%' + query.search + '%'} OR ${wmsTables.locations.displayName} ILIKE ${'%' + query.search + '%'})`,
      );
    }

    const orderByColumn =
      sortBy === 'columnName'
        ? wmsTables.locationColumns.columnName
        : sortBy === 'rackNumber'
          ? wmsTables.locationRacks.rackNumber
          : sortBy === 'createdAt'
            ? wmsTables.locations.createdAt
            : wmsTables.locations.code;

    const orderDirection = sortOrder === 'desc' ? desc : asc;

    const items = await baseQuery
      .where(and(...conditions))
      .orderBy(orderDirection(orderByColumn))
      .limit(limit)
      .offset(offset);

    const [{ total }] = await this.db
      .select({ total: count() })
      .from(wmsTables.locations)
      .leftJoin(wmsTables.locationRacks, eq(wmsTables.locations.rackId, wmsTables.locationRacks.id))
      .leftJoin(wmsTables.locationColumns, eq(wmsTables.locationRacks.columnId, wmsTables.locationColumns.id))
      .where(and(...conditions));

    const totalPages = Math.ceil(total / limit);

    return {
      items: items.map((item) => ({
        ...item.location,
        columnName: item.column?.columnName,
        rackNumber: item.rack?.rackNumber,
      })),
      total,
      page,
      limit,
      totalPages,
      hasNext: page < totalPages,
      hasPrev: page > 1,
    };
  }

  async getLocationById(locationId: string, tx?: DbTx): Promise<Location> {
    return await this.dbService.run(async (trx) => {
      const [result] = await trx
        .select()
        .from(wmsTables.locations)
        .where(eq(wmsTables.locations.id, locationId))
        .limit(1);

      if (!result) {
        throw new NotFoundException(`Location with id ${locationId} not found`);
      }

      return result;
    }, tx);
  }

  async updateLocation(locationId: string, dto: UpdateLocationDto) {
    // 시스템 로케이션 보호: 허용 필드만 수정
    const [existing] = await this.db
      .select()
      .from(wmsTables.locations)
      .where(eq(wmsTables.locations.id, locationId))
      .limit(1);

    if (!existing) {
      throw new NotFoundException(`Location with id ${locationId} not found`);
    }

    let payload: Partial<typeof wmsTables.locations.$inferInsert> = {
      ...dto,
      updatedAt: new Date(),
    };

    if (existing.isSystem) {
      const requested = dto as UpdateLocationDto & {
        code?: string;
        systemRole?: SystemLocationRole | null;
        isSystem?: boolean;
        locationType?: 'standard' | 'zone';
      };
      if (
        (requested.code !== undefined && requested.code !== existing.code) ||
        (dto.displayName !== undefined && dto.displayName !== existing.displayName)
      ) {
        throw new BadRequestException('Required system location cannot be renamed');
      }
      if (requested.systemRole !== undefined && requested.systemRole !== existing.systemRole) {
        throw new BadRequestException('Required system location role cannot be changed');
      }
      if (requested.isSystem === false || (requested.locationType && requested.locationType !== 'zone')) {
        throw new BadRequestException('Required system location identity cannot be changed');
      }
      if (dto.isActive === false) {
        throw new BadRequestException('Required system location cannot be deactivated');
      }
      payload = {
        notes: dto.notes,
        capacityLimit: dto.capacityLimit,
        fifoRank: dto.fifoRank,
        isExpirySeparated: dto.isExpirySeparated,
        updatedAt: new Date(),
      };
    }

    const [updated] = await this.db
      .update(wmsTables.locations)
      .set(payload)
      .where(eq(wmsTables.locations.id, locationId))
      .returning();

    if (!updated) {
      throw new NotFoundException(`Location with id ${locationId} not found`);
    }

    return updated;
  }

  /**
   * 랙 수정. 칸 범위·자동 생성을 바꾸면, 자동 생성 랙의 칸이 끝 번호를 따라 늘고 안 쓰는 칸만 줄어든다(#1235, rack-bin-sync).
   */
  async updateRack(
    rackId: string,
    dto: UpdateRackDto,
    tx?: DbTx,
  ): Promise<LocationRack & { binChanges: RackBinChanges }> {
    return this.dbService.run(async (trx) => {
      const [current] = await trx
        .select()
        .from(wmsTables.locationRacks)
        .where(eq(wmsTables.locationRacks.id, rackId))
        .for('update');
      if (!current) throw new NotFoundError(`Rack not found: ${rackId}`);

      const start = dto.defaultBinStart ?? current.defaultBinStart;
      const end = dto.defaultBinEnd ?? current.defaultBinEnd;
      if (start > end) {
        throw new BadRequestError(`칸 시작 번호(${start})가 끝 번호(${end})보다 큽니다`);
      }

      const [updated] = await trx
        .update(wmsTables.locationRacks)
        .set({ ...dto, updatedAt: new Date() })
        .where(eq(wmsTables.locationRacks.id, rackId))
        .returning();
      // 칸 범위·자동 생성을 건드린 수정일 때만 맞춘다 — 메모만 고쳤는데 칸이 생기거나 지워지면 안 된다.
      const touchesBins =
        dto.defaultBinStart !== undefined || dto.defaultBinEnd !== undefined || dto.autoGenerateBins !== undefined;
      const binChanges: RackBinChanges = touchesBins
        ? await syncRackBins(trx, rackId)
        : { created: [], deleted: [], keptInUse: [] };
      return { ...updated, binChanges };
    }, tx);
  }

  async addCustomBin(warehouseId: string, dto: AddCustomBinDto) {
    this.logger.log(`Adding custom bin ${dto.customBinName} to rack ${dto.columnName}-${dto.rackNumber}`);

    return await this.db.transaction(async (tx) => {
      // 시스템 로케이션 보호: 커스텀 빈 생성은 일반 랙/로케이션만 해당 (정책적으로 주석)
      // 랙 찾기
      const [rackResult] = await tx
        .select({
          rack: wmsTables.locationRacks,
          column: wmsTables.locationColumns,
        })
        .from(wmsTables.locationRacks)
        .innerJoin(wmsTables.locationColumns, eq(wmsTables.locationRacks.columnId, wmsTables.locationColumns.id))
        .where(
          and(
            eq(wmsTables.locationColumns.warehouseId, warehouseId),
            eq(wmsTables.locationColumns.columnName, dto.columnName),
            eq(wmsTables.locationRacks.rackNumber, dto.rackNumber),
          ),
        )
        .limit(1);

      if (!rackResult) {
        throw new BadRequestException(`Rack ${dto.columnName}-${dto.rackNumber} not found`);
      }

      const locationCode = rackBinLocationCode(dto.columnName, dto.rackNumber, dto.customBinName);

      const existing = await tx
        .select()
        .from(wmsTables.locations)
        .where(and(eq(wmsTables.locations.warehouseId, warehouseId), eq(wmsTables.locations.code, locationCode)))
        .limit(1);

      if (existing.length > 0) {
        throw new BadRequestException(`Location ${locationCode} already exists`);
      }

      const [location] = await tx
        .insert(wmsTables.locations)
        .values({
          warehouseId,
          code: locationCode,
          locationType: 'standard',
          rackId: rackResult.rack.id,
          binIdentifier: dto.customBinName,
          displayName: dto.displayName || locationCode,
          capacityLimit: dto.capacityLimit,
          isActive: true,
          notes: dto.notes,
        })
        .returning();

      return location;
    });
  }

  /** 선반 한 칸 만들기. 랙이 없으면 그 칸만 가진 랙을 함께 만들고, 이미 있는 선반이면 그 선반을 돌려준다. */
  async createShelf(warehouseId: string, dto: CreateShelfDto, tx?: DbTx): Promise<ShelfDto> {
    const reading = readShelfNumber(normalizePositionCode(dto.code));

    if (!reading) {
      throw new BadRequestError(SHELF_CODE_MESSAGE);
    }

    const { code, column: columnName, rackNumber, bin } = reading;
    const binNumber = Number.parseInt(bin, 10);

    return this.dbService.run(async (trx) => {
      const existing =
        (await this.findShelfByCode(trx, warehouseId, code)) ??
        (await this.findShelfByBinNumber(trx, warehouseId, columnName, rackNumber, binNumber));

      if (existing) {
        return this.requireUsableShelf(existing);
      }

      // 새로 만들 때만 막는다 — 랙·칸 번호는 1부터고, 칸 이름은 자석 라벨 꼴 하나뿐이다.
      if (rackNumber < 1 || binNumber < 1 || bin !== autoBinIdentifier(binNumber)) {
        throw new BadRequestError(SHELF_CODE_MESSAGE);
      }

      const [column] = await trx
        .select({ id: wmsTables.locationColumns.id })
        .from(wmsTables.locationColumns)
        .where(
          and(
            eq(wmsTables.locationColumns.warehouseId, warehouseId),
            eq(wmsTables.locationColumns.columnName, columnName),
          ),
        )
        .limit(1);

      if (!column) {
        throw new BadRequestError(`${columnName}열이 없어요. 번호를 다시 확인해 주세요`);
      }

      const rackId = await this.ensureRackForShelf(trx, column.id, rackNumber, binNumber);
      const [created] = await trx
        .insert(wmsTables.locations)
        .values({
          warehouseId,
          code,
          locationType: 'standard',
          rackId,
          binIdentifier: bin,
          displayName: code,
          isActive: true,
        })
        .onConflictDoNothing({ target: [wmsTables.locations.warehouseId, wmsTables.locations.code] })
        .returning(SHELF_COLUMNS);
      const shelf = created ?? (await this.findShelfByCode(trx, warehouseId, code));

      if (!shelf) {
        throw new ConflictError(SHELF_BUSY_MESSAGE);
      }

      return this.requireUsableShelf(shelf);
    }, tx);
  }

  private requireUsableShelf(shelf: ShelfFacts): ShelfDto {
    if (!shelf.isActive || shelf.isSystem) {
      throw new ConflictError('쓰지 않는 선반이에요. 로케이션 관리에서 확인해 주세요');
    }

    return { id: shelf.id, code: shelf.code };
  }

  private async findShelfByCode(tx: DbTx, warehouseId: string, code: string): Promise<ShelfFacts | undefined> {
    const [shelf] = await tx
      .select(SHELF_COLUMNS)
      .from(wmsTables.locations)
      .where(and(eq(wmsTables.locations.warehouseId, warehouseId), eq(wmsTables.locations.code, code)))
      .limit(1);

    return shelf;
  }

  /** 같은 랙에서 번호가 같은 칸 — `05` 를 찾을 때 `5`·`005` 로 적힌 칸도 같은 칸이다. */
  private async findShelfByBinNumber(
    tx: DbTx,
    warehouseId: string,
    columnName: string,
    rackNumber: number,
    binNumber: number,
  ): Promise<ShelfFacts | undefined> {
    const { locations, locationRacks, locationColumns } = wmsTables;
    const bins = await tx
      .select({ ...SHELF_COLUMNS, binIdentifier: locations.binIdentifier })
      .from(locations)
      .innerJoin(locationRacks, eq(locationRacks.id, locations.rackId))
      .innerJoin(locationColumns, eq(locationColumns.id, locationRacks.columnId))
      .where(
        and(
          eq(locationColumns.warehouseId, warehouseId),
          eq(locationColumns.columnName, columnName),
          eq(locationRacks.rackNumber, rackNumber),
        ),
      )
      .orderBy(asc(locations.code));
    const same = bins.filter(({ binIdentifier }) => {
      return binIdentifier !== null && isNumericBin(binIdentifier) && Number.parseInt(binIdentifier, 10) === binNumber;
    });

    return same.find((bin) => bin.isActive && !bin.isSystem) ?? same[0];
  }

  private async ensureRackForShelf(tx: DbTx, columnId: string, rackNumber: number, binNumber: number): Promise<string> {
    const racks = wmsTables.locationRacks;
    const findRack = async () => {
      const [rack] = await tx
        .select({ id: racks.id })
        .from(racks)
        .where(and(eq(racks.columnId, columnId), eq(racks.rackNumber, rackNumber)))
        .limit(1);

      return rack;
    };
    const existing = await findRack();

    if (existing) {
      return existing.id;
    }

    const [created] = await tx
      .insert(racks)
      .values({
        columnId,
        rackNumber,
        defaultBinStart: binNumber,
        defaultBinEnd: binNumber,
        autoGenerateBins: false,
      })
      .onConflictDoNothing({ target: [racks.columnId, racks.rackNumber] })
      .returning({ id: racks.id });
    const rack = created ?? (await findRack());

    if (!rack) {
      throw new ConflictError(SHELF_BUSY_MESSAGE);
    }

    return rack.id;
  }

  async getRacks(
    warehouseId: string,
    columnName?: string,
    isActive?: boolean,
    tx?: DbTx,
  ): Promise<(LocationRack & { column: LocationColumn })[]> {
    const conditions = [eq(wmsTables.locationColumns.warehouseId, warehouseId)];

    if (columnName) {
      conditions.push(eq(wmsTables.locationColumns.columnName, columnName));
    }
    if (isActive !== undefined) {
      conditions.push(eq(wmsTables.locationRacks.isActive, isActive));
    }

    return this.dbService.run(async (tx) => {
      const result = await tx
        .select()
        .from(wmsTables.locationRacks)
        .innerJoin(wmsTables.locationColumns, eq(wmsTables.locationRacks.columnId, wmsTables.locationColumns.id))
        .where(and(...conditions));

      return result.map((row) => ({
        ...row.location_racks,
        column: row.location_columns,
      }));
    }, tx);
  }

  // 삭제 보호: 시스템 로케이션은 삭제 금지
  async deleteLocation(locationId: string) {
    const [existing] = await this.db
      .select()
      .from(wmsTables.locations)
      .where(eq(wmsTables.locations.id, locationId))
      .limit(1);

    if (!existing) {
      throw new NotFoundException(`Location with id ${locationId} not found`);
    }

    if (existing.isSystem) {
      throw new BadRequestException('System location cannot be deleted');
    }

    await this.db.delete(wmsTables.locations).where(eq(wmsTables.locations.id, locationId));
    return { success: true };
  }
}
