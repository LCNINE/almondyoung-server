import type {
  BulkUpsertMatchingItemDto,
  CreatedStockDto,
  NewStockItemDto,
  HeldStockChangeDto,
  StockPolicyDto,
  VariantMatchingBatchItemDto,
} from '@/lib/types/dto/matching';
import type {
  PricingRulesResponseDto,
  ReplacePricingRulesDto,
} from '@/lib/types/dto/products';
import type {
  MasterVersionDetailDto,
  ProductOptionGroup,
  UpdateMasterVersionDto,
} from '@/lib/services/products/products-detail.types';
import { toProductOptionsFormValues } from '../../products-detail/components/options/product-options-model';
import type { EditorRow } from '../model/editor-row';
import {
  addGroup,
  addValues,
  removeGroup,
  removeValue,
  renameGroup,
  undoStructure,
  type Options,
} from '../model/option-edits';
import { carryRows, forgetGone, type RowState } from '../model/option-values';
import { readTablePrices } from '../model/price-rules';
import { NEW_POLICY, readSale } from '../model/sale-mode';
import {
  createEditorSaver,
  type EditorSaveApi,
  type ViewOnly,
} from './editor-saver';
import { inheritMatchings } from './load-editor';
import { createSaveQueue } from './save-queue';
import { isStoredPolicy, writeServerPolicy } from './server-policy.fixture';
import { toLinks, toLinksKey } from './save-plan';
import { readNamedOptions } from './apply-refusals';
import type {
  EditorForm,
  HeldChoice,
  LoadedEditor,
  LoadedVersion,
  OptionConflict,
  SaveStep,
  StepAccess,
} from './save-plan';

jest.mock('@/lib/api/domains', () => ({ products: {} }));
jest.mock('@/lib/api/domains/matching/matching.client', () => ({
  matchingClient: {},
}));

const DEFAULT_POLICY: StockPolicyDto = {
  preStockSellable: true,
  alwaysSellableZeroStock: false,
  availabilityOverride: null,
  comingSoonDate: null,
  restockDate: null,
  restockApproximate: false,
  discontinuing: false,
};

type ServerVariant = { id: string; valueIds: string[]; active: boolean };
type ServerMatching = {
  links: { skuId: string; skuName?: string; quantity: number }[];
  policy: StockPolicyDto;
};

function version(
  name: string,
  optionGroups: ProductOptionGroup[],
  variants: ServerVariant[]
): MasterVersionDetailDto {
  return {
    id: 'ver-1',
    masterId: 'm-1',
    version: 1,
    status: 'draft',
    name,
    description: null,
    descriptionHtml: null,
    brand: null,
    seoTitle: null,
    seoDescription: null,
    seoKeywords: null,
    isWholesaleOnly: null,
    isMembershipOnly: null,
    parentVersionId: null,
    draftOwnerId: 'me',
    createdAt: '',
    updatedAt: '',
    categories: [],
    images: [],
    optionGroups: structuredClone(optionGroups),
    variants: variants.map((variant) => ({
      id: variant.id,
      variantName: null,
      imageId: null,
      displayOrder: null,
      status: variant.active ? 'active' : 'inactive',
      isDefault: false,
      createdAt: '',
      updatedAt: '',
      optionValues: variant.valueIds.map((id) => ({ id, optionGroupId: 'g' })),
    })),
  };
}

function toResponse(rules: ReplacePricingRulesDto): PricingRulesResponseDto {
  const toRule = (
    rule: ReplacePricingRulesDto['basePriceRules'][number],
    index: number
  ) => ({
    ...rule,
    id: `rule-${index}`,
    scopeTargetIds: rule.scopeTargetIds ?? null,
    createdAt: '',
    updatedAt: '',
  });

  return {
    basePriceRules: rules.basePriceRules.map(toRule),
    membershipPriceRules: rules.membershipPriceRules.map(toRule),
  };
}

function refuse(message: string, code = 'CONFLICT', errors?: unknown[]) {
  return Object.assign(new Error(message), {
    statusCode: 409,
    response: { success: false, error: 'CONFLICT', code, message, errors },
  });
}

function toKey({ valueIds }: ServerVariant): string {
  return [...valueIds].sort().join();
}

function createServer(names: string[] = ['레드', '블루']) {
  let nextId = 0;
  const id = (prefix: string) => `${prefix}-${++nextId}`;
  let name = '젤';
  let groups: ProductOptionGroup[] = [];
  let variants: ServerVariant[] = [];
  let rules: PricingRulesResponseDto = {
    basePriceRules: [],
    membershipPriceRules: [],
  };
  const matchings = new Map<string, ServerMatching>();
  const policies = new Map<string, StockPolicyDto>();
  const shared = new Set<string>();
  let isEditable = true;
  let active: ServerVariant[] = [];
  let isLive = false;
  let sold: LoadedVersion | null = null;
  let draftCount = 0;
  const calls: string[] = [];
  const created: string[] = [];
  const stocks = new Map<string, CreatedStockDto>();
  let supportsNewStocks = true;
  const sent = {
    version: new Array<UpdateMasterVersionDto>(),
    matchings: new Array<BulkUpsertMatchingItemDto[]>(),
    newStocks: new Array<NewStockItemDto[]>(),
    rules: new Array<ReplacePricingRulesDto>(),
    held: new Array<HeldStockChangeDto[]>(),
  };

  const regenerate = (keep: boolean) => {
    const combinations = groups.reduce<string[][]>(
      (all, group) =>
        all.flatMap((ids) => group.values.map((value) => [...ids, value.id])),
      [[]]
    );

    variants = combinations.map((valueIds) => {
      const same = keep
        ? variants.find(
            (variant) =>
              [...variant.valueIds].sort().join() ===
              [...valueIds].sort().join()
          )
        : undefined;

      return same ?? { id: id('var'), valueIds, active: true };
    });
  };

  const addValues = (
    group: ProductOptionGroup,
    values: { displayName: string; sortOrder?: number }[]
  ) =>
    values.forEach((value) =>
      group.values.push({
        id: id('val'),
        optionGroupId: group.id,
        displayName: value.displayName,
        sortOrder: value.sortOrder ?? 0,
      })
    );

  const addGroup = (
    displayName: string,
    values: { displayName: string; sortOrder?: number }[]
  ) => {
    const group = { id: id('grp'), displayName, sortOrder: 1, values: [] };
    groups.push(group);
    addValues(group, values);
  };

  if (names.length > 0) {
    addGroup(
      '색상',
      names.map((displayName, index) => ({ displayName, sortOrder: index + 1 }))
    );
  }

  regenerate(false);

  const readVersionNow = () => version(name, groups, variants);
  const readMatching = (variantId: string): VariantMatchingBatchItemDto => {
    const matching = matchings.get(variantId);
    const stockPolicy =
      matching?.policy ?? policies.get(variantId) ?? DEFAULT_POLICY;

    return {
      variantId,
      exists: true,
      projection: null,
      hasPolicy: matching !== undefined || policies.has(variantId),
      stockPolicy,
      matching: matching
        ? {
            variantId,
            status: matching.links.length > 0 ? 'matched' : 'pending',
            stockPolicy,
            isGift: false,
            links: matching.links,
            createdAt: '',
            updatedAt: '',
          }
        : null,
    };
  };

  const api: jest.Mocked<EditorSaveApi> = {
    readVersion: jest.fn(async (openedId) => {
      calls.push(openedId ? 'readOpened' : 'read');

      return openedId && sold
        ? structuredClone(sold.version)
        : readVersionNow();
    }),
    readRules: jest.fn(async (openedId) => {
      calls.push('readRules');

      return structuredClone((openedId && sold?.rules) || rules);
    }),
    updateVersion: jest.fn(async (dto) => {
      if (!isEditable) {
        throw new Error('only drafts can be edited');
      }

      calls.push('options');
      sent.version.push(structuredClone(dto));

      const diff = dto.optionDiff;
      const removedIds = new Set([
        ...(diff?.remove ?? []),
        ...(diff?.removeValues?.flatMap((item) => item.optionValueIds) ?? []),
      ]);
      const renamed = new Map(
        diff?.modifyDisplay?.flatMap(({ values = [] }) =>
          values.map((value) => [value.optionValueId, value.displayName])
        )
      );
      const isTaken = diff?.addValues?.some((change) =>
        change.values.some(({ displayName }) =>
          groups
            .find((item) => item.id === change.optionGroupId)
            ?.values.some(
              (value) =>
                !removedIds.has(value.id) &&
                (renamed.get(value.id) ?? value.displayName) === displayName
            )
        )
      );

      if (
        isTaken ||
        diff?.add?.some((added) =>
          groups.some(
            (group) =>
              !removedIds.has(group.id) &&
              group.displayName === added.displayName
          )
        )
      ) {
        throw refuse('이미 있는 옵션 이름이에요', 'OPTION_NAME_TAKEN');
      }

      name = dto.name ?? name;

      diff?.add?.forEach((group) => addGroup(group.displayName, group.values));
      diff?.modifyDisplay?.forEach((change) => {
        const group = groups.find((item) => item.id === change.optionGroupId);

        change.values?.forEach((value) => {
          const target = group?.values.find(
            (item) => item.id === value.optionValueId
          );

          if (target) {
            target.displayName = value.displayName ?? target.displayName;
            target.sortOrder = value.sortOrder ?? target.sortOrder;
          }
        });
      });
      diff?.addValues?.forEach((change) => {
        const group = groups.find((item) => item.id === change.optionGroupId);

        if (group) {
          addValues(group, change.values);
        }
      });
      diff?.removeValues?.forEach((change) => {
        const group = groups.find((item) => item.id === change.optionGroupId);

        if (group) {
          group.values = group.values.filter(
            (value) => !change.optionValueIds.includes(value.id)
          );
        }
      });

      if (diff?.remove) {
        groups = groups.filter((group) => !diff.remove?.includes(group.id));
      }

      if (diff?.add || diff?.remove) {
        regenerate(false);
      } else if (diff?.addValues || diff?.removeValues) {
        regenerate(true);
      }

      return readVersionNow();
    }),
    updateStatuses: jest.fn(async (updates) => {
      calls.push('status');

      return {
        results: updates.map((update) => {
          const variant = variants.find((item) => item.id === update.id);

          if (!variant) {
            throw new Error(`no variant ${update.id}`);
          }

          const cowed = shared.has(variant.id);

          if (cowed) {
            const cloneId = id('clone');
            const oldId = variant.id;
            const toClone = (rule: PricingRuleDto) =>
              rule.scopeType === 'variants'
                ? {
                    ...rule,
                    scopeTargetIds:
                      rule.scopeTargetIds?.map((target) =>
                        target === oldId ? cloneId : target
                      ) ?? null,
                  }
                : rule;
            rules = {
              basePriceRules: rules.basePriceRules.map(toClone),
              membershipPriceRules: rules.membershipPriceRules.map(toClone),
            };
            variant.id = cloneId;
          }

          variant.active = update.status === 'active';

          return { originalId: update.id, variantId: variant.id, cowed };
        }),
      };
    }),
    replaceRules: jest.fn(async (dto) => {
      calls.push('prices');
      sent.rules.push(structuredClone(dto));
      rules = toResponse(dto);

      return structuredClone(rules);
    }),
    saveMatchings: jest.fn(async (items, newStocks) => {
      calls.push('matching');
      sent.matchings.push(structuredClone(items));

      if (newStocks) {
        sent.newStocks.push(structuredClone(newStocks));
      }

      const activeIds = new Set(active.map((variant) => variant.id));

      if (
        items.some(
          (item) => item.expectNotLive && activeIds.has(item.variantId)
        )
      ) {
        throw refuse('이미 판매 중인 옵션이 있어요', 'VARIANT_ALREADY_LIVE');
      }

      const changed = items.flatMap((item) => {
        const { variantId, links, expectedLinks, expectedPolicy } = item;
        const stored = matchings.get(variantId)?.links ?? [];
        const { stockPolicy } = readMatching(variantId);
        const isPolicyFree =
          !expectedPolicy ||
          [item.policy, expectedPolicy].some((seen) =>
            isStoredPolicy(seen, stockPolicy)
          );
        const wanted = links.flatMap(({ skuId, quantity = 1 }) =>
          skuId ? [{ skuId, quantity }] : []
        );
        const isFree = [wanted, expectedLinks ?? stored].some(
          (seen) => toLinksKey(seen) === toLinksKey(stored)
        );

        return isFree && isPolicyFree
          ? []
          : [
              {
                variantId,
                links: structuredClone(stored),
                policy: stockPolicy,
              },
            ];
      });

      if (changed.length > 0) {
        throw refuse('바뀐 옵션이 있어요', 'VARIANT_LINKS_CHANGED', changed);
      }

      items.forEach((item) => {
        const before = readMatching(item.variantId).stockPolicy;
        const policy = writeServerPolicy(before, item.policy);

        if (item.links.length === 0 && !matchings.has(item.variantId)) {
          policies.set(item.variantId, policy);

          return;
        }

        matchings.set(item.variantId, {
          links: item.links.map((link) => {
            if (link.newSku) {
              created.push(link.newSku.name);
            }

            return {
              skuId: link.skuId ?? id('sku'),
              ...(link.newSku && { skuName: link.newSku.name }),
              quantity: link.quantity ?? 1,
            };
          }),
          policy,
        });
      });

      const data = items.map((item) => readMatching(item.variantId));

      if (!newStocks || !supportsNewStocks) {
        return { data };
      }

      const made = newStocks.filter(({ newSku }) => stocks.has(newSku.id));

      if (made.length > 0 && made.length < newStocks.length) {
        throw refuse('일부만 있어요', 'SKU_ID_TAKEN');
      }

      return {
        data,
        createdStocks: newStocks.map(({ variantId, newSku }) => {
          const stock = stocks.get(newSku.id) ?? {
            variantId,
            skuId: newSku.id,
            skuName: newSku.name,
            skuCode: `P${stocks.size + 1}`,
          };

          if (!stocks.has(newSku.id)) {
            created.push(newSku.name);
            stocks.set(newSku.id, stock);
          }

          return stock;
        }),
      };
    }),
    createDraft: jest.fn(async () => {
      calls.push('draft');
      isEditable = true;
      draftCount += 1;
      name = sold?.version.name ?? name;
      variants.forEach((variant) => shared.add(variant.id));
    }),
    readExtras: jest.fn(async () => ({
      addons: [],
      discount: null,
      requiresMembership: false,
    })),
    claimDraft: jest.fn(async () => {
      calls.push('claim');
    }),
    removeDraft: jest.fn(async () => {
      calls.push('remove');
    }),
    adoptDraft: jest.fn(async () => {
      calls.push('findDraft');

      return draftCount === 1;
    }),
    findTakenNames: jest.fn(async (_names) => {
      calls.push('findTakenNames');

      return [];
    }),
    readMatchings: jest.fn(async (variantIds) => {
      calls.push('readMatchings');

      return variantIds.map(readMatching);
    }),
  };

  return {
    api,
    calls,
    sent,
    created,
    dropNewStocks: () => {
      supportsNewStocks = false;
    },
    shared,
    groups: () => groups,
    matchings,
    variants: () => variants,
    rules: () => rules,
    setRules: (next: ReplacePricingRulesDto) => {
      rules = toResponse(next);
    },
    sell: () => {
      isEditable = false;
      active = structuredClone(variants);
      sold = {
        version: { ...readVersionNow(), status: 'active' },
        rules: structuredClone(rules),
        matchings: null,
      };

      return sold;
    },
    publish: (held: HeldStockChangeDto[] = []) => {
      const before = [new Map(matchings), new Map(policies)] as const;
      const twinIds = new Map(active.map((twin) => [toKey(twin), twin.id]));

      variants.forEach((variant) => {
        const twinId = twinIds.get(toKey(variant)) ?? '';
        const twin = matchings.get(twinId);
        const twinPolicy = policies.get(twinId);

        if (twinPolicy && !policies.has(variant.id)) {
          policies.set(variant.id, twinPolicy);
        }

        if (twin && !matchings.has(variant.id)) {
          matchings.set(variant.id, {
            links: structuredClone(twin.links),
            policy: policies.get(variant.id) ?? twin.policy,
          });
        }
      });
      const changed = held.filter(({ variantId, expected }) => {
        const now = readMatching(variantId);
        const links = now.matching?.links ?? [];
        const seen = Object.entries(expected.policy ?? {});

        return (
          (expected.links &&
            toLinksKey(expected.links) !== toLinksKey(links)) ||
          seen.some(
            ([key, value]) =>
              Object.entries(now.stockPolicy).find(
                ([name]) => name === key
              )?.[1] !== value
          )
        );
      });

      if (changed.length > 0) {
        matchings.clear();
        policies.clear();
        before[0].forEach((value, id) => matchings.set(id, value));
        before[1].forEach((value, id) => policies.set(id, value));

        throw Object.assign(
          refuse('바뀐 옵션이 있어요', 'HELD_STOCK_CHANGED'),
          {
            response: {
              code: 'HELD_STOCK_CHANGED',
              message: '바뀐 옵션이 있어요',
              errors: changed.map(({ variantId }) => ({ variantId })),
            },
          }
        );
      }

      sent.held.push(structuredClone(held));
      held.forEach(({ variantId, links, policy = {} }) => {
        const before = readMatching(variantId).stockPolicy;
        const matching = matchings.get(variantId);

        if (links) {
          matchings.set(variantId, {
            links: structuredClone(links),
            policy: writeServerPolicy(before, {
              preStockSellable: before.preStockSellable,
              alwaysSellableZeroStock: before.alwaysSellableZeroStock,
              ...policy,
            }),
          });
        } else if (matching) {
          matchings.set(variantId, {
            ...matching,
            policy: writeServerPolicy(before, policy),
          });
        } else {
          policies.set(variantId, writeServerPolicy(before, policy));
        }
      });

      isEditable = false;
      isLive = true;
      active = structuredClone(variants);
    },
    isLive: () => isLive,
    sold: () => {
      if (!sold) {
        throw new Error('nothing is on sale');
      }

      return sold;
    },
    draftCount: () => draftCount,
    policyOf: (variantId: string) => readMatching(variantId).stockPolicy,
    load: () => ({
      version: readVersionNow(),
      rules: structuredClone(rules),
      matchings: variants.map((variant) => readMatching(variant.id)),
    }),
  };
}

type Server = ReturnType<typeof createServer>;

async function apply(editor: ReturnType<typeof openEditor>, server: Server) {
  const plan = await editor.saver.planHeldStock();

  if (plan.refused.length > 0) {
    return plan.refused;
  }

  server.publish(plan.changes);
  editor.saver.settleHeldStock();

  return plan.refused;
}

function choose(
  editor: ReturnType<typeof openEditor>,
  refused: OptionConflict[],
  choice: HeldChoice
) {
  editor.saver.chooseHeldStock(
    new Map(refused.map(({ item }) => [item.variantId, choice]))
  );
}

type PricingRuleDto = PricingRulesResponseDto['basePriceRules'][number];

function openLive(server: Server) {
  server.sell();
  const active = server.load();
  active.version.status = 'active';

  return openEditor(server, [], { ...active, live: active });
}

async function openReadyLive(server: Server) {
  const editor = openLive(server);
  editor.saver.requireDraft();
  await editor.saver.save();

  return editor;
}

function reopenDraft(server: Server, live: LoadedVersion) {
  const draft = server.load();

  return openEditor(server, [], {
    ...draft,
    matchings: inheritMatchings(draft, live) ?? [],
    live,
  });
}

function openEditor(
  server: Server,
  denied: SaveStep[] = [],
  loaded: LoadedEditor = server.load()
) {
  const { groups } = toProductOptionsFormValues(loaded.version);
  const table = readTablePrices(
    loaded.rules ?? { basePriceRules: [], membershipPriceRules: [] },
    loaded.version.variants.map((variant) => variant.id)
  );
  const matchings = new Map(
    loaded.matchings?.map((item) => [item.variantId, item])
  );
  const rows = carryRows([], groups).map((row): EditorRow => {
    const variant = loaded.version.variants.find(
      (item) =>
        item.optionValues
          .map((value) => `existing-${value.id}`)
          .sort()
          .join('.') === (row.key === 'single' ? '' : row.key)
    );
    const matching = variant && matchings.get(variant.id);
    const policy = matching?.stockPolicy ?? DEFAULT_POLICY;
    const link = matching?.matching?.links?.[0];
    const price =
      table.editable && variant ? table.prices.get(variant.id) : undefined;

    return {
      ...row,
      variantId: variant?.id ?? null,
      price: price?.price ?? null,
      membershipPrice: price?.membershipPrice ?? null,
      sku: link ? { id: link.skuId, name: link.skuId } : null,
      quantityPerSale: link?.quantity ?? 1,
      ...readSale(policy),
      active: variant?.status !== 'inactive',
    };
  });

  let form: EditorForm = { basics: { name: '젤' }, groups, rows };
  let gone: RowState['gone'] = new Map();
  let access: StepAccess = 'allowed';
  let viewOnly: ViewOnly | null = null;
  const saver = createEditorSaver({
    masterId: 'm-1',
    api: server.api,
    loaded,
    getForm: () => form,
    updateForm: (update) => {
      form = update(form);
    },
    markGone: () => {
      const sent = gone;

      return () => {
        gone = forgetGone(gone, sent);
      };
    },
    accessOf: (step) => (denied.includes(step) ? 'denied' : access),
    getViewOnly: () => viewOnly,
  });

  async function saveAll() {
    let isUnfinished = true;

    while (isUnfinished) {
      isUnfinished = await saver.save();
    }
  }

  return {
    saver: { ...saver, save: saveAll },
    form: () => form,
    setAccess: (next: StepAccess) => {
      access = next;
    },
    setViewOnly: (next: ViewOnly) => {
      viewOnly = next;
    },
    edit: (update: (current: EditorForm) => EditorForm) => {
      form = update(form);
    },
    editOptions: (change: (options: Options) => Options) => {
      const next = change({ groups: form.groups, rows: form.rows, gone });
      form = { ...form, groups: next.groups, rows: next.rows };
      gone = next.gone;

      return next;
    },
    editRow: (index: number, patch: Partial<EditorRow>) => {
      form = {
        ...form,
        rows: form.rows.map((row, at) =>
          at === index ? { ...row, ...patch } : row
        ),
      };
    },
    addValue: (displayName: string) => {
      form = withValue(form, displayName);
    },
  };
}

function loseResponse<Args extends unknown[], Result>(
  mock: jest.MockInstance<Promise<Result>, Args>
) {
  const commit = mock.getMockImplementation();

  mock.mockImplementationOnce(async (...args) => {
    await commit?.(...args);
    throw new Error('timeout');
  });
}

function duringResponse<Args extends unknown[], Result>(
  mock: jest.MockInstance<Promise<Result>, Args>,
  edit: () => void
) {
  const commit = mock.getMockImplementation();

  if (!commit) {
    throw new Error('no implementation');
  }

  mock.mockImplementationOnce(async (...args) => {
    const response = await commit(...args);
    edit();

    return response;
  });
}

const ALWAYS_SELLABLE: StockPolicyDto = {
  ...DEFAULT_POLICY,
  preStockSellable: false,
  alwaysSellableZeroStock: true,
};

function createSharedServer() {
  const server = createServer();
  const [{ id }] = server.variants();
  server.shared.add(id);
  server.matchings.set(id, { links: [], policy: ALWAYS_SELLABLE });
  server.setRules({
    basePriceRules: [
      {
        order: 1,
        layer: 'base_price',
        scopeType: 'variants',
        scopeTargetIds: [id],
        operationType: 'override',
        operationValue: 1000,
      },
    ],
    membershipPriceRules: [],
  });

  return server;
}

function withValue(form: EditorForm, displayName: string): EditorForm {
  const groups = form.groups.map((group, index) =>
    index === 0
      ? {
          ...group,
          values: [
            ...group.values,
            {
              clientId: `new-${displayName}`,
              id: null,
              displayName,
              sortOrder: group.values.length + 1,
              imageFileId: null,
            },
          ],
        }
      : group
  );

  return { ...form, groups, rows: carryRows(form.rows, groups) };
}

describe('createEditorSaver', () => {
  it('바뀐 것이 없으면 아무것도 보내지 않는다', async () => {
    const server = createServer();
    const editor = openEditor(server);

    await editor.saver.save();

    expect(server.calls).toEqual([]);
  });

  it('옵션, 판매 안 함, 가격, 매칭 순서로 보내고 새 옵션에도 값이 들어간다', async () => {
    const server = createServer();
    const editor = openEditor(server);
    editor.addValue('그린');
    editor.editRow(2, {
      price: 1800,
      active: false,
      sku: { id: 'sku-green', name: '그린' },
    });

    await editor.saver.save();

    const green = server.variants()[2];
    const [row] = editor.form().rows.slice(2);

    expect(server.calls).toEqual(['options', 'status', 'prices', 'matching']);
    expect(green.active).toBe(false);
    expect(row).toMatchObject({
      key: 'new-그린',
      variantId: green.id,
      price: 1800,
    });
    expect(editor.form().groups[0].values[2]).toMatchObject({
      clientId: 'new-그린',
      id: green.valueIds[0],
    });
    expect(server.sent.matchings).toEqual([
      [
        {
          variantId: green.id,
          masterId: 'm-1',
          links: [{ skuId: 'sku-green', quantity: 1 }],
          policy: expect.objectContaining({ preStockSellable: true }),
          expectNotLive: true,
          expectedLinks: [],
          expectedPolicy: NEW_POLICY,
        },
      ],
    ]);

    await editor.saver.save();
    expect(server.calls).toHaveLength(4);
  });

  it('옵션 종류를 더해 옵션 id 가 모두 바뀌면 가격과 매칭을 새 id 로 보낸다', async () => {
    const server = createServer([]);
    const editor = openEditor(server);
    editor.editRow(0, { price: 1000 });
    await editor.saver.save();

    editor.edit((form) => {
      const groups = [
        {
          clientId: 'new-size',
          id: null,
          displayName: '사이즈',
          sortOrder: 1,
          values: ['S', 'M'].map((displayName, index) => ({
            clientId: `new-${displayName}`,
            id: null,
            displayName,
            sortOrder: index + 1,
            imageFileId: null,
          })),
        },
      ];

      return { ...form, groups, rows: carryRows(form.rows, groups) };
    });
    await editor.saver.save();

    const ids = server.variants().map((variant) => variant.id);

    expect(editor.form().rows.map((row) => row.variantId)).toEqual(ids);
    expect(server.rules().basePriceRules).toEqual([
      expect.objectContaining({
        operationValue: 1000,
        scopeTargetIds: ids,
      }),
    ]);
  });

  it('가격이 실패하면 매칭을 보내지 않고, 다시 하면 가격부터 보낸다', async () => {
    const server = createServer();
    const editor = openEditor(server);
    const queue = createSaveQueue(editor.saver.save);
    server.api.replaceRules.mockRejectedValueOnce(new Error('fail'));
    editor.addValue('그린');
    editor.editRow(0, { price: 1000, sku: { id: 'sku-1', name: '레드' } });

    queue.schedule();
    await expect(queue.flush()).rejects.toThrow('fail');

    expect(queue.getState()).toBe('error');
    expect(server.calls).toEqual(['options']);
    expect(editor.form().rows[0]).toMatchObject({
      price: 1000,
      sku: { id: 'sku-1' },
    });

    await queue.flush();

    expect(queue.getState()).toBe('saved');
    expect(server.calls).toEqual(['options', 'prices', 'matching']);
  });

  it('응답이 끊긴 옵션 저장은 다시 읽고 이어 가서 같은 값을 두 번 넣지 않는다', async () => {
    const server = createServer();
    const editor = openEditor(server);
    const update = server.api.updateVersion.getMockImplementation();
    server.api.updateVersion.mockImplementationOnce(async (dto) => {
      await update?.(dto);
      throw new Error('timeout');
    });
    editor.addValue('그린');

    await expect(editor.saver.save()).rejects.toThrow('timeout');
    await editor.saver.save();

    expect(server.calls.slice(0, 3)).toEqual(['options', 'read', 'readRules']);
    expect(server.calls).not.toContain('status');
    expect(server.groups()[0].values.map((value) => value.displayName)).toEqual(
      ['레드', '블루', '그린']
    );
    expect(server.sent.version).toHaveLength(1);
    expect(editor.form().rows[2].variantId).toBe(server.variants()[2].id);
  });

  it('응답이 끊긴 가격과 매칭은 원래 값으로 되돌려도 다시 보낸다', async () => {
    const server = createServer();
    const editor = openEditor(server);
    const replace = server.api.replaceRules.getMockImplementation();
    const match = server.api.saveMatchings.getMockImplementation();
    server.api.replaceRules.mockImplementationOnce(async (dto) => {
      await replace?.(dto);
      throw new Error('timeout');
    });
    editor.editRow(0, { price: 1000 });
    await expect(editor.saver.save()).rejects.toThrow('timeout');
    editor.editRow(0, { price: null });
    await editor.saver.save();
    expect(server.rules().basePriceRules).toEqual([]);

    server.api.saveMatchings.mockImplementationOnce(async (items) => {
      await match?.(items);
      throw new Error('timeout');
    });
    editor.editRow(0, { sku: { id: 'sku-1', name: '레드' } });
    await expect(editor.saver.save()).rejects.toThrow('timeout');
    editor.editRow(0, { sku: null });
    await editor.saver.save();

    expect(server.matchings.get(server.variants()[0].id)?.links).toEqual([]);
  });

  it('저장 중에 고친 이름과 가격을 응답이 덮지 않는다', async () => {
    const server = createServer();
    const editor = openEditor(server);
    const update = server.api.updateVersion.getMockImplementation();
    server.api.updateVersion.mockImplementationOnce(async (dto) => {
      const response = await update?.(dto);

      editor.edit((form) => ({
        ...form,
        basics: { name: '새 이름' },
        groups: form.groups.map((group) => ({
          ...group,
          values: group.values.map((value) =>
            value.clientId === 'new-그린'
              ? { ...value, displayName: '초록' }
              : value
          ),
        })),
      }));
      editor.editRow(2, { price: 3000 });

      if (!response) {
        throw new Error('no response');
      }

      return response;
    });
    editor.addValue('그린');
    await editor.saver.save();

    const green = server.variants()[2];

    expect(editor.form().basics.name).toBe('새 이름');
    expect(editor.form().groups[0].values[2]).toMatchObject({
      id: green.valueIds[0],
      displayName: '초록',
    });
    expect(editor.form().rows[2]).toMatchObject({
      variantId: green.id,
      price: 3000,
    });

    await editor.saver.save();

    expect(server.sent.version[1]).toMatchObject({ name: '새 이름' });
    expect(server.groups()[0].values).toHaveLength(3);
    expect(server.groups()[0].values[2].displayName).toBe('초록');
    expect(server.rules().basePriceRules[0]).toMatchObject({
      operationValue: 3000,
      scopeTargetIds: [green.id],
    });
  });

  it('저장 중에 지운 새 값은 다음 저장에서 서버에서도 지운다', async () => {
    const server = createServer();
    const editor = openEditor(server);
    const before = editor.form();
    const update = server.api.updateVersion.getMockImplementation();
    server.api.updateVersion.mockImplementationOnce(async (dto) => {
      const response = await update?.(dto);
      editor.edit(() => before);

      if (!response) {
        throw new Error('no response');
      }

      return response;
    });
    editor.addValue('그린');

    await editor.saver.save();
    await editor.saver.save();

    expect(server.groups()[0].values.map((value) => value.displayName)).toEqual(
      ['레드', '블루']
    );
  });

  it('지운 것이 저장된 뒤 되돌린 옵션 값은 다시 만든다', async () => {
    const server = createServer();
    const editor = openEditor(server);
    const before = editor.form();
    editor.edit((form) => {
      const groups = form.groups.map((group) => ({
        ...group,
        values: group.values.slice(0, 1),
      }));

      return { ...form, groups, rows: carryRows(form.rows, groups) };
    });
    await editor.saver.save();
    editor.edit(() => before);
    await editor.saver.save();

    expect(server.groups()[0].values.map((value) => value.displayName)).toEqual(
      ['레드', '블루']
    );
    expect(editor.form().rows[1].variantId).toBe(server.variants()[1].id);
  });

  it.each([
    ['저장된 뒤', false],
    ['저장되는 사이', true],
  ])(
    '옵션 값을 지운 것이 %s 되돌려도 원래 판매 방식을 지킨다',
    async (_, early) => {
      const server = createServer();
      const link = { skuId: 'sku-2', quantity: 1 };
      server.matchings.set(server.variants()[1].id, {
        links: [link],
        policy: ALWAYS_SELLABLE,
      });
      const editor = openEditor(server);
      const before = editor.form();

      if (early) {
        duringResponse(server.api.updateVersion, () =>
          editor.edit(() => before)
        );
      }

      editor.edit((form) => {
        const groups = form.groups.map((group) => ({
          ...group,
          values: group.values.slice(0, 1),
        }));

        return { ...form, groups, rows: carryRows(form.rows, groups) };
      });
      await editor.saver.save();

      if (!early) {
        editor.edit(() => before);
      }

      await editor.saver.save();

      expect(server.matchings.get(server.variants()[1].id)).toEqual({
        links: [link],
        policy: expect.objectContaining({
          preStockSellable: false,
          alwaysSellableZeroStock: true,
        }),
      });
    }
  );

  describe('재고를 연결한 상품에 옵션 종류를 더하면', () => {
    const LINK = { skuId: 'sku-1', quantity: 2 };

    function openLinked() {
      const server = createServer([]);
      server.matchings.set(server.variants()[0].id, {
        links: [LINK],
        policy: ALWAYS_SELLABLE,
      });

      return { server, editor: openEditor(server) };
    }

    function addKind(options: Options, name: string) {
      const added = addGroup(options);
      const { clientId } = added.groups[added.groups.length - 1];

      return addValues(renameGroup(added, clientId, name), clientId, ['S']);
    }

    function removeLast(options: Options) {
      return removeGroup(
        options,
        options.groups[options.groups.length - 1].clientId
      );
    }

    function matchingOfFirst(server: Server) {
      return server.matchings.get(server.variants()[0].id);
    }

    it.each([
      ['받은', false],
      ['응답이 끊긴', true],
    ])(
      '저장을 %s 뒤 지워도 옛 재고 연결과 판매 방식이 돌아오지 않는다',
      async (_, lost) => {
        const { server, editor } = openLinked();
        editor.editOptions((options) => addKind(options, '크기'));

        if (lost) {
          loseResponse(server.api.updateVersion);
          await expect(editor.saver.save()).rejects.toThrow('timeout');
        }

        await editor.saver.save();
        editor.editOptions(removeLast);
        await editor.saver.save();

        expect(editor.form().rows[0].sku).toBeNull();
        expect(matchingOfFirst(server)?.links ?? []).toEqual([]);
        expect(
          matchingOfFirst(server)?.policy.alwaysSellableZeroStock ?? false
        ).toBe(false);
      }
    );

    it('저장되지 않은 종류를 지우면 그 사이 다른 저장이 있어도 연결을 지킨다', async () => {
      const { server, editor } = openLinked();
      editor.editOptions((options) => addKind(options, ''));
      editor.edit((form) => ({ ...form, basics: { name: '새 이름' } }));
      await editor.saver.save();
      editor.editOptions(removeLast);
      await editor.saver.save();

      expect(server.sent.matchings).toEqual([]);
      expect(editor.form().rows[0].sku?.id).toBe('sku-1');
    });

    it('옵션을 저장하는 동안 더했다가 지운 종류도 연결을 끊지 않는다', async () => {
      const server = createServer();
      const [{ id }] = server.variants();
      server.matchings.set(id, { links: [LINK], policy: ALWAYS_SELLABLE });
      const editor = openEditor(server);
      duringResponse(server.api.updateVersion, () =>
        editor.editOptions((options) => addKind(options, ''))
      );
      editor.addValue('그린');
      await editor.saver.save();
      await editor.saver.save();
      editor.editOptions(removeLast);
      await editor.saver.save();

      expect(server.matchings.get(id)?.links).toEqual([LINK]);
    });

    it('저장하는 동안 되돌린 값은 그 뒤 더했다가 지운 종류 때문에 연결을 잃지 않는다', async () => {
      const server = createServer();
      server
        .variants()
        .forEach(({ id }) =>
          server.matchings.set(id, { links: [LINK], policy: ALWAYS_SELLABLE })
        );
      const editor = openEditor(server);
      const before = editor.editOptions((options) => options);
      const [group] = before.groups;
      const after = editor.editOptions((options) =>
        removeValue(options, group.clientId, group.values[1].clientId)
      );
      duringResponse(server.api.updateVersion, () => {
        editor.editOptions((options) => {
          const undone = undoStructure(options, before, after);

          if ('reason' in undone) {
            throw new Error(undone.reason);
          }

          return undone;
        });
        editor.editOptions((options) => addKind(options, ''));
      });
      await editor.saver.save();
      editor.editOptions(removeLast);
      await editor.saver.save();

      expect(editor.form().rows.map((row) => row.sku?.id)).toEqual([
        'sku-1',
        'sku-1',
      ]);
      expect(
        server.sent.matchings.flat().filter((item) => item.links.length === 0)
      ).toEqual([]);
      expect(server.matchings.get(server.variants()[1].id)).toMatchObject({
        links: [LINK],
        policy: { alwaysSellableZeroStock: true },
      });
    });

    it('저장된 종류 지우기를 되돌리면 연결과 판매 방식이 돌아온다', async () => {
      const { server, editor } = openLinked();
      const before = editor.editOptions((options) => addKind(options, '크기'));
      await editor.saver.save();
      editor.editRow(0, {
        sku: { id: 'sku-1', name: '' },
        saleMode: 'soldOut',
      });
      await editor.saver.save();
      const latest = editor.editOptions((options) => options);
      const after = editor.editOptions(removeLast);
      await editor.saver.save();
      editor.editOptions((options) => {
        const undone = undoStructure(options, latest, after);

        if ('reason' in undone) {
          throw new Error(undone.reason);
        }

        return undone;
      });
      await editor.saver.save();

      expect(before.rows).toHaveLength(1);
      expect(matchingOfFirst(server)).toMatchObject({
        links: [{ skuId: 'sku-1' }],
        policy: { availabilityOverride: 'manual_out_of_stock' },
      });
    });
  });

  it.each([
    ['상품명만 저장할 때', false],
    ['보낸 옵션이 서버에 닿지 않았을 때', true],
  ])(
    '%s 지운 값과 이름이 같은 새 값이 지운 값의 번호를 받지 않는다',
    async (_, sent) => {
      const server = createServer();
      const old = server.groups()[0].values[1].id;
      const link = { skuId: 'sku-2', quantity: 1 };
      server.matchings.set(server.variants()[1].id, {
        links: [link],
        policy: DEFAULT_POLICY,
      });
      const editor = openEditor(server);
      const replaced = editor.editOptions((options) => {
        const [group] = options.groups;
        const removed = removeValue(
          options,
          group.clientId,
          group.values[1].clientId
        );

        return addValues(removed, group.clientId, ['블루']);
      });

      if (sent) {
        server.api.updateVersion.mockRejectedValueOnce(new Error('offline'));
        await expect(editor.saver.save()).rejects.toThrow('offline');
        await editor.saver.save();

        expect(server.groups()[0].values.map(({ id }) => id)).not.toContain(
          old
        );

        return;
      }

      editor.editOptions(addGroup);
      editor.edit((form) => ({ ...form, basics: { name: '새 이름' } }));
      await editor.saver.save();

      expect(replaced.rows[1].sku).toBeNull();
      expect(editor.form().groups[0].values[1].id).toBeNull();
      expect(server.matchings.get(server.variants()[1].id)?.links).toEqual([
        link,
      ]);
    }
  );

  it('판매 안 함으로 옵션이 복제되면 새 id 로 바꾸고 재고 연결도 다시 보낸다', async () => {
    const server = createServer();
    const [red] = server.variants();
    const originalId = red.id;
    server.shared.add(originalId);
    server.matchings.set(originalId, {
      links: [{ skuId: 'sku-1', quantity: 2 }],
      policy: DEFAULT_POLICY,
    });
    server.setRules({
      basePriceRules: [
        {
          order: 1,
          layer: 'base_price',
          scopeType: 'variants',
          scopeTargetIds: [originalId],
          operationType: 'override',
          operationValue: 1000,
        },
      ],
      membershipPriceRules: [],
    });
    const editor = openEditor(server);
    editor.editRow(0, { active: false });

    await editor.saver.save();

    const cloneId = server.variants()[0].id;

    expect(cloneId).not.toBe(originalId);
    expect(editor.form().rows[0].variantId).toBe(cloneId);
    expect(server.calls).toEqual(['status', 'matching']);
    expect(server.sent.matchings[0]).toEqual([
      expect.objectContaining({
        variantId: cloneId,
        links: [{ skuId: 'sku-1', quantity: 2 }],
      }),
    ]);
  });

  it('판매 안 함으로 복제된 옵션은 멤버십가도 새 번호로 이어진다', async () => {
    const server = createSharedServer();
    const [{ id }] = server.variants();
    const rule = {
      order: 1,
      scopeType: 'variants' as const,
      scopeTargetIds: [id],
      operationType: 'override' as const,
    };
    server.setRules({
      basePriceRules: [{ ...rule, layer: 'base_price', operationValue: 1000 }],
      membershipPriceRules: [
        { ...rule, layer: 'membership_price', operationValue: 900 },
      ],
    });
    const editor = openEditor(server);
    editor.editRow(0, { active: false });

    await editor.saver.save();

    const [clone] = server.variants();
    expect(clone.id).not.toBe(id);
    expect(server.rules().membershipPriceRules).toMatchObject([
      { scopeTargetIds: [clone.id], operationValue: 900 },
    ]);
    expect(server.sent.rules).toEqual([]);
  });

  it('표에서 고칠 수 없는 가격 규칙은 옵션이 바뀌어도 건드리지 않는다', async () => {
    const server = createServer();
    server.setRules({
      basePriceRules: [
        {
          order: 1,
          layer: 'base_price',
          scopeType: 'all_variants',
          operationType: 'offset',
          operationValue: 1000,
        },
      ],
      membershipPriceRules: [],
    });
    const editor = openEditor(server);
    editor.addValue('그린');
    editor.editRow(0, { price: 5000 });

    await editor.saver.save();

    expect(server.api.replaceRules).not.toHaveBeenCalled();
  });

  it('권한이 없는 단계는 보내지 않고, 남은 내용이 있다고 알린다', async () => {
    const server = createServer();
    const editor = openEditor(server, ['prices', 'matching']);
    editor.edit((form) => ({ ...form, basics: { name: '새 이름' } }));
    editor.editRow(0, { price: 1000, sku: { id: 'sku-1', name: '레드' } });

    await editor.saver.save();

    expect(server.calls).toEqual(['options']);
    expect(editor.saver.getHeld()).toEqual(['denied']);

    editor.editRow(0, { price: null, sku: null });
    expect(editor.saver.getHeld()).toEqual([]);
  });

  it.each<[string, SaveStep, (editor: ReturnType<typeof openEditor>) => void]>([
    ['가격', 'prices', (editor) => editor.editRow(0, { price: 1000 })],
    [
      '재고',
      'matching',
      (editor) => editor.editRow(0, { discontinuing: true }),
    ],
    ['옵션', 'prices', (editor) => editor.addValue('그린')],
    ['옵션', 'matching', (editor) => editor.addValue('그린')],
  ])(
    '권한이 없어 보내지 않은 %s 는 %s 권한이 돌아와도 실제로 보낼 때까지 저장하지 못한 내용으로 남는다',
    async (_name, step, edit) => {
      const server = createServer();
      const denied: SaveStep[] = [step];
      const editor = openEditor(server, denied);
      editor.edit((form) => ({ ...form, basics: { name: '새 이름' } }));
      edit(editor);
      await editor.saver.save();
      expect(server.calls).toEqual(['options']);
      expect(server.sent.version).toEqual([{ name: '새 이름' }]);
      expect(editor.saver.getHeld()[0]).toBe('denied');

      denied.pop();
      expect(editor.saver.getHeld()[0]).toBe('denied');

      await editor.saver.save();
      expect(server.calls.length).toBeGreaterThan(1);
      expect(editor.saver.getHeld()).toEqual([]);
    }
  );

  it('가격 권한이 없어도 옵션 사진과 이름은 저장한다', async () => {
    const server = createServer();
    const editor = openEditor(server, ['prices']);
    editor.edit((form) => ({
      ...form,
      groups: form.groups.map((group) => ({
        ...group,
        values: group.values.map((value) => ({
          ...value,
          imageFileId: 'photo-1',
        })),
      })),
    }));

    await editor.saver.save();

    expect(server.sent.version).toHaveLength(1);
  });

  it.each([
    ['version', { basics: { name: '새 이름' } }],
    ['version', { rows: { active: false } }],
    ['prices', { rows: { price: 1000 } }],
    ['matching', { rows: { discontinuing: true } }],
  ] as const)(
    '판매 중 상품에서 %s 권한 없이 바꾼 내용은 저장됐다고 하지 않는다(%j)',
    async (step, change) => {
      const server = createServer();
      server.sell();
      const active = server.load();
      const editor = openEditor(server, [step], { ...active, live: active });
      expect(editor.saver.getHeld()).toEqual([]);

      if ('basics' in change) {
        editor.edit((form) => ({ ...form, basics: change.basics }));
      } else {
        editor.editRow(0, change.rows);
      }

      await editor.saver.save();

      expect(editor.saver.getHeld()).toEqual(['denied']);
    }
  );

  it('매칭은 100줄씩 차례로 보내고, 실패하면 남은 묶음부터 다시 보낸다', async () => {
    const names = Array.from({ length: 250 }, (_, index) => `옵션 ${index}`);
    const server = createServer(names);
    const editor = openEditor(server);
    const match = server.api.saveMatchings.getMockImplementation();
    editor.edit((form) => ({
      ...form,
      rows: form.rows.map((row) => ({ ...row, discontinuing: true })),
    }));

    if (match) {
      server.api.saveMatchings
        .mockImplementationOnce(match)
        .mockRejectedValueOnce(new Error('fail'));
    }

    await expect(editor.saver.save()).rejects.toThrow('fail');
    await editor.saver.save();

    expect(server.sent.matchings.map((items) => items.length)).toEqual([
      100, 100, 50,
    ]);
  });

  it('연결을 지울 때 서버가 판매 방식을 남겨 두면 한 번 더 보내 맞춘다', async () => {
    const server = createServer();
    const [{ id }] = server.variants();
    server.matchings.set(id, {
      links: [{ skuId: 'sku-1', quantity: 1 }],
      policy: DEFAULT_POLICY,
    });
    const editor = openEditor(server);
    server.api.saveMatchings.mockImplementationOnce(async () => {
      server.matchings.set(id, { links: [], policy: DEFAULT_POLICY });

      return {
        data: [
          {
            variantId: id,
            exists: true,
            matching: null,
            stockPolicy: DEFAULT_POLICY,
            projection: null,
          },
        ],
      };
    });
    editor.editRow(0, { sku: null, saleMode: 'stock' });

    await editor.saver.save();

    expect(server.api.saveMatchings).toHaveBeenCalledTimes(2);
    expect(server.policyOf(id).preStockSellable).toBe(false);
  });

  it('이름이 빈 옵션이 있으면 옵션만 미루고 나머지는 저장한다', async () => {
    const server = createServer();
    const editor = openEditor(server);
    editor.editRow(0, { price: 1000 });
    editor.addValue('');

    await editor.saver.save();

    expect(server.calls).toEqual(['prices']);
    expect(editor.saver.getHeld()).toEqual(['options']);

    editor.edit((form) => ({
      ...form,
      groups: form.groups.map((group) => ({
        ...group,
        values: group.values.map((value) =>
          value.id ? value : { ...value, displayName: '그린' }
        ),
      })),
    }));
    await editor.saver.save();

    expect(server.calls).toContain('options');
    expect(editor.saver.getHeld()).toEqual([]);
  });

  it('판매 안 함 응답이 끊긴 뒤 가격을 지우면 서버 가격도 지운다', async () => {
    const server = createSharedServer();
    const editor = openEditor(server);
    loseResponse(server.api.updateStatuses);
    editor.editRow(0, { active: false });
    await expect(editor.saver.save()).rejects.toThrow('timeout');

    editor.editRow(0, { price: null });
    await editor.saver.save();

    expect(server.rules().basePriceRules).toEqual([]);
    expect(editor.form().rows[0].variantId).toBe(server.variants()[0].id);
    expect(server.api.updateStatuses).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])(
    '옵션이 복제돼도 원래 판매 방식을 지킨다 (응답 끊김: %s)',
    async (lost) => {
      const server = createSharedServer();
      const editor = openEditor(server);
      editor.editRow(0, { active: false });

      if (lost) {
        loseResponse(server.api.updateStatuses);
        await expect(editor.saver.save()).rejects.toThrow('timeout');
      }

      await editor.saver.save();

      const cloneId = server.variants()[0].id;

      expect(cloneId).toMatch(/^clone/);
      expect(server.policyOf(cloneId)).toEqual(ALWAYS_SELLABLE);
    }
  );

  it('복제된 옵션의 매칭 저장이 실패해도 원래 판매 방식으로 다시 보낸다', async () => {
    const server = createSharedServer();
    const editor = openEditor(server);
    editor.editRow(0, { active: false });
    server.api.saveMatchings.mockRejectedValueOnce(new Error('fail'));

    await expect(editor.saver.save()).rejects.toThrow('fail');
    await editor.saver.save();

    expect(server.policyOf(server.variants()[0].id)).toEqual(ALWAYS_SELLABLE);
  });

  it('판매 안 함이 거절되면 가격과 매칭을 보내지 않고 다시 하면 이어 간다', async () => {
    const server = createServer();
    const editor = openEditor(server);
    server.api.updateStatuses.mockRejectedValueOnce(new Error('fail'));
    editor.editRow(0, { active: false, price: 1000, saleMode: 'stock' });

    await expect(editor.saver.save()).rejects.toThrow('fail');
    expect(server.calls).toEqual([]);

    await editor.saver.save();
    expect(server.calls).toEqual([
      'read',
      'readRules',
      'status',
      'prices',
      'matching',
    ]);
  });

  it('옵션 응답이 끊긴 뒤 이름을 바꾸면 만들어진 옵션의 이름만 고친다', async () => {
    const server = createServer();
    const editor = openEditor(server);
    loseResponse(server.api.updateVersion);
    editor.addValue('그린');
    await expect(editor.saver.save()).rejects.toThrow('timeout');
    const greenId = server.variants()[2].id;

    editor.edit((form) => ({
      ...form,
      groups: form.groups.map((group) => ({
        ...group,
        values: group.values.map((value) =>
          value.clientId === 'new-그린'
            ? { ...value, displayName: '초록' }
            : value
        ),
      })),
    }));
    await editor.saver.save();

    expect(server.variants()[2].id).toBe(greenId);
    expect(editor.form().rows[2].variantId).toBe(greenId);
    expect(server.sent.version[1].optionDiff).toEqual({
      modifyDisplay: [
        expect.objectContaining({
          values: [expect.objectContaining({ displayName: '초록' })],
        }),
      ],
    });
  });

  describe('끊긴 저장이 다시 읽은 뒤에야 끝나면', () => {
    async function openLate() {
      const server = createServer();
      const editor = openEditor(server);
      const commit = server.api.updateVersion.getMockImplementation();
      let late: UpdateMasterVersionDto = {};
      server.api.updateVersion.mockImplementationOnce(async (dto) => {
        late = dto;
        throw new Error('timeout');
      });
      editor.addValue('그린');
      await expect(editor.saver.save()).rejects.toThrow('timeout');
      server.api.updateVersion.mockImplementationOnce(async (dto) => {
        await commit?.(late);

        return commit ? commit(dto) : Promise.reject(new Error('no server'));
      });

      return { server, editor };
    }

    it('같은 옵션을 다시 보낸 요청이 거절되고 저장을 멈춘다', async () => {
      const { server, editor } = await openLate();
      editor.editRow(2, { price: 3000 });

      await expect(editor.saver.save()).rejects.toThrow();

      expect(server.variants()).toHaveLength(3);
      expect(server.api.updateVersion).toHaveBeenCalledTimes(2);
      expect(editor.saver.getBlock()).toBe('optionsChanged');
      expect(editor.form().rows[2]).toMatchObject({
        variantId: null,
        price: 3000,
      });
      expect(server.sent.rules).toEqual([]);
    });

    it('옵션을 도로 지웠으면 늦게 들어온 옵션을 내 것으로 치지 않고 멈춘다', async () => {
      const { server, editor } = await openLate();
      editor.edit((form) => {
        const groups = form.groups.map((group) => ({
          ...group,
          values: group.values.filter(({ id }) => id),
        }));

        return {
          basics: { name: '새 이름' },
          groups,
          rows: carryRows(form.rows, groups),
        };
      });

      await expect(editor.saver.save()).rejects.toThrow();

      expect(editor.saver.getBlock()).toBe('optionsChanged');
      expect(server.sent.version.at(-1)).toEqual({ name: '새 이름' });
      expect(server.variants()).toHaveLength(3);
    });
  });

  describe('다시 읽은 가격 규칙이 바뀌었으면', () => {
    const rule = (
      operationType: 'override' | 'scale',
      operationValue: number
    ) => ({
      order: 1,
      layer: 'base_price' as const,
      scopeType: 'all_variants' as const,
      operationType,
      operationValue,
    });
    const COMPLEX = {
      basePriceRules: [
        rule('override', 2000),
        { ...rule('scale', 100), order: 2 },
      ],
      membershipPriceRules: [],
    };
    const TABLE = {
      basePriceRules: [rule('override', 2000)],
      membershipPriceRules: [],
    };

    async function openAfterChange(
      before: ReplacePricingRulesDto,
      after: ReplacePricingRulesDto,
      type: (editor: ReturnType<typeof openEditor>) => void = () => undefined
    ) {
      const server = createServer();
      server.setRules(before);
      const editor = openEditor(server);
      server.api.updateVersion.mockRejectedValueOnce(new Error('timeout'));
      editor.edit((form) => ({ ...form, basics: { name: '새 이름' } }));
      type(editor);
      await expect(editor.saver.save()).rejects.toThrow('timeout');
      server.setRules(after);
      await editor.saver.save();

      return { server, editor };
    }

    const pricesOf = (editor: ReturnType<typeof openEditor>) =>
      editor.form().rows.map((row) => row.price);

    it('표로 못 고치는 규칙이 되면 쓴 판매가를 저장했다고 하지 않는다', async () => {
      const { server, editor } = await openAfterChange(
        { ...TABLE, basePriceRules: [rule('override', 1000)] },
        COMPLEX,
        ({ editRow }) => editRow(0, { price: 1500 })
      );

      expect(editor.saver.getHeld()).toEqual(['prices']);
      expect(pricesOf(editor)).toEqual([1500, null]);
      expect(server.sent.rules).toEqual([]);
    });

    it('지운 판매가도 저장했다고 하지 않고, 다시 표로 고치는 규칙이 되면 지운 채로 저장한다', async () => {
      const { server, editor } = await openAfterChange(
        { ...TABLE, basePriceRules: [rule('override', 1000)] },
        COMPLEX,
        ({ editRow }) => editRow(0, { price: null })
      );

      expect(editor.saver.getHeld()).toEqual(['prices']);
      expect(server.sent.rules).toEqual([]);

      server.setRules(TABLE);
      server.api.updateVersion.mockRejectedValueOnce(new Error('timeout'));
      editor.edit((form) => ({ ...form, basics: { name: '또 새 이름' } }));
      await expect(editor.saver.save()).rejects.toThrow('timeout');
      await editor.saver.save();

      expect(pricesOf(editor)).toEqual([null, 2000]);
      expect(editor.saver.getHeld()).toEqual([]);
      expect(server.sent.rules).toHaveLength(1);
    });

    it('판매가 응답이 끊긴 뒤 표로 못 고치는 규칙이 되어도 그 판매가를 저장했다고 하지 않는다', async () => {
      const server = createServer();
      server.setRules({ ...TABLE, basePriceRules: [rule('override', 1000)] });
      const editor = openEditor(server);
      editor.editRow(0, { price: null });
      server.api.replaceRules.mockRejectedValueOnce(new Error('timeout'));
      await expect(editor.saver.save()).rejects.toThrow('timeout');

      server.setRules(COMPLEX);
      server.api.updateVersion.mockRejectedValueOnce(new Error('timeout'));
      editor.edit((form) => ({ ...form, basics: { name: '새 이름' } }));
      await expect(editor.saver.save()).rejects.toThrow('timeout');
      await editor.saver.save();

      expect(editor.saver.getHeld()).toEqual(['prices']);
    });

    describe('새로 넣은 옵션에서', () => {
      async function openNew(
        price: number | null,
        failsOnce: boolean
      ): Promise<ReturnType<typeof openEditor>> {
        const server = createServer();
        server.setRules({ ...TABLE, basePriceRules: [rule('override', 1000)] });
        const editor = openEditor(server);
        loseResponse(server.api.updateVersion);
        editor.editOptions((options) => {
          const added = addGroup(options);
          const { clientId } = added.groups[added.groups.length - 1];

          return addValues(added, clientId, ['S']);
        });
        editor.editOptions(({ groups, ...rest }) => ({
          ...rest,
          groups: groups.map((group) =>
            group.id ? group : { ...group, displayName: '크기' }
          ),
        }));
        editor.editRow(1, { price });
        editor.editRow(0, { price });
        await expect(editor.saver.save()).rejects.toThrow('timeout');
        server.setRules(COMPLEX);

        if (failsOnce) {
          server.api.readRules.mockRejectedValueOnce(new Error('no rules'));
          await expect(editor.saver.save()).rejects.toThrow('no rules');
        }

        await editor.saver.save();

        return editor;
      }

      it.each([false, true])(
        '물려받은 판매가를 지운 것도 저장하지 못했다고 한다 (가격을 한 번 못 읽음: %s)',
        async (failsOnce) => {
          const editor = await openNew(null, failsOnce);

          expect(editor.saver.getHeld()).toEqual(['prices']);
          expect(pricesOf(editor)[0]).toBe(0);
        }
      );
    });

    it('판매가가 없던 새 옵션은 저장하지 못한 것으로 보지 않는다', async () => {
      const { editor } = await openAfterChange(
        { ...TABLE, basePriceRules: [rule('override', 1000)] },
        COMPLEX,
        ({ addValue }) => addValue('그린')
      );

      expect(pricesOf(editor)).toEqual([null, null, null]);
      expect(editor.saver.getHeld()).toEqual([]);
    });

    it('쓴 판매가가 없으면 저장하지 못한 것이 없다', async () => {
      const { server, editor } = await openAfterChange(
        { ...TABLE, basePriceRules: [rule('override', 1000)] },
        COMPLEX
      );

      expect(editor.saver.getHeld()).toEqual([]);
      expect(server.sent.rules).toEqual([]);
    });

    it.each([
      ['표로 못 고치던 규칙', COMPLEX],
      ['다른 판매가', { ...TABLE, basePriceRules: [rule('override', 1000)] }],
    ])(
      '%s 에서 표로 고치는 판매가가 되면 고치지 않은 칸은 그 값을 따른다',
      async (_name, before) => {
        const { server, editor } = await openAfterChange(before, TABLE);

        expect(pricesOf(editor)).toEqual([2000, 2000]);
        expect(server.sent.rules).toEqual([]);
        expect(server.rules().basePriceRules).toHaveLength(1);
      }
    );
  });

  it('판매가와 이름의 응답이 모두 끊긴 뒤 되돌린 판매가는 다시 읽어도 되돌린 값으로 저장한다', async () => {
    const server = createServer();
    const editor = openEditor(server);
    editor.editRow(0, { price: 1000 });
    await editor.saver.save();

    loseResponse(server.api.replaceRules);
    editor.editRow(0, { price: 3000 });
    await expect(editor.saver.save()).rejects.toThrow('timeout');

    server.api.updateVersion.mockRejectedValueOnce(new Error('timeout'));
    editor.editRow(0, { price: 1000 });
    editor.edit((form) => ({ ...form, basics: { name: '새 이름' } }));
    await expect(editor.saver.save()).rejects.toThrow('timeout');
    await editor.saver.save();

    expect(editor.form().rows[0].price).toBe(1000);
    expect(server.rules().basePriceRules).toEqual([
      expect.objectContaining({ operationValue: 1000 }),
    ]);
  });

  describe('고른 재고를 연결했다고 하는 것은', () => {
    function openPicked() {
      const server = createServer();
      const editor = openEditor(server);
      const [red, blue] = editor.form().rows;
      const picks = new Map([
        [red.key, 'sku-red'],
        [blue.key, 'sku-blue'],
      ]);
      editor.editRow(0, { sku: { id: 'sku-red', name: '레드' } });
      editor.editRow(1, { sku: { id: 'sku-blue', name: '블루' } });

      return {
        server,
        editor,
        isLinked: () => editor.saver.arePicksLinked(picks),
      };
    }

    it('그 줄의 연결 저장이 받아들여진 뒤뿐이다', async () => {
      const { server, editor, isLinked } = openPicked();
      server.api.saveMatchings.mockRejectedValueOnce(new Error('fail'));

      expect(isLinked()).toBe(false);
      await expect(editor.saver.save()).rejects.toThrow('fail');
      expect(isLinked()).toBe(false);

      await editor.saver.save();
      expect(isLinked()).toBe(true);
    });

    it('두 줄의 재고를 서로 바꿨으면 아니다', async () => {
      const { editor, isLinked } = openPicked();
      const [red, blue] = editor.form().rows;
      editor.editRow(0, { sku: blue.sku });
      editor.editRow(1, { sku: red.sku });
      await editor.saver.save();

      expect(isLinked()).toBe(false);
    });

    it('저장한 뒤 그 줄의 재고를 바꿨으면 아니다', async () => {
      const { editor, isLinked } = openPicked();
      await editor.saver.save();
      editor.editRow(0, { sku: null });

      expect(isLinked()).toBe(false);
    });

    it('내 저장은 거절됐고 다른 곳에서 같은 재고를 연결한 것이면 아니다', async () => {
      const { server, editor, isLinked } = openPicked();
      const [{ id }] = server.variants();
      server.matchings.set(id, {
        links: [{ skuId: 'sku-red', quantity: 1 }],
        policy: DEFAULT_POLICY,
      });
      server.api.saveMatchings.mockImplementationOnce(async () => {
        throw refuse('바뀐 옵션이 있어요', 'VARIANT_LINKS_CHANGED', [
          { variantId: id },
        ]);
      });
      await editor.saver.save();

      expect(editor.saver.getHeld()).toEqual([]);
      expect(isLinked()).toBe(false);
    });
  });

  it('이름이 겹친다는 거절이면 다시 읽거나 보내지 않고 멈춘다', async () => {
    const server = createServer();
    const editor = openEditor(server);
    server.api.updateVersion.mockImplementation(async () => {
      throw refuse('이미 있는 옵션 이름이에요', 'OPTION_NAME_TAKEN');
    });
    editor.addValue('그린');

    await expect(editor.saver.save()).rejects.toThrow(
      '이미 있는 옵션 이름이에요'
    );
    expect(server.api.updateVersion).toHaveBeenCalledTimes(1);
    expect(server.api.readVersion).not.toHaveBeenCalled();
    expect(editor.saver.getBlock()).toBe('optionsChanged');
  });

  describe('다른 탭에서 옵션을 바꿨으면', () => {
    const COLOR = 'grp-1';
    const addingYellow = {
      optionDiff: {
        addValues: [
          {
            optionGroupId: COLOR,
            values: [{ displayName: '옐로', sortOrder: 3 }],
          },
        ],
      },
    };

    function openTabs() {
      const server = createServer();
      const editor = openEditor(server);
      const commit = server.api.updateVersion.getMockImplementation();
      const inOtherTab = async (dto: UpdateMasterVersionDto) => {
        await commit?.(dto);
        server.sent.version.pop();
      };

      return { server, editor, inOtherTab };
    }

    const namesIn = ({ groups }: Server) =>
      groups().flatMap((group) =>
        group.values.map((value) => value.displayName)
      );

    async function expectStopped(
      {
        server,
        editor,
      }: Pick<ReturnType<typeof openTabs>, 'server' | 'editor'>,
      names: string[]
    ) {
      const before = editor.form();
      const calls = server.calls.length;

      expect(editor.saver.getBlock()).toBe('optionsChanged');
      await expect(editor.saver.save()).rejects.toThrow();
      expect(server.calls).toHaveLength(calls);
      expect(namesIn(server)).toEqual(names);
      expect(
        server.sent.version.every(
          ({ optionDiff }) => !optionDiff?.removeValues && !optionDiff?.remove
        )
      ).toBe(true);
      expect(editor.form()).toEqual(before);
    }

    it('두 탭이 서로 다른 값을 넣어도 다른 탭의 값을 지우지 않는다', async () => {
      const { server, editor, inOtherTab } = openTabs();
      await inOtherTab(addingYellow);
      editor.addValue('그린');
      editor.editRow(2, { price: 3000 });

      await expect(editor.saver.save()).rejects.toThrow();

      await expectStopped({ server, editor }, ['레드', '블루', '옐로', '그린']);
      expect(server.sent.rules).toEqual([]);
      expect(editor.form().rows[2].price).toBe(3000);
    });

    it('두 탭이 같은 이름을 넣어도 다른 탭의 값을 지우지 않는다', async () => {
      const { server, editor, inOtherTab } = openTabs();
      await inOtherTab(addingYellow);
      editor.addValue('옐로');
      editor.addValue('그린');

      await expect(editor.saver.save()).rejects.toThrow();

      await expectStopped({ server, editor }, ['레드', '블루', '옐로']);
    });

    it('상품명만 저장해도 다른 탭이 넣은 값을 지우지 않는다', async () => {
      const { server, editor, inOtherTab } = openTabs();
      await inOtherTab(addingYellow);
      editor.edit((form) => ({ ...form, basics: { name: '새 이름' } }));

      await expect(editor.saver.save()).rejects.toThrow();

      await expectStopped({ server, editor }, ['레드', '블루', '옐로']);
    });

    it.each([true, false])(
      '내 응답이 끊겼고 그사이 다른 탭도 값을 넣었으면 멈춘다 (내 저장이 들어감: %s)',
      async (isStored) => {
        const { server, editor, inOtherTab } = openTabs();
        editor.addValue('그린');

        if (isStored) {
          loseResponse(server.api.updateVersion);
        } else {
          server.api.updateVersion.mockRejectedValueOnce(new Error('timeout'));
        }

        await expect(editor.saver.save()).rejects.toThrow('timeout');
        await inOtherTab(addingYellow);

        await expect(editor.saver.save()).rejects.toThrow();

        await expectStopped(
          { server, editor },
          isStored ? ['레드', '블루', '그린', '옐로'] : ['레드', '블루', '옐로']
        );
      }
    );

    it('다른 탭이 이름을 바꿨으면 옛 이름으로 되돌리지 않는다', async () => {
      const { server, editor, inOtherTab } = openTabs();
      const [{ id }] = server.groups()[0].values;
      await inOtherTab({
        optionDiff: {
          modifyDisplay: [
            {
              optionGroupId: COLOR,
              values: [{ optionValueId: id, displayName: '와인' }],
            },
          ],
        },
      });
      editor.addValue('그린');

      await expect(editor.saver.save()).rejects.toThrow();

      await expectStopped({ server, editor }, ['와인', '블루', '그린']);
    });

    it.each([true, false])(
      '다른 탭이 같은 이름으로 다시 만든 값의 번호를 원래 줄이 받지 않는다 (내 응답이 끊김: %s)',
      async (isLost) => {
        const { server, editor, inOtherTab } = openTabs();
        const [{ id }] = server.groups()[0].values;
        editor.editRow(0, { price: 1000 });

        if (isLost) {
          loseResponse(server.api.updateVersion);
          editor.addValue('그린');
          await expect(editor.saver.save()).rejects.toThrow('timeout');
        } else {
          editor.edit((form) => ({ ...form, basics: { name: '새 이름' } }));
        }

        await inOtherTab({
          optionDiff: {
            removeValues: [{ optionGroupId: COLOR, optionValueIds: [id] }],
          },
        });
        await inOtherTab({
          optionDiff: {
            addValues: [
              {
                optionGroupId: COLOR,
                values: [{ displayName: '레드', sortOrder: 1 }],
              },
            ],
          },
        });

        await expect(editor.saver.save()).rejects.toThrow();

        await expectStopped(
          { server, editor },
          isLost ? ['블루', '그린', '레드'] : ['블루', '레드']
        );
        expect(editor.form().groups[0].values[0].id).toBe(id);
        expect(server.sent.rules).toEqual([]);
      }
    );

    it('다시 읽은 옵션은 가격을 읽지 못해도 내 것으로 정하고, 그 뒤 같은 이름으로 다시 만든 옵션은 받지 않는다', async () => {
      const { server, editor, inOtherTab } = openTabs();
      loseResponse(server.api.updateVersion);
      editor.addValue('그린');
      await expect(editor.saver.save()).rejects.toThrow('timeout');

      const [, , { id }] = server.groups()[0].values;
      server.api.readRules.mockRejectedValueOnce(new Error('no rules'));
      await expect(editor.saver.save()).rejects.toThrow('no rules');

      expect(editor.saver.getHeld()).toEqual(['unconfirmed']);
      expect(server.api.updateVersion).toHaveBeenCalledTimes(1);

      await inOtherTab({
        optionDiff: {
          removeValues: [{ optionGroupId: COLOR, optionValueIds: [id] }],
        },
      });
      await inOtherTab({
        optionDiff: {
          addValues: [
            {
              optionGroupId: COLOR,
              values: [{ displayName: '그린', sortOrder: 3 }],
            },
          ],
        },
      });

      await expect(editor.saver.save()).rejects.toThrow();

      await expectStopped({ server, editor }, ['레드', '블루', '그린']);
    });

    it('다른 탭이 순서만 바꿨어도 멈춘다', async () => {
      const { server, editor, inOtherTab } = openTabs();
      const [{ id }] = server.groups()[0].values;
      await inOtherTab({
        optionDiff: {
          modifyDisplay: [
            {
              optionGroupId: COLOR,
              values: [{ optionValueId: id, sortOrder: 9 }],
            },
          ],
        },
      });
      editor.edit((form) => ({ ...form, basics: { name: '새 이름' } }));

      await expect(editor.saver.save()).rejects.toThrow();

      await expectStopped({ server, editor }, ['레드', '블루']);
    });

    it('다른 탭이 지운 값을 다시 만들지 않는다', async () => {
      const { server, editor, inOtherTab } = openTabs();
      const [{ id }] = server.groups()[0].values;
      await inOtherTab({
        optionDiff: {
          removeValues: [{ optionGroupId: COLOR, optionValueIds: [id] }],
        },
      });
      editor.edit((form) => ({ ...form, basics: { name: '새 이름' } }));

      await expect(editor.saver.save()).rejects.toThrow();

      await expectStopped({ server, editor }, ['블루']);
    });
  });

  it.each([true, false])(
    '응답이 끊긴 옵션 저장은 다시 읽고 이어 저장한다 (들어감: %s)',
    async (isStored) => {
      const server = createServer();
      const editor = openEditor(server);
      editor.addValue('그린');
      editor.editRow(2, { price: 3000 });

      if (isStored) {
        loseResponse(server.api.updateVersion);
      } else {
        server.api.updateVersion.mockRejectedValueOnce(new Error('timeout'));
      }

      await expect(editor.saver.save()).rejects.toThrow('timeout');
      await editor.saver.save();

      expect(server.variants()).toHaveLength(3);
      expect(server.api.updateVersion).toHaveBeenCalledTimes(isStored ? 1 : 2);
      expect(server.rules().basePriceRules).toHaveLength(1);
      expect(editor.saver.getBlock()).toBeNull();
      expect(editor.saver.getHeld()).toEqual([]);
    }
  );

  it('응답이 끊겨도 이미 저장된 상품 정보는 다시 보내지 않는다', async () => {
    const server = createServer();
    const editor = openEditor(server);
    loseResponse(server.api.updateVersion);
    editor.edit((form) => ({ ...form, basics: { name: '새 이름' } }));

    await expect(editor.saver.save()).rejects.toThrow('timeout');
    await editor.saver.save();

    expect(server.api.updateVersion).toHaveBeenCalledTimes(1);
  });

  it('되돌리기로 옛 번호가 돌아와도 보낼 것이 없는 저장에서 다시 맞춘다', async () => {
    const server = createServer();
    const editor = openEditor(server);
    editor.addValue('그린');
    const before = editor.form();
    await editor.saver.save();
    const { groups, rows } = editor.form();
    editor.edit(() => before);

    await editor.saver.save();

    expect(server.sent.version).toHaveLength(1);
    expect(editor.form()).toMatchObject({ groups, rows });
  });

  it.each(['updateStatuses', 'replaceRules', 'saveMatchings'] as const)(
    '%s 응답을 기다리는 동안 고친 값은 남고 다음 저장에서 보낸다',
    async (request) => {
      const server = createSharedServer();
      const editor = openEditor(server);
      const late: Partial<EditorRow> = {
        active: true,
        price: 3000,
        saleMode: 'stock',
      };

      if (request === 'updateStatuses') {
        duringResponse(server.api.updateStatuses, () =>
          editor.editRow(0, late)
        );
      } else if (request === 'replaceRules') {
        duringResponse(server.api.replaceRules, () => editor.editRow(0, late));
      } else {
        duringResponse(server.api.saveMatchings, () => editor.editRow(0, late));
      }

      editor.editRow(0, { active: false, price: 2000, discontinuing: true });
      await editor.saver.save();

      expect(editor.form().rows[0]).toMatchObject(late);
      expect(server.rules().basePriceRules[0].operationValue).toBe(2000);

      await editor.saver.save();

      const [variant] = server.variants();

      expect(variant.active).toBe(true);
      expect(server.rules().basePriceRules[0]).toMatchObject({
        operationValue: 3000,
        scopeTargetIds: [variant.id],
      });
      expect(server.policyOf(variant.id)).toMatchObject({
        preStockSellable: false,
        alwaysSellableZeroStock: false,
        discontinuing: true,
      });
    }
  );

  it('권한을 확인하지 못한 동안은 보내지 않고 남은 일로 두었다가 확인되면 보낸다', async () => {
    const server = createServer();
    const editor = openEditor(server);
    editor.setAccess('unknown');
    expect(editor.saver.getHeld()).toEqual([]);

    editor.editRow(0, { price: 1000 });
    await editor.saver.save();
    expect(server.calls).toEqual([]);
    expect(editor.saver.getHeld()).toEqual(['permission']);

    editor.setAccess('allowed');
    await editor.saver.save();
    expect(server.calls).toEqual(['prices']);
    expect(editor.saver.getHeld()).toEqual([]);
  });

  it.each(['unknown', 'denied'] as const)(
    '매칭 묶음 사이에 권한이 %s 가 되면 다음 묶음을 보내지 않는다',
    async (access) => {
      const names = Array.from({ length: 150 }, (_, index) => `옵션 ${index}`);
      const server = createServer(names);
      const editor = openEditor(server);
      editor.edit((form) => ({
        ...form,
        rows: form.rows.map((row) => ({ ...row, discontinuing: true })),
      }));
      duringResponse(server.api.saveMatchings, () => editor.setAccess(access));

      await editor.saver.save();

      expect(server.sent.matchings).toHaveLength(1);
      expect(editor.saver.getHeld()).toEqual([
        access === 'unknown' ? 'permission' : 'denied',
      ]);

      editor.setAccess('allowed');
      await editor.saver.save();

      expect(server.sent.matchings.map((items) => items.length)).toEqual([
        100, 50,
      ]);
      expect(editor.saver.getHeld()).toEqual([]);
    }
  );

  it('옵션을 저장하는 동안 권한을 모르게 되면 판매 안 함부터 멈춘다', async () => {
    const server = createServer();
    const editor = openEditor(server);
    editor.addValue('그린');
    editor.editRow(0, { active: false, price: 1000, saleMode: 'stock' });
    duringResponse(server.api.updateVersion, () => editor.setAccess('unknown'));

    await editor.saver.save();
    expect(server.calls).toEqual(['options']);
    expect(editor.saver.getHeld()).toEqual(['permission']);

    editor.setAccess('allowed');
    await editor.saver.save();
    expect(server.calls).toEqual(['options', 'status', 'prices', 'matching']);
  });

  it.each(['updateVersion', 'replaceRules', 'saveMatchings'] as const)(
    '%s 응답이 끊긴 뒤 되돌려도 확인하기 전에는 저장된 것으로 보지 않는다',
    async (request) => {
      const server = createServer();
      const editor = openEditor(server);
      const before = editor.form();

      if (request === 'updateVersion') {
        loseResponse(server.api.updateVersion);
        editor.edit((form) => ({ ...form, basics: { name: '새 이름' } }));
      } else if (request === 'replaceRules') {
        loseResponse(server.api.replaceRules);
        editor.editRow(0, { price: 1000 });
      } else {
        loseResponse(server.api.saveMatchings);
        editor.editRow(0, { discontinuing: true });
      }

      await expect(editor.saver.save()).rejects.toThrow('timeout');
      editor.edit(() => before);

      for (const access of ['unknown', 'denied'] as const) {
        editor.setAccess(access);
        await editor.saver.save();
        expect(editor.saver.getHeld()).toContain('unconfirmed');
      }

      editor.setAccess('allowed');
      await editor.saver.save();

      expect(editor.saver.getHeld()).toEqual([]);
      expect(server.load().version.name).toBe('젤');
      expect(server.rules().basePriceRules).toEqual([]);
      expect(server.policyOf(server.variants()[0].id).discontinuing).not.toBe(
        true
      );
    }
  );
});

describe('작성자가 없는 드래프트', () => {
  function openOwnerless(
    server: Server,
    overrides: Partial<MasterVersionDetailDto> = {}
  ) {
    const loaded = server.load();

    return openEditor(server, [], {
      ...loaded,
      version: { ...loaded.version, draftOwnerId: null, ...overrides },
    });
  }

  it('처음 고칠 때 한 번만 내 드래프트로 만들고, 연 내용 그대로인지 본 뒤 저장한다', async () => {
    const server = createServer();
    const editor = openOwnerless(server);

    await editor.saver.save();
    expect(server.calls).toEqual([]);

    editor.editRow(0, { price: 1000 });
    await editor.saver.save();
    editor.editRow(0, { price: 2000 });
    await editor.saver.save();

    expect(server.calls).toEqual([
      'claim',
      'readOpened',
      'readRules',
      'readMatchings',
      'prices',
      'prices',
    ]);
  });

  it('따로 저장하는 칸을 고칠 때는 고친 값이 없어도 내 드래프트로 만든다', async () => {
    const server = createServer();
    const editor = openOwnerless(server);
    editor.saver.requireDraft();
    expect(editor.saver.isReady()).toBe(false);

    await editor.saver.save();

    expect(server.calls).toEqual([
      'claim',
      'readOpened',
      'readRules',
      'readMatchings',
    ]);
    expect(editor.saver.isReady()).toBe(true);
  });

  it('다른 직원이 먼저 고치기 시작했으면 아무것도 보내지 않고 멈춘다', async () => {
    const server = createServer();
    const editor = openOwnerless(server);
    server.api.claimDraft.mockRejectedValue(
      refuse('이어받았어요', 'DRAFT_OWNER_CHANGED')
    );
    editor.editRow(0, { price: 1000 });

    await expect(editor.saver.save()).rejects.toThrow();

    expect(server.calls).toEqual([]);
    expect(editor.saver.getBlock()).toBe('takenOver');
  });

  it('일괄 등록이 관리하는 드래프트는 가져오지 않는다', async () => {
    const server = createServer();
    const editor = openOwnerless(server, { bulkSessionId: 'bulk-1' });
    editor.editRow(0, { price: 1000 });

    await editor.saver.save();

    expect(server.calls).toEqual(['prices']);
  });
});

describe('처음 고칠 때 연 내용을 다시 읽어 견준다', () => {
  type Opened = LoadedEditor & { version: MasterVersionDetailDto };
  type Open = (
    server: Server,
    change?: (loaded: LoadedEditor) => LoadedEditor,
    denied?: SaveStep[]
  ) => ReturnType<typeof openEditor>;

  const price = (value: number): ReplacePricingRulesDto => ({
    basePriceRules: [
      {
        order: 1,
        layer: 'base_price',
        scopeType: 'all_variants',
        operationType: 'override',
        operationValue: value,
      },
    ],
    membershipPriceRules: [],
  });
  const linkAs = (server: Server, skuId: string, policy = DEFAULT_POLICY) =>
    server
      .variants()
      .forEach(({ id }) =>
        server.matchings.set(id, { links: [{ skuId, quantity: 1 }], policy })
      );

  function createStocked() {
    const server = createServer();
    linkAs(server, 'sku-1');

    return server;
  }

  const openDraft: Open = (server, change = (loaded) => loaded, denied) => {
    const loaded: Opened = server.load();

    return openEditor(
      server,
      denied,
      change({ ...loaded, version: { ...loaded.version, draftOwnerId: null } })
    );
  };
  const openSold: Open = (server, change = (loaded) => loaded, denied) => {
    server.sell();
    const loaded = server.load();
    const active = change({
      ...loaded,
      version: { ...loaded.version, status: 'active' },
    });

    return openEditor(server, denied, { ...active, live: active });
  };
  const OPENS: [string, Open][] = [
    ['작성자가 없는 드래프트', openDraft],
    ['판매 중인 상품', openSold],
  ];
  const written = ({ calls }: Server) =>
    calls.filter((call) =>
      ['options', 'status', 'prices', 'matching'].includes(call)
    );

  describe.each(OPENS)('%s', (name, open) => {
    const isSold = name === '판매 중인 상품';

    it.each<[string, () => Server, (loaded: LoadedEditor) => LoadedEditor]>([
      ['재고를 연결한 상품', createStocked, (loaded) => loaded],
      [
        '저장된 판매 방식이 없는 상품',
        () => createServer(),
        (loaded) => loaded,
      ],
      [
        '읽을 때마다 순서와 시각이 달라지는 상품',
        createStocked,
        (loaded) => ({
          ...loaded,
          version: {
            ...loaded.version,
            updatedAt: '2026-01-01',
            variants: [...loaded.version.variants].reverse(),
          },
          matchings: [...(loaded.matchings ?? [])].reverse(),
        }),
      ],
      [
        '가격을 볼 수 없는 상품',
        createStocked,
        (loaded) => ({ ...loaded, rules: null }),
      ],
      [
        '재고 연결을 볼 수 없는 상품',
        createStocked,
        (loaded) => ({ ...loaded, matchings: null }),
      ],
    ])(
      '%s: 바뀐 것이 없으면 고친 값을 그대로 저장한다',
      async (_, create, change) => {
        const server = create();
        const editor = open(server, change);
        editor.edit((form) => ({ ...form, basics: { name: '내 이름' } }));
        editor.editRow(0, { price: 1000 });

        await editor.saver.save();

        expect(editor.saver.getContentChange()).toBeNull();
        expect(editor.saver.getHeld()).toEqual([]);
        expect(editor.form().rows[0].price).toBe(1000);
        expect(server.sent.version).toEqual([{ name: '내 이름' }]);
        expect(server.sent.rules).toHaveLength(
          editor.saver.getRules() === null ? 0 : 1
        );
      }
    );

    it.each<[string, (server: Server, sold: LoadedVersion | null) => void]>([
      ['재고 연결', (server) => linkAs(server, 'sku-2')],
      ['판매 방식', (server) => linkAs(server, 'sku-1', ALWAYS_SELLABLE)],
      [
        '가격',
        (server, sold) => {
          server.setRules(price(7000));

          if (sold) {
            sold.rules = server.rules();
          }
        },
      ],
      [
        '옵션 이름',
        (server, sold) => {
          const { optionGroups } = sold?.version ?? {
            optionGroups: server.groups(),
          };
          optionGroups[0].values[0].displayName = '남의 이름';
        },
      ],
    ])(
      '그 사이 %s 바뀌었으면 아무것도 보내지 않고, 고친 값은 화면에 둔다',
      async (_, change) => {
        const server = createStocked();
        const editor = open(server);
        change(server, isSold ? server.sold() : null);
        editor.editRow(0, { price: 1000, sku: { id: 'mine', name: 'mine' } });

        await expect(editor.saver.save()).rejects.toThrow();
        await expect(editor.saver.save()).rejects.toThrow();

        expect(written(server)).toEqual([]);
        expect(editor.saver.getContentChange()).toBe('edited');
        expect(editor.saver.isReady()).toBe(false);
        expect(editor.form().rows[0]).toMatchObject({
          price: 1000,
          sku: { id: 'mine' },
        });
      }
    );

    it.each(['readVersion', 'readRules', 'readMatchings'] as const)(
      '%s 가 실패하면 아무것도 쓰지 않고, 다시 하면 읽기부터 이어 한다',
      async (read) => {
        const server = createStocked();
        const editor = open(server);
        server.api[read].mockRejectedValueOnce(new Error('timeout'));
        editor.editRow(0, { price: 1000 });

        await expect(editor.saver.save()).rejects.toThrow('timeout');
        expect(written(server)).toEqual([]);
        expect(editor.saver.isReady()).toBe(false);

        await editor.saver.save();

        expect(written(server)).toEqual(['prices']);
        expect(
          server.calls.filter((call) => ['claim', 'draft'].includes(call))
        ).toHaveLength(1);
      }
    );

    it('견주기 전에는 새 재고도 만들지 않는다', async () => {
      const server = createServer();
      const editor = open(server);
      const [row] = editor.form().rows;

      const result = await editor.saver.createSkus([
        { rowKey: row.key, sku: { name: '젤', stockType: 'infinite' } },
      ]);

      expect(result.status).toBe('unchecked');
      expect(server.calls).toEqual([]);
    });

    it('상품을 고칠 권한이 없으면 가격과 재고 연결 권한이 있어도 보내지 않는다', async () => {
      const server = createStocked();
      const editor = open(server, undefined, ['version']);
      editor.editRow(0, { price: 1000, sku: { id: 'mine', name: 'mine' } });

      await editor.saver.save();

      expect(server.calls).toEqual([]);
      expect(editor.saver.getHeld()).toEqual(['denied']);
    });
  });

  describe('판매 중인 옵션에서 갈라진 드래프트의 판매 중인 쪽이 바뀌었으면', () => {
    function openCloned() {
      const server = createStocked();
      const sold = server.sell();
      const live = {
        ...server.load(),
        version: structuredClone(sold.version),
      };
      server.variants().forEach((variant) => {
        variant.id = `clone-${variant.id}`;
      });
      const draft = server.load();
      const version = { ...draft.version, id: 'ver-2', draftOwnerId: null };
      const editor = openEditor(server, [], {
        ...draft,
        version,
        matchings: inheritMatchings(draft, live),
        live: { ...live, version: { ...live.version, id: 'ver-live' } },
      });
      server.api.readVersion.mockImplementation(async (id) =>
        id === 'ver-live' ? structuredClone(sold.version) : version
      );
      server.api.readRules.mockResolvedValue(draft.rules);

      return { server, sold, live, editor };
    }

    it.each<[string, (server: Server, id: string) => void]>([
      [
        '물려받은 재고 연결',
        (server, id) =>
          server.matchings.set(id, {
            links: [{ skuId: 'sku-2', quantity: 1 }],
            policy: DEFAULT_POLICY,
          }),
      ],
      [
        '물려받은 판매 방식',
        (server, id) =>
          server.matchings.set(id, {
            links: [{ skuId: 'sku-1', quantity: 1 }],
            policy: ALWAYS_SELLABLE,
          }),
      ],
    ])('%s: 아무것도 보내지 않는다', async (_, change) => {
      const { server, live, editor } = openCloned();
      change(server, live.version.variants[0].id);
      editor.editRow(0, { price: 1000 });

      await expect(editor.saver.save()).rejects.toThrow();

      expect(written(server)).toEqual([]);
      expect(editor.saver.getContentChange()).toBe('edited');
    });

    it('다른 버전이 판매되고 있으면 아무것도 보내지 않는다', async () => {
      const { server, sold, editor } = openCloned();
      sold.version.status = 'inactive';
      editor.editRow(0, { price: 1000 });

      await expect(editor.saver.save()).rejects.toThrow();

      expect(written(server)).toEqual([]);
    });

    it('바뀐 것이 없으면 고친 값을 저장한다', async () => {
      const { server, editor } = openCloned();
      editor.editRow(0, { price: 1000 });

      await editor.saver.save();

      expect(editor.saver.getContentChange()).toBeNull();
      expect(written(server)).toEqual(['prices']);
    });
  });

  describe('견주다가 바뀐 것을 알았을 때 방금 만든 드래프트', () => {
    const changeSold = (server: Server) => {
      server.sold().version.name = '남의 이름';
    };
    const removed = (server: Server) =>
      server.calls.filter((call) => call === 'remove').length;

    it('이 화면이 만들고 아무것도 보내지 않은 것은 지운다', async () => {
      const server = createStocked();
      const editor = openSold(server);
      changeSold(server);
      editor.editRow(0, { price: 1000 });

      await expect(editor.saver.save()).rejects.toThrow();
      await expect(editor.saver.save()).rejects.toThrow();

      expect(written(server)).toEqual([]);
      expect(removed(server)).toBe(1);
      expect(editor.saver.getContentChange()).toBe('edited');
      expect(editor.saver.getDraftLeft()).toBeNull();
    });

    async function expectKept(editor: ReturnType<Open>, server: Server) {
      await expect(editor.saver.save()).rejects.toThrow();
      await expect(editor.saver.save()).rejects.toThrow();

      expect(editor.saver.getContentChange()).toBe('edited');
      expect(removed(server)).toBe(0);
      expect(editor.saver.getDraftLeft()).toBe('kept');
    }

    it.each(['readVersion', 'readRules', 'readMatchings'] as const)(
      '견주려던 %s 가 한 번 실패했으면 다시 해서 알아도 지우지 않는다',
      async (read) => {
        const server = createStocked();
        const editor = openSold(server);
        server.api[read].mockRejectedValueOnce(new Error('timeout'));
        changeSold(server);
        editor.editRow(0, { price: 1000 });
        await expect(editor.saver.save()).rejects.toThrow('timeout');

        await expectKept(editor, server);
      }
    );

    it('만들지 못했다가 다시 만든 것이면 지우지 않는다', async () => {
      const server = createStocked();
      const editor = openSold(server);
      server.api.createDraft.mockRejectedValueOnce(new Error('timeout'));
      changeSold(server);
      editor.editRow(0, { price: 1000 });
      await expect(editor.saver.save()).rejects.toThrow('timeout');
      editor.saver.requireDraft();

      await expectKept(editor, server);
      expect(server.draftCount()).toBe(1);
    });

    const afterMade = (server: Server, change: () => void) => {
      const create = server.api.createDraft.getMockImplementation();
      server.api.createDraft.mockImplementationOnce(async () => {
        await create?.();
        change();
      });
    };
    const changeMade = (
      server: Server,
      change: (version: MasterVersionDetailDto) => MasterVersionDetailDto
    ) => {
      const read = server.api.readVersion.getMockImplementation();
      server.api.readVersion.mockImplementation(async (openedId) => {
        const version = await read?.(openedId);

        if (!version) {
          throw new Error('no version');
        }

        return openedId ? version : change(version);
      });
    };

    it.each<[string, (server: Server) => void]>([
      [
        '가격',
        (server) => afterMade(server, () => server.setRules(price(7000))),
      ],
      [
        '설명',
        (server) =>
          changeMade(server, (version) => ({ ...version, description: '새' })),
      ],
      [
        '구매 제한',
        (server) =>
          changeMade(server, (version) => ({
            ...version,
            purchaseConstraint: {
              requiresMembership: false,
              lifetimeQuantityLimit: 3,
            },
          })),
      ],
      [
        '추가 상품이나 수량 할인',
        (server) =>
          server.api.readExtras.mockImplementation(async (openedId) => ({
            addons: [],
            discount: openedId
              ? null
              : {
                  id: 'discount-1',
                  enabled: true,
                  startsOn: null,
                  endsOn: null,
                  tiers: [
                    {
                      minQuantity: 2,
                      regularRateBp: 500,
                      membershipRateBp: 500,
                    },
                  ],
                  variantOverrides: [],
                },
            requiresMembership: false,
          })),
      ],
    ])(
      '만든 뒤 다른 곳에서 저장한 %s 이 있으면 지우지 않는다',
      async (_, change) => {
        const server = createStocked();
        const editor = openSold(server);
        changeSold(server);
        change(server);
        editor.editRow(0, { price: 1000 });

        await expectKept(editor, server);
      }
    );

    it.each<[string, (server: Server) => void]>([
      [
        '내용',
        (server) =>
          changeMade(server, () => {
            throw new Error('timeout');
          }),
      ],
      [
        '추가 상품이나 수량 할인',
        (server) =>
          server.api.readExtras.mockRejectedValue(new Error('timeout')),
      ],
    ])(
      '지우기 전에 다시 읽지 못한 %s 이 있으면 지우지 않는다',
      async (_, fail) => {
        const server = createStocked();
        const editor = openSold(server);
        changeSold(server);
        fail(server);
        editor.editRow(0, { price: 1000 });

        await expectKept(editor, server);
      }
    );

    it.each(['rules', 'matchings'] as const)(
      '볼 권한이 없어 견줄 수 없는 것(%s)이 있으면 지우지 않는다',
      async (hidden) => {
        const server = createStocked();
        const editor = openSold(server, (loaded) => ({
          ...loaded,
          [hidden]: null,
        }));
        changeSold(server);
        editor.edit((form) => ({ ...form, basics: { name: '내 이름' } }));

        await expectKept(editor, server);
      }
    );

    it('지우지 못했으면 남았다고 하고, 바뀐 것은 그대로 알린다', async () => {
      const server = createStocked();
      const editor = openSold(server);
      server.api.removeDraft.mockRejectedValue(new Error('timeout'));
      changeSold(server);
      editor.editRow(0, { price: 1000 });

      await expect(editor.saver.save()).rejects.toThrow();

      expect(editor.saver.getContentChange()).toBe('edited');
      expect(editor.saver.getDraftLeft()).toBe('unsure');
    });

    it('만들었다는 답을 받지 못해 찾아 쓴 드래프트는 지우지 않고 남았다고 한다', async () => {
      const server = createStocked();
      const editor = openSold(server);
      const create = server.api.createDraft.getMockImplementation();
      server.api.createDraft.mockImplementationOnce(async () => {
        await create?.();

        throw new Error('timeout');
      });
      editor.editRow(0, { price: 1000 });
      await expect(editor.saver.save()).rejects.toThrow('timeout');
      changeSold(server);
      editor.saver.requireDraft();

      await expect(editor.saver.save()).rejects.toThrow();

      expect(server.calls).toContain('findDraft');
      expect(removed(server)).toBe(0);
      expect(editor.saver.getDraftLeft()).toBe('kept');
    });

    it('열 때 있던 드래프트를 가져온 것이면 지우지 않는다', async () => {
      const server = createStocked();
      const editor = openDraft(server);
      linkAs(server, 'sku-2');
      editor.editRow(0, { price: 1000 });

      await expect(editor.saver.save()).rejects.toThrow();

      expect(editor.saver.getContentChange()).toBe('edited');
      expect(removed(server)).toBe(0);
      expect(editor.saver.getDraftLeft()).toBeNull();
    });

    it('바뀐 것이 없어 저장한 드래프트는 그 뒤에 판매 중인 상품이 바뀌거나 저장이 멈춰도 지우지 않는다', async () => {
      const server = createStocked();
      const editor = openSold(server);
      editor.editRow(0, { price: 1000 });
      await editor.saver.save();
      changeSold(server);
      server.api.replaceRules.mockRejectedValueOnce(
        refuse('다른 직원이 이어받았어요', 'DRAFT_OWNER_CHANGED')
      );
      editor.editRow(0, { price: 2000 });

      await expect(editor.saver.save()).rejects.toThrow();
      await expect(editor.saver.save()).rejects.toThrow();

      expect(removed(server)).toBe(0);
    });
  });

  it('연 버전이 더는 그 상태가 아니면 바뀐 것과 가려 알린다', async () => {
    const server = createStocked();
    const editor = openSold(server);
    server.sold().version.status = 'inactive';
    editor.editRow(0, { price: 1000 });

    await expect(editor.saver.save()).rejects.toThrow();

    expect(written(server)).toEqual([]);
    expect(editor.saver.getContentChange()).toBe('replaced');
  });
});

describe('새 재고', () => {
  function requestsOf(editor: ReturnType<typeof openEditor>, indexes = [0, 1]) {
    return indexes.map((index) => {
      const row = editor.form().rows[index];

      return {
        rowKey: row.key,
        sku: { name: `젤 [${row.label}]`, stockType: 'infinite' as const },
      };
    });
  }

  it('판매 중인 옵션을 한 번에 반영할 수 있는 수보다 많이 연결하게 되면 재고를 만들지 않는다', async () => {
    const names = Array.from({ length: 501 }, (_, index) => `옵션 ${index}`);
    const server = createServer(names);
    const editor = await openReadyLive(server);
    const all = names.map((_, index) => index);
    const { rows } = editor.form();

    expect(editor.saver.countHeld()).toBe(0);
    expect(
      editor.saver.countHeld(
        rows.map((row) => ({ ...row, discontinuing: true }))
      )
    ).toBe(501);

    expect(await editor.saver.createSkus(requestsOf(editor, all))).toEqual({
      status: 'refused',
      reason:
        '판매 중인 옵션은 재고 연결과 판매 방식을 한 번에 500개까지 바꿀 수 있어요. 500개까지만 바꿔서 반영한 뒤 나머지를 바꿔 주세요.',
    });
    expect(server.api.saveMatchings).not.toHaveBeenCalled();

    expect(
      await editor.saver.createSkus(requestsOf(editor, all.slice(0, 500)))
    ).toEqual({ status: 'created', count: 500 });
  });

  it('만들기는 재고만 만드는 요청 하나로 보내고, 연결은 다음 저장이 보낸다', async () => {
    const server = createServer();
    const editor = openEditor(server);

    expect(await editor.saver.createSkus(requestsOf(editor))).toEqual({
      status: 'created',
      count: 2,
    });
    expect(server.sent.matchings).toEqual([[]]);
    expect(server.sent.newStocks).toEqual([
      server.variants().map(({ id }, index) => ({
        variantId: id,
        newSku: {
          id: expect.stringMatching(/^[0-9a-f-]{36}$/),
          name: ['젤 [레드]', '젤 [블루]'][index],
          stockType: 'infinite',
        },
      })),
    ]);
    expect(server.matchings.size).toBe(0);
    expect(editor.form().rows.map((row) => row.sku)).toEqual([
      expect.objectContaining({ name: '젤 [레드]', code: 'P1' }),
      expect.objectContaining({ name: '젤 [블루]', code: 'P2' }),
    ]);

    await editor.saver.save();

    expect(server.sent.matchings.slice(1)).toEqual([
      editor.form().rows.map((row) =>
        expect.objectContaining({
          variantId: row.variantId,
          links: [{ skuId: row.sku?.id, quantity: 1 }],
          expectedLinks: [],
        })
      ),
    ]);

    await editor.saver.save();
    expect(server.sent.matchings).toHaveLength(2);
  });

  it('만드는 동안 다른 직원이 연결했으면 덮어쓰지 않고, 고친 값은 줄에 남긴 채 고르게 한다', async () => {
    const server = createServer();
    const editor = openEditor(server);
    const [red] = server.variants();
    await editor.saver.createSkus(requestsOf(editor));
    server.matchings.set(red.id, {
      links: [{ skuId: 'theirs', quantity: 1 }],
      policy: DEFAULT_POLICY,
    });

    await editor.saver.save();

    expect(editor.saver.getHeld()).toEqual(['links']);
    expect(server.matchings.get(red.id)?.links[0].skuId).toBe('theirs');
    expect(editor.form().rows[0].sku?.name).toBe('젤 [레드]');
  });

  it('만든 재고가 부탁한 것보다 적으면 만들었다고 하지 않고, 답에 있는 번호만 세고 넣는다', async () => {
    const server = createServer();
    const editor = openEditor(server);
    server.api.saveMatchings.mockImplementationOnce(
      async (_items, newStocks) => ({
        data: [],
        createdStocks: (newStocks ?? []).map(
          ({ variantId, newSku }, index) => ({
            variantId,
            skuId: index === 0 ? newSku.id : 'other',
            skuName: newSku.name,
            skuCode: 'P1',
          })
        ),
      })
    );

    expect(await editor.saver.createSkus(requestsOf(editor))).toEqual({
      status: 'partial',
      count: 1,
      missing: ['젤 [블루]'],
    });
    expect(editor.form().rows.map((row) => Boolean(row.sku))).toEqual([
      true,
      false,
    ]);
  });

  describe('응답이 끊기면', () => {
    async function loseCreation() {
      const server = createServer();
      const editor = openEditor(server);
      loseResponse(server.api.saveMatchings);

      expect(await editor.saver.createSkus(requestsOf(editor))).toEqual({
        status: 'unknown',
      });

      return { server, editor };
    }

    it('모르는 줄을 알려 주고, 다시 확인은 같은 번호의 같은 요청을 보내 답에 있는 재고를 넣는다', async () => {
      const { server, editor } = await loseCreation();
      const { rows } = editor.form();

      expect(editor.saver.getUnknownRows()).toEqual(
        new Set(rows.map((row) => row.key))
      );
      expect(rows.map((row) => row.sku)).toEqual([null, null]);

      expect(await editor.saver.recheckSkus()).toEqual({
        status: 'created',
        count: 2,
      });
      expect(server.sent.newStocks[1]).toEqual(server.sent.newStocks[0]);
      expect(
        new Set(server.sent.newStocks[0].map(({ newSku }) => newSku.id)).size
      ).toBe(2);
      expect(server.created).toEqual(['젤 [레드]', '젤 [블루]']);
      expect(server.api.findTakenNames).toHaveBeenCalledTimes(1);
      expect(server.api.readMatchings).not.toHaveBeenCalled();
      expect(editor.form().rows.map((row) => row.sku?.name)).toEqual(
        server.created
      );
      expect(editor.saver.getUnknownRows().size).toBe(0);
      expect(await editor.saver.recheckSkus()).toBeNull();
    });

    it('첫 요청이 저장되지 않았으면 다시 확인이 그때 만든다', async () => {
      const server = createServer();
      const editor = openEditor(server);
      server.api.saveMatchings.mockRejectedValueOnce(new Error('timeout'));

      await editor.saver.createSkus(requestsOf(editor));
      expect(server.created).toEqual([]);
      expect(await editor.saver.recheckSkus()).toEqual({
        status: 'created',
        count: 2,
      });
      expect(server.created).toEqual(['젤 [레드]', '젤 [블루]']);
    });

    it('이름이 이미 쓰인다는 답이면 그 재고를 알려 주고 모르는 상태를 끝낸다', async () => {
      const { server, editor } = await loseCreation();
      server.api.saveMatchings.mockRejectedValueOnce(
        Object.assign(new Error('taken'), {
          statusCode: 409,
          response: {
            code: 'SKU_NAME_TAKEN',
            message: '이미 같은 이름의 재고가 있어요: 젤 [레드]',
            errors: [{ name: '젤 [레드]', skuIds: ['s1'] }],
          },
        })
      );

      expect(await editor.saver.recheckSkus()).toEqual({
        status: 'taken',
        taken: [{ name: '젤 [레드]', skus: [{ id: 's1', name: '젤 [레드]' }] }],
      });
      expect(editor.saver.getUnknownRows().size).toBe(0);
      expect(editor.form().rows.map((row) => row.sku)).toEqual([null, null]);
    });

    it.each([
      [409, 'SKU_ID_TAKEN'],
      [409, 'SKU_NAME_REPEATED'],
      [400, 'SKU_DELIVERY_PROFILE_NOT_FOUND'],
    ])(
      '만들기에 대한 답 %s %s 이면 이유를 주고 모르는 상태를 끝낸다',
      async (statusCode, code) => {
        const { server, editor } = await loseCreation();
        server.api.saveMatchings.mockRejectedValueOnce({
          statusCode,
          response: { code, message: '거절' },
        });

        expect(await editor.saver.recheckSkus()).toEqual({
          status: 'refused',
          reason: '거절',
        });
        expect(editor.saver.getUnknownRows().size).toBe(0);
      }
    );

    it.each([
      [401, 'UNAUTHORIZED'],
      [403, 'FORBIDDEN'],
      [404, 'NOT_FOUND'],
      [409, 'SKU_CREATION_BUSY'],
      [429, 'TOO_MANY_REQUESTS'],
      [500, 'INTERNAL'],
      [503, 'SERVICE_UNAVAILABLE'],
    ])(
      '만들기에 대한 답이 아닌 %s %s 이면 요청과 번호를 그대로 둔다',
      async (statusCode, code) => {
        const { server, editor } = await loseCreation();
        server.api.saveMatchings.mockRejectedValueOnce({
          statusCode,
          response: { code, message: '거절' },
        });

        expect(await editor.saver.recheckSkus()).toEqual({ status: 'unknown' });
        expect(editor.saver.getUnknownRows().size).toBe(2);
        expect(await editor.saver.recheckSkus()).toEqual({
          status: 'created',
          count: 2,
        });
        expect(server.created).toHaveLength(2);
      }
    );

    it('모르는 동안 저장은 만들기를 다시 보내지 않고 나머지를 저장한다', async () => {
      const { server, editor } = await loseCreation();
      const count = server.sent.rules.length;
      editor.editRow(0, { price: 5000 });

      await editor.saver.save();

      expect(server.sent.newStocks).toHaveLength(1);
      expect(server.sent.rules).toHaveLength(count + 1);
      expect(editor.saver.getUnknownRows().size).toBe(2);
    });
  });

  it('서버가 거절하면 이유를 주고 저장은 계속된다', async () => {
    const server = createServer();
    const editor = openEditor(server);
    server.api.saveMatchings.mockRejectedValueOnce({
      statusCode: 403,
      response: { success: false, message: '권한이 없어요' },
    });

    expect(await editor.saver.createSkus(requestsOf(editor))).toEqual({
      status: 'refused',
      reason: '권한이 없어요',
    });
    expect(editor.saver.getUnknownRows().size).toBe(0);
    expect(editor.saver.getHeld()).toEqual([]);
  });

  it('이름은 밀린 저장 뒤, 보내기 바로 전에 확인하고 있으면 보내지 않는다', async () => {
    const server = createServer();
    const editor = openEditor(server);
    const taken = [
      { name: '젤 [레드]', skus: [{ id: 's', name: '젤 [레드]' }] },
    ];
    server.api.findTakenNames.mockResolvedValueOnce(taken);

    expect(await editor.saver.createSkus(requestsOf(editor))).toEqual({
      status: 'taken',
      taken,
    });
    expect(server.api.findTakenNames).toHaveBeenCalledWith([
      '젤 [레드]',
      '젤 [블루]',
    ]);
    expect(server.sent.matchings).toEqual([]);

    await editor.saver.createSkus(requestsOf(editor));
    expect(server.calls.slice(-2)).toEqual(['findTakenNames', 'matching']);
  });

  it('이름을 확인하지 못하면 보내지 않는다', async () => {
    const server = createServer();
    const editor = openEditor(server);
    server.api.findTakenNames.mockRejectedValueOnce({
      statusCode: 403,
      message: '',
    });

    expect(await editor.saver.createSkus(requestsOf(editor))).toEqual({
      status: 'unchecked',
      reason: '재고를 볼 권한이 없어서 찾지 못했어요.',
    });
    expect(server.sent.matchings).toEqual([]);
  });

  it('서버가 같은 이름이라 거절하면 다시 읽지 않고 그 재고를 알려 준다', async () => {
    const server = createServer();
    const editor = openEditor(server);
    server.api.saveMatchings.mockRejectedValueOnce(
      Object.assign(new Error('taken'), {
        statusCode: 409,
        response: {
          code: 'SKU_NAME_TAKEN',
          message: '이미 같은 이름의 재고가 있어요: 젤 [레드]',
          errors: [{ name: '젤 [레드]', skuIds: ['s1', 's2'] }],
        },
      })
    );

    expect(await editor.saver.createSkus(requestsOf(editor))).toEqual({
      status: 'taken',
      taken: [
        {
          name: '젤 [레드]',
          skus: [
            { id: 's1', name: '젤 [레드]' },
            { id: 's2', name: '젤 [레드]' },
          ],
        },
      ],
    });
    expect(server.api.readMatchings).not.toHaveBeenCalled();
    expect(editor.saver.getUnknownRows().size).toBe(0);
  });

  it('한 요청에 같은 이름이 두 번이면 서버의 이유를 그대로 준다', async () => {
    const server = createServer();
    const editor = openEditor(server);
    server.api.saveMatchings.mockRejectedValueOnce({
      statusCode: 409,
      response: { code: 'SKU_NAME_REPEATED', message: '같은 이름이 두 번' },
    });

    expect(await editor.saver.createSkus(requestsOf(editor))).toEqual({
      status: 'refused',
      reason: '같은 이름이 두 번',
    });
    expect(server.api.readMatchings).not.toHaveBeenCalled();
  });

  it('그 사이 연결했거나 사라진 줄이 있으면 보내지 않는다', async () => {
    const server = createServer();
    const editor = openEditor(server);
    const requests = requestsOf(editor);
    editor.editRow(0, { sku: { id: 's', name: '재고' } });

    expect(await editor.saver.createSkus(requests)).toEqual({
      status: 'changed',
    });
    expect(server.sent.matchings).toEqual([]);
  });
});

describe('판매 중 상품', () => {
  const HELD_EDITS: [string, Partial<EditorRow>][] = [
    ['연결', { sku: { id: 'sku-9', name: '새 재고' } }],
    ['빠지는 수량', { quantityPerSale: 3 }],
    ['판매 방식', { saleMode: 'soldOut' }],
    ['날짜', { date: '2027-01-01' }],
    ['단종 예정', { discontinuing: true }],
  ];

  function createLiveServer() {
    const server = createServer();
    server.variants().forEach(({ id }, index) =>
      server.matchings.set(id, {
        links: [{ skuId: `sku-${index}`, quantity: 1 }],
        policy: DEFAULT_POLICY,
      })
    );

    return server;
  }

  it('열기만 하면 드래프트를 만들지 않는다', async () => {
    const server = createLiveServer();
    const editor = openLive(server);

    await editor.saver.save();

    expect(server.calls).toEqual([]);
  });

  it('여러 번 빠르게 고쳐도 드래프트는 하나만 만들고 거기에 저장한다', async () => {
    const server = createLiveServer();
    const editor = openLive(server);
    const queue = createSaveQueue(editor.saver.save);

    for (const price of [1000, 2000, 3000]) {
      editor.editRow(0, { price });
      queue.schedule();
      void queue.flush();
      await Promise.resolve();
    }

    await queue.flush();
    editor.addValue('그린');
    queue.schedule();
    await queue.flush();

    expect(server.calls.filter((call) => call === 'draft')).toHaveLength(1);
    expect(server.calls[0]).toBe('draft');
    expect(server.rules().basePriceRules[0].operationValue).toBe(3000);
  });

  it('드래프트 응답이 끊기면 다시 시도를 누를 때까지 또 만들지 않는다', async () => {
    const server = createLiveServer();
    const editor = openLive(server);
    const queue = createSaveQueue(editor.saver.save);
    loseResponse(server.api.createDraft);
    editor.editRow(0, { price: 1000 });

    queue.schedule();
    await expect(queue.flush()).rejects.toThrow('timeout');
    editor.editRow(0, { price: 2000 });
    queue.schedule();
    await expect(queue.flush()).rejects.toThrow('timeout');

    expect(server.api.createDraft).toHaveBeenCalledTimes(1);
    expect(editor.saver.getDraftError()).toBeTruthy();
    expect(editor.form().rows[0].price).toBe(2000);

    editor.saver.allowDraft();
    await queue.flush();

    expect(server.api.createDraft).toHaveBeenCalledTimes(1);
    expect(server.draftCount()).toBe(1);
    expect(editor.saver.getDraftError()).toBeNull();
    expect(server.rules().basePriceRules[0].operationValue).toBe(2000);
  });

  it('만들어진 드래프트가 없으면 새로 만들고, 확인하지 못하면 만들지 않는다', async () => {
    const server = createLiveServer();
    const editor = openLive(server);
    server.api.createDraft.mockRejectedValueOnce(new Error('timeout'));
    editor.editRow(0, { price: 1000 });
    await expect(editor.saver.save()).rejects.toThrow('timeout');

    server.api.adoptDraft.mockRejectedValueOnce(new Error('offline'));
    editor.saver.allowDraft();
    await expect(editor.saver.save()).rejects.toThrow('offline');
    expect(server.api.createDraft).toHaveBeenCalledTimes(1);

    editor.saver.allowDraft();
    await editor.saver.save();
    expect(server.api.createDraft).toHaveBeenCalledTimes(2);
    expect(server.draftCount()).toBe(1);
  });

  it('드래프트를 만든 뒤 읽기에 실패하면 읽기만 다시 한다', async () => {
    const server = createLiveServer();
    const editor = openLive(server);
    server.api.readVersion.mockRejectedValueOnce(new Error('network'));
    editor.editRow(0, { price: 1000 });

    await expect(editor.saver.save()).rejects.toThrow('network');
    await editor.saver.save();

    expect(server.api.createDraft).toHaveBeenCalledTimes(1);
    expect(server.rules().basePriceRules).toHaveLength(1);
  });

  it.each(HELD_EDITS)(
    '%s 변경은 반영 요청에 실어 보낸다',
    async (_name, change) => {
      const server = createLiveServer();
      const editor = openLive(server);
      editor.editRow(0, change);

      await editor.saver.save();
      await editor.saver.save();

      expect(server.sent.matchings).toEqual([]);
      expect(server.calls).toContain('draft');
      expect(editor.saver.hasHeldStock()).toBe(true);
      expect(editor.saver.getHeld()).toEqual([]);

      const plan = await editor.saver.planHeldStock();
      const [{ id }] = server.variants();
      const isLink = 'sku' in change || 'quantityPerSale' in change;

      expect(plan.refused).toEqual([]);
      expect(plan.changes.map((held) => held.variantId)).toEqual([id]);
      expect('links' in plan.changes[0]).toBe(isLink);
      expect(Object.keys(plan.changes[0].policy ?? {})).toHaveLength(7);
      expect(server.sent.matchings).toEqual([]);

      server.publish(plan.changes);
      editor.saver.settleHeldStock();

      expect(editor.saver.hasHeldStock()).toBe(false);
    }
  );

  it('연결을 끊는 것도 반영할 때 함께 보낸다', async () => {
    const server = createLiveServer();
    const editor = openLive(server);
    const [{ id }] = server.variants();
    editor.editRow(0, { sku: null });

    await editor.saver.save();
    expect(server.matchings.get(id)?.links).toHaveLength(1);

    await apply(editor, server);
    expect(server.matchings.get(id)?.links).toEqual([]);
  });

  it('새 옵션의 재고 연결은 반영 전에 저장한다', async () => {
    const server = createLiveServer();
    const editor = openLive(server);
    editor.addValue('그린');
    editor.editRow(0, { discontinuing: true });
    editor.editRow(2, { sku: { id: 'sku-green', name: '그린' } });

    await editor.saver.save();

    expect(server.sent.matchings.flat().map((item) => item.variantId)).toEqual([
      server.variants()[2].id,
    ]);
  });

  it('복제된 옵션의 연결을 끊으면 반영할 때 끊는다', async () => {
    const server = createLiveServer();
    const editor = openLive(server);
    editor.editRow(0, { active: false, sku: null });
    await editor.saver.save();

    expect(server.sent.matchings).toEqual([]);
    expect(await apply(editor, server)).toEqual([]);
    expect(server.matchings.get(server.variants()[0].id)?.links).toEqual([]);
  });

  describe('판매 여부를 바꿔 복제된 옵션', () => {
    const theirs: ServerMatching = {
      links: [{ skuId: 'sku-theirs', quantity: 2 }],
      policy: {
        ...DEFAULT_POLICY,
        availabilityOverride: 'manual_out_of_stock',
      },
    };

    async function cloneRed(change: Partial<EditorRow> = {}) {
      const server = createLiveServer();
      const live = server.load();
      live.version.status = 'active';
      const editor = openLive(server);
      const liveId = server.variants()[0].id;
      editor.editRow(0, { active: false, ...change });
      await editor.saver.save();
      const cloneId = server.variants()[0].id;
      expect(cloneId).not.toBe(liveId);

      return { server, live, editor, liveId, cloneId };
    }

    it('고치지 않은 연결과 판매 방식은 저장하지 않고, 반영할 때 판매 중인 지금 값을 받는다', async () => {
      const { server, editor, liveId, cloneId } = await cloneRed();

      expect(server.sent.matchings).toEqual([]);
      expect(editor.saver.hasHeldStock()).toBe(false);
      server.matchings.set(liveId, theirs);

      expect(await apply(editor, server)).toEqual([]);
      expect(server.sent.held).toEqual([[]]);
      expect(server.matchings.get(cloneId)).toEqual(theirs);
    });

    it('고친 값은 반영할 때 보내고, 판매 중인 옵션의 지금 값과 견준다', async () => {
      const { server, editor, liveId, cloneId } = await cloneRed({
        saleMode: 'comingSoon',
        date: '2027-01-10',
      });
      expect(server.sent.matchings).toEqual([]);
      expect(editor.saver.hasHeldStock()).toBe(true);
      server.matchings.set(liveId, theirs);

      const refused = await apply(editor, server);

      expect(refused).toMatchObject([
        {
          row: { variantId: cloneId, saleMode: 'comingSoon' },
          current: { sku: { id: 'sku-theirs' }, saleMode: 'soldOut' },
        },
      ]);
      choose(editor, refused, 'mine');
      expect(await apply(editor, server)).toEqual([]);
      expect(server.sent.held).toMatchObject([
        [{ variantId: cloneId, expected: { links: theirs.links } }],
      ]);
      expect(server.policyOf(cloneId)).toMatchObject({
        availabilityOverride: 'coming_soon',
        comingSoonDate: '2027-01-10',
      });
      expect(server.matchings.get(cloneId)?.links).toEqual([
        { skuId: 'sku-0', quantity: 1 },
      ]);
    });

    it('다시 연 드래프트에서 고쳐도 판매 중인 옵션과 견줘 반영할 때 보낸다', async () => {
      const { server, live, cloneId } = await cloneRed();
      const editor = reopenDraft(server, live);
      editor.editRow(0, { discontinuing: true });
      await editor.saver.save();

      expect(server.sent.matchings).toEqual([]);
      expect(await apply(editor, server)).toEqual([]);
      expect(server.matchings.get(cloneId)).toMatchObject({
        links: [{ skuId: 'sku-0', quantity: 1 }],
        policy: { discontinuing: true },
      });
    });
  });

  it('연결이 없던 옵션을 복제해 고치는 동안 다른 직원이 이은 연결은 끊지 않고 묻는다', async () => {
    const server = createLiveServer();
    const [{ id }] = server.variants();
    server.matchings.delete(id);
    const editor = openLive(server);
    editor.editRow(0, { active: false, saleMode: 'soldOut' });
    await editor.saver.save();
    server.matchings.set(id, {
      links: [{ skuId: 'sku-other', quantity: 1 }],
      policy: DEFAULT_POLICY,
    });

    expect(await apply(editor, server)).toMatchObject([
      { row: { sku: null }, current: { sku: { id: 'sku-other' } } },
    ]);
    expect(server.isLive()).toBe(false);
  });

  describe('다른 직원이 이어받아 저장이 거절되면', () => {
    const taken = () =>
      Object.assign(new Error('다른 직원이 작성하던 상품입니다.'), {
        statusCode: 403,
        response: { code: 'DRAFT_OWNED_BY_OTHER', message: '거절' },
      });

    it('쓴 내용은 두고, 그 뒤로는 저절로 아무것도 보내지 않는다', async () => {
      const server = createServer();
      const editor = openEditor(server);
      server.api.replaceRules.mockRejectedValueOnce(taken());
      editor.editRow(0, { price: 1000 });

      await expect(editor.saver.save()).rejects.toThrow();
      expect(editor.saver.getBlock()).toBe('takenOver');

      const count = server.calls.length;
      editor.editRow(0, { price: 2000 });
      await expect(editor.saver.save()).rejects.toThrow();

      expect(server.calls).toHaveLength(count);
      expect(editor.form().rows[0].price).toBe(2000);
    });

    it('추가 상품이나 수량 할인 저장이 같은 이유로 거절됐다고 들어도 저장을 멈춘다', async () => {
      const server = createServer();
      const editor = openEditor(server);

      expect(editor.saver.noteRefusal(new Error('timeout'))).toBe(false);
      expect(editor.saver.noteRefusal(taken())).toBe(true);

      const count = server.calls.length;
      editor.editRow(0, { price: 2000 });
      await expect(editor.saver.save()).rejects.toThrow();
      expect(server.calls).toHaveLength(count);
    });

    it('다른 이유의 거절은 이어받은 것으로 보지 않는다', async () => {
      const server = createServer();
      const editor = openEditor(server);
      server.api.replaceRules.mockRejectedValueOnce(new Error('timeout'));
      editor.editRow(0, { price: 1000 });

      await expect(editor.saver.save()).rejects.toThrow('timeout');
      expect(editor.saver.getBlock()).toBeNull();

      await editor.saver.save();
      expect(server.rules().basePriceRules[0].operationValue).toBe(1000);
    });
  });

  it.each(['otherTab', 'othersDraft'] as const)(
    '볼 수만 있는 동안은(%s) 아무것도 보내지 않는다',
    async (viewOnly) => {
      const server = createServer();
      const editor = openEditor(server);
      const [{ key }] = editor.form().rows;
      editor.setViewOnly(viewOnly);
      editor.editRow(0, { price: 2000 });

      await expect(editor.saver.save()).rejects.toThrow();
      expect(
        await editor.saver.createSkus([
          { rowKey: key, sku: { name: '젤 [레드]' } },
        ])
      ).toMatchObject({ status: 'refused' });
      expect(editor.saver.getBlock()).toBe(viewOnly);
      expect(server.calls).toEqual([]);
    }
  );

  it('멈춘 뒤에는 만들어졌는지 모르는 재고도 다시 확인하지 않는다', async () => {
    const server = createServer();
    const editor = openEditor(server);
    const [{ key }] = editor.form().rows;
    loseResponse(server.api.saveMatchings);
    await editor.saver.createSkus([
      { rowKey: key, sku: { name: '젤 [레드]' } },
    ]);
    expect(editor.saver.getUnknownRows().size).toBe(1);
    editor.setViewOnly('otherTab');
    const count = server.calls.length;

    expect(await editor.saver.recheckSkus()).toMatchObject({
      status: 'refused',
    });
    expect(server.calls).toHaveLength(count);
    expect(editor.saver.getUnknownRows().size).toBe(1);
  });

  describe('드래프트를 다른 곳에서 먼저 반영하면', () => {
    it('바꾼 재고를 저장하지 않고, 그 뒤로는 아무것도 보내지 않는다', async () => {
      const server = createLiveServer();
      const editor = openLive(server);
      editor.addValue('그린');
      editor.editRow(2, { sku: { id: 'sku-green', name: '그린' } });
      await editor.saver.save();
      const green = server.variants()[2].id;
      expect(server.sent.matchings.flat()[0].expectNotLive).toBe(true);

      server.publish();
      editor.editRow(2, { sku: { id: 'sku-new', name: '새 재고' } });
      await expect(editor.saver.save()).rejects.toThrow();

      expect(editor.saver.getBlock()).toBe('appliedElsewhere');
      expect(server.matchings.get(green)?.links[0].skuId).toBe('sku-green');
      expect(editor.form().rows[2].sku?.id).toBe('sku-new');

      const count = server.calls.length;
      editor.editRow(0, { price: 5000 });
      await expect(editor.saver.save()).rejects.toThrow();
      expect(server.calls).toHaveLength(count);
    });

    it('그 뒤로는 새 재고도 만들지 않는다', async () => {
      const server = createServer();
      const editor = openEditor(server);
      server.publish();
      const [{ key }] = editor.form().rows;
      editor.editRow(0, { saleMode: 'soldOut' });
      await expect(editor.saver.save()).rejects.toThrow();

      const count = server.calls.length;
      expect(
        await editor.saver.createSkus([
          { rowKey: key, sku: { name: '젤 [레드]' } },
        ])
      ).toMatchObject({ status: 'refused' });
      expect(server.calls).toHaveLength(count);
    });
  });

  describe('반영할 때 그 사이 바뀐 값', () => {
    function holdTwo() {
      const server = createLiveServer();
      const editor = openLive(server);
      editor.editRow(0, { sku: { id: 'sku-mine', name: '내 재고' } });
      editor.editRow(1, { saleMode: 'soldOut' });

      return { server, editor, ids: server.variants().map(({ id }) => id) };
    }

    it('고치지 않은 옵션은 새로 바뀐 대로 두고 고친 옵션만 묻는다', async () => {
      const { server, editor, ids } = holdTwo();
      editor.editRow(1, { saleMode: 'backorder' });
      await editor.saver.save();
      const newer = {
        links: [{ skuId: 'sku-newer', quantity: 1 }],
        policy: { ...DEFAULT_POLICY, restockDate: '2027-03-01' },
      };
      ids.forEach((id) => server.matchings.set(id, newer));

      const refused = await apply(editor, server);

      expect(refused.map(({ row }) => row.label)).toEqual(['레드']);
      choose(editor, refused, 'mine');
      expect(await apply(editor, server)).toEqual([]);
      expect(server.matchings.get(ids[0])).toMatchObject({
        links: [{ skuId: 'sku-mine' }],
        policy: DEFAULT_POLICY,
      });
      expect(server.matchings.get(ids[1])).toEqual(newer);
    });

    it('읽은 뒤 반영하기 전에 바뀌면 서버가 옵션을 알려 주며 거절하고 아무것도 바뀌지 않는다', async () => {
      const { server, editor, ids } = holdTwo();
      await editor.saver.save();
      const plan = await editor.saver.planHeldStock();
      const newer = {
        links: [{ skuId: 'sku-newer', quantity: 4 }],
        policy: { ...DEFAULT_POLICY, discontinuing: true },
      };
      server.matchings.set(ids[0], newer);
      const before = structuredClone([...server.matchings]);
      let refusal: unknown = null;

      try {
        server.publish(plan.changes);
      } catch (error) {
        refusal = error;
      }

      expect(readNamedOptions(refusal, editor.form().rows)).toEqual(['레드']);
      expect([...server.matchings]).toEqual(before);
      expect(server.isLive()).toBe(false);
      expect(editor.saver.hasHeldStock()).toBe(true);
    });

    it('거절된 뒤 지금 값을 고르면 바뀐 값은 두고 나머지만 보낸다', async () => {
      const { server, editor, ids } = holdTwo();
      await editor.saver.save();
      const stale = await editor.saver.planHeldStock();
      server.matchings.set(ids[0], {
        links: [{ skuId: 'sku-newer', quantity: 4 }],
        policy: DEFAULT_POLICY,
      });
      expect(() => server.publish(stale.changes)).toThrow();

      const refused = await apply(editor, server);

      expect(refused).toMatchObject([{ row: { sku: { id: 'sku-mine' } } }]);
      expect(server.sent.held).toEqual([]);
      expect(editor.form().rows[0].sku?.id).toBe('sku-mine');
      choose(editor, refused, 'current');
      expect(editor.form().rows[0].sku?.id).toBe('sku-newer');
      expect(await apply(editor, server)).toEqual([]);
      expect(server.matchings.get(ids[0])?.links).toEqual([
        { skuId: 'sku-newer', quantity: 4 },
      ]);
      expect(server.policyOf(ids[1]).availabilityOverride).toBe(
        'manual_out_of_stock'
      );
    });

    describe('수량만 바꿨는데 그 사이 연결이 바뀌었으면', () => {
      const NEWER: [string, ServerMatching['links']][] = [
        ['다른 재고로', [{ skuId: 'sku-newer', quantity: 1 }]],
        ['끊긴 채로', []],
        [
          '묶음으로',
          [
            { skuId: 'sku-0', quantity: 1 },
            { skuId: 'sku-newer', quantity: 2 },
          ],
        ],
      ];

      async function holdQuantity(change: Partial<EditorRow> = {}) {
        const server = createLiveServer();
        const editor = openLive(server);
        const [{ id }] = server.variants();
        editor.editRow(0, { quantityPerSale: 3, ...change });
        await editor.saver.save();
        const relink = (links: ServerMatching['links']) =>
          server.matchings.set(id, { links, policy: DEFAULT_POLICY });

        return { server, editor, id, relink };
      }

      it.each(NEWER)(
        '%s 두고, 넣지 못한 옵션을 알려 준다',
        async (_name, links) => {
          const { server, editor, id, relink } = await holdQuantity();
          relink(links);

          const refused = await apply(editor, server);

          expect(server.matchings.get(id)?.links).toEqual(links);
          expect(server.sent.held).toEqual([]);
          expect(server.isLive()).toBe(false);
          expect(refused).toMatchObject([
            { row: { label: '레드', quantityPerSale: 3 } },
          ]);
          expect(toLinks(refused[0].current)).toEqual(links);
          expect(editor.form().rows[0]).toMatchObject({
            sku: { id: 'sku-0' },
            quantityPerSale: 3,
          });
          expect(editor.saver.hasHeldStock()).toBe(true);

          choose(editor, refused, 'current');

          expect(toLinks(editor.form().rows[0])).toEqual(links);
          expect(editor.saver.hasHeldStock()).toBe(false);
        }
      );

      it.each(NEWER)(
        '%s 바뀐 것을 보고 내 값을 고르면, 그 값을 본 값으로 보내 다시 거절되지 않는다',
        async (_name, links) => {
          const { server, editor, id, relink } = await holdQuantity();
          relink(links);
          choose(editor, await apply(editor, server), 'mine');

          expect(await apply(editor, server)).toEqual([]);
          expect(server.sent.held).toEqual([
            [
              {
                variantId: id,
                links: [{ skuId: 'sku-0', quantity: 3 }],
                policy: DEFAULT_POLICY,
                expected: { links, policy: DEFAULT_POLICY },
              },
            ],
          ]);
        }
      );

      it.each(NEWER)(
        '%s 둔 것을 알린 뒤 지금 값을 고르면 함께 고친 판매 방식도 보내지 않는다',
        async (_name, links) => {
          const { server, editor, id, relink } = await holdQuantity({
            saleMode: 'soldOut',
          });
          relink(links);

          const refused = await apply(editor, server);

          expect(server.sent.held).toEqual([]);
          expect(server.policyOf(id).availabilityOverride).toBeNull();
          choose(editor, refused, 'current');
          expect(await apply(editor, server)).toEqual([]);
          expect(server.matchings.get(id)).toEqual({
            links,
            policy: DEFAULT_POLICY,
          });
          expect(server.sent.held).toEqual([[]]);
          expect(editor.form().rows[0].saleMode).toBe('backorder');
        }
      );

      it('같은 재고의 수량만 바뀌었어도 덮어쓰지 않고 알려 준다', async () => {
        const { server, editor, id, relink } = await holdQuantity();
        relink([{ skuId: 'sku-0', quantity: 7 }]);

        expect(await apply(editor, server)).toHaveLength(1);
        expect(server.matchings.get(id)?.links).toEqual([
          { skuId: 'sku-0', quantity: 7 },
        ]);
      });
    });

    const OTHER = [{ skuId: 'sku-newer', quantity: 1 }];

    it('재고를 바꿨어도 그 사이 바뀐 연결은 두고 알려 준다', async () => {
      const { server, editor, ids } = holdTwo();
      await editor.saver.save();
      server.matchings.set(ids[0], { links: OTHER, policy: DEFAULT_POLICY });

      expect(await apply(editor, server)).toMatchObject([
        {
          row: { sku: { id: 'sku-mine' } },
          current: { sku: { id: 'sku-newer' } },
        },
      ]);
      expect(server.matchings.get(ids[0])?.links).toEqual(OTHER);
    });

    it('재고 연결이 이미 내 값이어도 판매 방식이 다르면 묻고, 내 값을 고르면 같은 연결은 다시 쓰지 않는다', async () => {
      const server = createLiveServer();
      const editor = openLive(server);
      const [{ id }] = server.variants();
      const links = [{ skuId: 'sku-mine', quantity: 1 }];
      const policy: StockPolicyDto = {
        ...DEFAULT_POLICY,
        availabilityOverride: 'manual_out_of_stock',
      };
      editor.editRow(0, {
        sku: { id: 'sku-mine', name: '내 재고' },
        saleMode: 'soldOut',
      });
      await editor.saver.save();
      server.matchings.set(id, { links, policy: DEFAULT_POLICY });

      choose(editor, await apply(editor, server), 'mine');

      expect(await apply(editor, server)).toEqual([]);
      expect(server.sent.held).toEqual([
        [
          {
            variantId: id,
            policy,
            expected: { links, policy: DEFAULT_POLICY },
          },
        ],
      ]);
    });

    it('출시 예정을 푸는 동안 보이지 않는 재입고 예정일이 바뀌어도 묻는다', async () => {
      const server = createLiveServer();
      const [{ id }] = server.variants();
      const links = [{ skuId: 'sku-0', quantity: 1 }];
      const soon: StockPolicyDto = {
        ...DEFAULT_POLICY,
        availabilityOverride: 'coming_soon',
        comingSoonDate: '2027-01-01',
        restockDate: '2027-02-01',
      };
      server.matchings.set(id, { links, policy: soon });
      const editor = openLive(server);
      editor.editRow(0, { saleMode: 'stock', date: '2027-02-01' });
      await editor.saver.save();
      server.matchings.set(id, {
        links,
        policy: { ...soon, restockDate: '2027-05-05' },
      });

      expect(await apply(editor, server)).toMatchObject([
        {
          row: { saleMode: 'stock', date: '2027-02-01' },
          current: { policy: { restockDate: '2027-05-05' } },
        },
      ]);
    });

    describe('판매 방식과 날짜가 그 사이 바뀌었으면', () => {
      const SOLD_OUT: StockPolicyDto = {
        ...DEFAULT_POLICY,
        availabilityOverride: 'manual_out_of_stock',
      };
      const NEW_DATE: StockPolicyDto = {
        ...DEFAULT_POLICY,
        restockDate: '2027-03-01',
      };
      const EDITS: [
        string,
        Partial<EditorRow>,
        StockPolicyDto,
        Partial<EditorRow>,
      ][] = [
        [
          '판매 방식',
          { saleMode: 'comingSoon', date: '2027-01-01' },
          SOLD_OUT,
          { saleMode: 'soldOut', date: null },
        ],
        [
          '날짜',
          { date: '2027-01-01' },
          NEW_DATE,
          { saleMode: 'backorder', date: '2027-03-01' },
        ],
      ];

      async function hold(change: Partial<EditorRow>) {
        const server = createLiveServer();
        const editor = openLive(server);
        const [{ id }] = server.variants();
        editor.editRow(0, change);
        await editor.saver.save();
        const changeElsewhere = (
          policy: StockPolicyDto,
          links = [{ skuId: 'sku-0', quantity: 1 }]
        ) => server.matchings.set(id, { links, policy });

        return { server, editor, id, changeElsewhere };
      }

      it.each(EDITS)(
        '%s 값을 두고 알려 준다',
        async (_name, mine, theirs, current) => {
          const { server, editor, id, changeElsewhere } = await hold(mine);
          changeElsewhere(theirs);

          expect(await apply(editor, server)).toMatchObject([
            { row: mine, current },
          ]);
          expect(server.policyOf(id)).toEqual(theirs);
        }
      );

      it('고르기 전에는 몇 번을 눌러도 고친 값을 그대로 두고 다시 묻는다', async () => {
        const { server, editor, changeElsewhere } = await hold({
          saleMode: 'comingSoon',
          date: '2027-01-01',
        });
        changeElsewhere(SOLD_OUT);

        expect(await apply(editor, server)).toHaveLength(1);
        expect(await apply(editor, server)).toHaveLength(1);
        expect(server.sent.held).toEqual([]);
        expect(editor.form().rows[0]).toMatchObject({
          saleMode: 'comingSoon',
          date: '2027-01-01',
        });
      });

      it('고른 뒤 또 바뀌면 다시 묻는다', async () => {
        const { server, editor, changeElsewhere } = await hold({
          saleMode: 'comingSoon',
        });
        changeElsewhere(SOLD_OUT);
        choose(editor, await apply(editor, server), 'mine');
        changeElsewhere({ ...DEFAULT_POLICY, preStockSellable: false });

        expect(await apply(editor, server)).toHaveLength(1);
        expect(server.sent.held).toEqual([]);
      });

      it('내 값을 고르면 고른 값을 서버 값 위에 보낸다', async () => {
        const { server, editor, id, changeElsewhere } = await hold({
          saleMode: 'comingSoon',
          date: '2027-01-01',
        });
        changeElsewhere(SOLD_OUT);
        choose(editor, await apply(editor, server), 'mine');

        expect(await apply(editor, server)).toEqual([]);
        expect(server.policyOf(id)).toMatchObject({
          availabilityOverride: 'coming_soon',
          comingSoonDate: '2027-01-01',
        });
      });

      it('재고 연결과 판매 방식을 모두 두면 옵션을 한 번만 알려 준다', async () => {
        const { server, editor, changeElsewhere } = await hold({
          quantityPerSale: 3,
          saleMode: 'comingSoon',
        });
        changeElsewhere(SOLD_OUT, OTHER);

        expect(await apply(editor, server)).toMatchObject([
          {
            row: { quantityPerSale: 3, saleMode: 'comingSoon' },
            current: { sku: { id: 'sku-newer' }, saleMode: 'soldOut' },
          },
        ]);
      });

      it('다른 직원도 같은 값으로 바꿨으면 묻지 않는다', async () => {
        const { server, editor, changeElsewhere } = await hold({
          saleMode: 'soldOut',
        });
        changeElsewhere(SOLD_OUT);

        expect(await apply(editor, server)).toEqual([]);
      });
    });

    describe('지금 값을 고른 뒤', () => {
      const SOON: StockPolicyDto = {
        ...DEFAULT_POLICY,
        availabilityOverride: 'coming_soon',
        comingSoonDate: '2027-01-10',
        restockDate: '2027-03-01',
      };
      const LINKS = [{ skuId: 'sku-0', quantity: 1 }];

      async function chooseCurrent(
        change: Partial<EditorRow>,
        theirs: ServerMatching
      ) {
        const server = createLiveServer();
        const editor = openLive(server);
        const [{ id }] = server.variants();
        editor.editRow(0, change);
        await editor.saver.save();
        server.matchings.set(id, theirs);
        choose(editor, await apply(editor, server), 'current');

        return { server, editor, id };
      }

      const CHOSEN: [string, Partial<EditorRow>, ServerMatching][] = [
        [
          '재고 연결',
          { sku: { id: 'sku-mine', name: '내 재고' } },
          { links: OTHER, policy: DEFAULT_POLICY },
        ],
        [
          '수량',
          { quantityPerSale: 3 },
          { links: [{ skuId: 'sku-0', quantity: 7 }], policy: DEFAULT_POLICY },
        ],
        [
          '재입고 예정일',
          { date: '2027-02-01' },
          { links: LINKS, policy: SOON },
        ],
        ['판매 방식', { saleMode: 'soldOut' }, { links: LINKS, policy: SOON }],
      ];

      it.each(CHOSEN)(
        '%s 고친 것이 없는 옵션이 되어 아무것도 보내지 않고, 그 뒤 또 바뀐 값도 둔다',
        async (_name, change, theirs) => {
          const { server, editor, id } = await chooseCurrent(change, theirs);
          expect(editor.saver.hasHeldStock()).toBe(false);
          const newest = {
            links: [{ skuId: 'sku-newest', quantity: 9 }],
            policy: SOON,
          };
          server.matchings.set(id, newest);

          expect(await apply(editor, server)).toEqual([]);
          expect(server.sent.held).toEqual([[]]);
          expect(server.matchings.get(id)).toEqual(newest);
        }
      );

      it('다른 값을 더 고치면 고른 값은 두고 그 값만 바꾼다', async () => {
        const { server, editor, id } = await chooseCurrent(
          { date: '2027-02-01' },
          { links: LINKS, policy: SOON }
        );
        editor.editRow(0, { discontinuing: true });
        await editor.saver.save();

        expect(await apply(editor, server)).toEqual([]);
        expect(server.policyOf(id)).toEqual({ ...SOON, discontinuing: true });
      });
    });

    it('옵션이 많아도 한 번 읽고 한 요청에 모두 싣는다', async () => {
      const server = createServer(
        Array.from({ length: 100 }, (_, index) => `값${index}`)
      );
      const editor = openLive(server);
      editor
        .form()
        .rows.forEach((_, index) =>
          editor.editRow(index, { saleMode: 'soldOut' })
        );
      await editor.saver.save();
      const start = server.calls.length;

      expect(await apply(editor, server)).toEqual([]);

      expect(server.calls.slice(start)).toEqual(['readMatchings']);
      expect(server.sent.held).toHaveLength(1);
      expect(server.sent.held[0]).toHaveLength(100);
      expect(
        server
          .variants()
          .every(
            ({ id }) =>
              server.policyOf(id).availabilityOverride === 'manual_out_of_stock'
          )
      ).toBe(true);
    });

    it('보낼 것이 없으면 아무것도 읽지 않는다', async () => {
      const server = createLiveServer();
      const editor = openLive(server);
      editor.editRow(0, { price: 1000 });
      await editor.saver.save();
      const count = server.calls.length;

      expect(await editor.saver.planHeldStock()).toEqual({
        changes: [],
        refused: [],
      });

      expect(server.calls).toHaveLength(count);
    });
  });

  describe('쓸 값은 옵션마다 고른다', () => {
    const LINKS = [{ skuId: 'sku-0', quantity: 1 }];

    async function hold(
      change: Partial<EditorRow>,
      base: ServerMatching = { links: LINKS, policy: DEFAULT_POLICY }
    ) {
      const server = createLiveServer();
      const [{ id }] = server.variants();
      server.matchings.set(id, base);
      const editor = openLive(server);
      editor.editRow(0, change);
      await editor.saver.save();

      return { server, editor, id };
    }

    it('내 날짜 옆에서 다른 직원이 항상 판매를 켰으면 옵션을 두고 묻고, 내 값을 고르면 내 옵션 전체를 보낸다', async () => {
      const { server, editor, id } = await hold({ date: '2027-02-01' });
      const theirs = { ...DEFAULT_POLICY, alwaysSellableZeroStock: true };
      server.matchings.set(id, { links: LINKS, policy: theirs });

      const refused = await apply(editor, server);

      expect(refused).toHaveLength(1);
      expect(server.sent.held).toEqual([]);
      choose(editor, refused, 'mine');
      expect(await apply(editor, server)).toEqual([]);
      expect(server.sent.held).toEqual([
        [
          {
            variantId: id,
            policy: { ...DEFAULT_POLICY, restockDate: '2027-02-01' },
            expected: { links: LINKS, policy: theirs },
          },
        ],
      ]);
      expect(server.policyOf(id)).toEqual({
        ...DEFAULT_POLICY,
        restockDate: '2027-02-01',
      });
    });

    it('내 날짜 옆에서 항상 판매가 켜진 지금 값을 고르면 그 옵션은 아무것도 보내지 않는다', async () => {
      const { server, editor, id } = await hold({ date: '2027-02-01' });
      const theirs = { ...DEFAULT_POLICY, alwaysSellableZeroStock: true };
      server.matchings.set(id, { links: LINKS, policy: theirs });

      choose(editor, await apply(editor, server), 'current');

      expect(editor.form().rows[0].date).toBeNull();
      expect(editor.saver.hasHeldStock()).toBe(false);
      expect(await editor.saver.planHeldStock()).toEqual({
        changes: [],
        refused: [],
      });
    });

    it('다른 옵션을 묻는 동안 내 값과 같다고 읽은 옵션은, 그 뒤 또 바뀐 값을 덮어쓰지 않는다', async () => {
      const server = createServer();
      const [red, blue] = server.variants();
      const sell = (id: string, quantity: number) =>
        server.matchings.set(id, {
          links: [{ skuId: id, skuName: id, quantity }],
          policy: DEFAULT_POLICY,
        });
      sell(red.id, 1);
      sell(blue.id, 1);
      const editor = openLive(server);
      editor.editRow(0, { quantityPerSale: 2 });
      editor.editRow(1, { quantityPerSale: 2 });
      sell(red.id, 2);
      sell(blue.id, 3);

      const refused = await apply(editor, server);
      expect(refused).toHaveLength(1);
      choose(editor, refused, 'mine');
      sell(red.id, 1);

      await apply(editor, server);

      const [held] = server.sent.held;
      expect(held.map(({ variantId }) => variantId)).toEqual([blue.id]);
    });

    it('내 수량과 다른 직원의 수량이 같으면 묻지 않고, 내가 또 바꾸면 방금 읽은 값을 본 값으로 보낸다', async () => {
      const { server, editor, id } = await hold({ quantityPerSale: 3 });
      server.matchings.set(id, {
        links: [{ skuId: 'sku-0', quantity: 3 }],
        policy: DEFAULT_POLICY,
      });
      expect((await editor.saver.planHeldStock()).refused).toEqual([]);

      editor.editRow(0, { quantityPerSale: 5 });
      await editor.saver.save();

      expect(await apply(editor, server)).toEqual([]);
      expect(server.sent.held).toMatchObject([
        [{ expected: { links: [{ skuId: 'sku-0', quantity: 3 }] } }],
      ]);
      expect(server.matchings.get(id)?.links).toEqual([
        { skuId: 'sku-0', quantity: 5 },
      ]);
    });

    it('지금 값을 고른 뒤 처음 값으로 되돌리면 그 값도 고친 것으로 보내고, 지금 값을 본 값으로 보낸다', async () => {
      const { server, editor, id } = await hold({ quantityPerSale: 3 });
      const theirs = [{ skuId: 'sku-0', quantity: 7 }];
      server.matchings.set(id, { links: theirs, policy: DEFAULT_POLICY });
      choose(editor, await apply(editor, server), 'current');
      expect(editor.saver.hasHeldStock()).toBe(false);

      editor.editRow(0, { quantityPerSale: 1 });

      expect(editor.saver.hasHeldStock()).toBe(true);
      expect(await apply(editor, server)).toEqual([]);
      expect(server.sent.held).toMatchObject([
        [{ variantId: id, links: LINKS, expected: { links: theirs } }],
      ]);
      expect(server.matchings.get(id)?.links).toEqual(LINKS);
    });
  });

  it('반영한 뒤에는 버전을 더 저장하지 않는다', async () => {
    const server = createLiveServer();
    const editor = openLive(server);
    editor.editRow(0, { price: 1000 });
    await editor.saver.save();
    await apply(editor, server);
    const count = server.calls.length;
    editor.editRow(0, { price: 2000 });

    await editor.saver.save();

    expect(server.calls).toHaveLength(count);
  });

  const liveRequests = (editor: ReturnType<typeof openLive>) =>
    editor.form().rows.map((row) => ({
      rowKey: row.key,
      sku: { name: `젤 [${row.label || row.key}]` },
    }));

  it('판매 중 옵션의 새 재고는 한 요청으로 만들고 연결은 미뤄 둔다', async () => {
    const server = createServer();
    const editor = await openReadyLive(server);
    const [red, blue] = server.variants();

    expect(await editor.saver.createSkus(liveRequests(editor))).toEqual({
      status: 'created',
      count: 2,
    });
    await editor.saver.save();

    expect(server.created).toEqual(['젤 [레드]', '젤 [블루]']);
    expect(server.sent.matchings).toEqual([[]]);
    expect(server.sent.newStocks).toEqual([
      [
        {
          variantId: red.id,
          newSku: { id: expect.any(String), name: '젤 [레드]' },
        },
        {
          variantId: blue.id,
          newSku: { id: expect.any(String), name: '젤 [블루]' },
        },
      ],
    ]);
    expect(editor.form().rows.map((row) => row.sku?.name)).toEqual(
      server.created
    );
    expect(editor.form().rows.map((row) => row.sku?.code)).toEqual([
      'P1',
      'P2',
    ]);
    expect(editor.saver.hasHeldStock()).toBe(true);
  });

  it('하나라도 거절되면 아무 재고도 표에 넣지 않고 서버 문구를 알려 준다', async () => {
    const server = createServer();
    const editor = await openReadyLive(server);
    server.api.saveMatchings.mockRejectedValueOnce(
      Object.assign(new Error('refused'), {
        response: { status: 400, data: { message: '배송 프로필이 없어요' } },
      })
    );

    expect(await editor.saver.createSkus(liveRequests(editor))).toEqual({
      status: 'refused',
      reason: '배송 프로필이 없어요',
    });
    expect(server.created).toEqual([]);
    expect(editor.form().rows.map((row) => row.sku)).toEqual([null, null]);
    expect(editor.saver.getUnknownRows().size).toBe(0);
  });

  it('다른 재고를 만드는 중이라는 거절은 그대로 알려 주고 다시 누를 수 있다', async () => {
    const server = createServer();
    const editor = await openReadyLive(server);
    const message =
      '다른 재고를 만드는 중이라 이번에는 만들지 않았어요. 잠시 뒤 다시 눌러 주세요.';
    server.api.saveMatchings.mockRejectedValueOnce(
      refuse(message, 'SKU_CREATION_BUSY')
    );

    expect(await editor.saver.createSkus(liveRequests(editor))).toEqual({
      status: 'refused',
      reason: message,
    });
    expect(server.api.readMatchings).toHaveBeenCalledTimes(1);
    expect(await editor.saver.createSkus(liveRequests(editor))).toEqual({
      status: 'created',
      count: 2,
    });
  });

  it('새 옵션과 판매 중 옵션을 같이 만들어도 한 요청이고, 저장은 새 옵션의 연결만 보낸다', async () => {
    const server = createServer();
    const editor = openLive(server);
    editor.addValue('그린');
    await editor.saver.save();
    const green = server.variants()[2];

    expect(await editor.saver.createSkus(liveRequests(editor))).toEqual({
      status: 'created',
      count: 3,
    });
    expect(server.api.saveMatchings).toHaveBeenCalledTimes(1);
    expect(server.sent.newStocks.flat()).toHaveLength(3);
    expect(server.matchings.size).toBe(0);

    await editor.saver.save();

    expect([...server.matchings.keys()]).toEqual([green.id]);
    expect(editor.saver.hasHeldStock()).toBe(true);
  });

  it('응답이 끊기면 판매 중 옵션의 재고도 이름으로 찾지 않고, 다시 확인한 답에 있는 재고만 줄에 넣는다', async () => {
    const server = createServer();
    const editor = await openReadyLive(server);
    loseResponse(server.api.saveMatchings);

    expect(await editor.saver.createSkus(liveRequests(editor))).toEqual({
      status: 'unknown',
    });
    expect(editor.form().rows.map((row) => row.sku)).toEqual([null, null]);
    expect(server.api.findTakenNames).toHaveBeenCalledTimes(1);

    expect(await editor.saver.recheckSkus()).toEqual({
      status: 'created',
      count: 2,
    });
    expect(server.sent.newStocks[1]).toEqual(server.sent.newStocks[0]);
    expect(server.created).toEqual(['젤 [레드]', '젤 [블루]']);
    expect(server.api.findTakenNames).toHaveBeenCalledTimes(1);
    expect(editor.form().rows.map((row) => row.sku?.id)).toEqual(
      server.sent.newStocks[0].map(({ newSku }) => newSku.id)
    );
    expect(editor.saver.hasHeldStock()).toBe(true);
  });

  it('재고만 만들기를 모르는 서버면 만들었다고 하지 않는다', async () => {
    const server = createServer();
    const editor = await openReadyLive(server);
    server.dropNewStocks();

    expect(await editor.saver.createSkus(liveRequests(editor))).toEqual({
      status: 'partial',
      count: 0,
      missing: ['젤 [레드]', '젤 [블루]'],
    });
    expect(editor.form().rows.map((row) => row.sku)).toEqual([null, null]);
  });
});

describe('본 연결과 함께 보내는 저장', () => {
  const link = (skuId: string) => ({ sku: { id: skuId, name: skuId } });

  function openRed(before?: string) {
    const server = createServer();
    const [red, blue] = server.variants();
    const linkAs = (skuId: string | null, id = red.id) =>
      server.matchings.set(id, {
        links: skuId ? [{ skuId, skuName: skuId, quantity: 1 }] : [],
        policy: DEFAULT_POLICY,
      });

    if (before) {
      linkAs(before);
    }

    const editor = openEditor(server);
    const storedOf = (id: string) =>
      server.matchings.get(id)?.links.map(({ skuId }) => skuId) ?? [];
    const conflicts = () =>
      editor.saver
        .getLinkConflicts()
        .map(({ current, row }) => [current.sku?.id, row.sku?.id]);

    return {
      server,
      editor,
      linkAs,
      stored: () => storedOf(red.id),
      storedBlue: () => storedOf(blue.id),
      conflicts,
      choose: (choice: HeldChoice) => editor.saver.chooseLinks(red.id, choice),
    };
  }

  it('읽은 연결을 본 연결로 보내고, 저장한 뒤에는 저장한 연결을 보낸다', async () => {
    const { server, editor, stored } = openRed('old');
    editor.editRow(0, link('mine'));
    await editor.saver.save();
    editor.editRow(0, { sku: null });
    await editor.saver.save();

    expect(
      server.sent.matchings.flat().map(({ expectedLinks }) => expectedLinks)
    ).toEqual([
      [{ skuId: 'old', quantity: 1 }],
      [{ skuId: 'mine', quantity: 1 }],
    ]);
    expect(stored()).toEqual([]);
  });

  it.each<[string, string | undefined, Partial<EditorRow>]>([
    ['없던 연결을 만들 때', undefined, link('mine')],
    ['연결을 바꿀 때', 'old', link('mine')],
    ['연결을 끊을 때', 'old', { sku: null }],
    ['판매 방식만 바꿀 때', 'old', { saleMode: 'soldOut' }],
  ])(
    '%s 다른 직원의 연결이 먼저 들어갔으면 덮어쓰지 않고, 다시 저장해도 보내지 않는다',
    async (_name, before, edit) => {
      const { server, editor, linkAs, stored, conflicts } = openRed(before);
      linkAs('theirs');
      editor.editRow(0, edit);

      await editor.saver.save();
      await editor.saver.save();

      expect(stored()).toEqual(['theirs']);
      expect(conflicts()).toEqual([['theirs', editor.form().rows[0].sku?.id]]);
      expect(editor.saver.getHeld()).toEqual(['links']);
      expect(server.sent.matchings).toHaveLength(1);
    }
  );

  it('두 저장 사이에 다른 직원이 바꾼 연결도 덮어쓰지 않는다', async () => {
    const { editor, linkAs, stored, conflicts } = openRed();
    editor.editRow(0, link('mine'));
    await editor.saver.save();
    linkAs('theirs');
    editor.editRow(0, link('next'));

    await editor.saver.save();

    expect(stored()).toEqual(['theirs']);
    expect(conflicts()).toEqual([['theirs', 'next']]);
  });

  it('다른 직원이 연결을 지웠어도 알린다', async () => {
    const { editor, linkAs, stored, conflicts } = openRed('old');
    linkAs(null);
    editor.editRow(0, link('mine'));

    await editor.saver.save();

    expect(stored()).toEqual([]);
    expect(conflicts()).toEqual([[undefined, 'mine']]);
  });

  it.each([true, false])(
    '답이 끊겼으면 같은 요청을 먼저 다시 보내고, 이어서 고친 연결을 저장한다 (저장됐는지: %s)',
    async (isCommitted) => {
      const { server, editor, stored, conflicts } = openRed('old');

      if (isCommitted) {
        loseResponse(server.api.saveMatchings);
      } else {
        server.api.saveMatchings.mockRejectedValueOnce(new Error('timeout'));
      }

      editor.editRow(0, link('mine'));
      await expect(editor.saver.save()).rejects.toThrow('timeout');
      editor.editRow(0, link('next'));

      await editor.saver.save();

      const [[first], [again], [last]] = server.api.saveMatchings.mock.calls;
      expect(again).toEqual(first);
      expect(last[0].expectedLinks).toEqual([{ skuId: 'mine', quantity: 1 }]);
      expect(stored()).toEqual(['next']);
      expect(conflicts()).toEqual([]);
      expect(editor.saver.getHeld()).toEqual([]);
      expect(server.api.readMatchings).not.toHaveBeenCalled();
    }
  );

  it.each<[string, Partial<EditorRow>]>([
    ['그대로 두고', {}],
    ['다른 재고로 고치고', link('next')],
    ['처음 연결로 되돌리고', link('old')],
    ['끊고', { sku: null }],
  ])(
    '답이 끊긴 사이 다른 직원의 연결이 들어갔으면, %s 저장해도 덮어쓰지 않는다',
    async (_name, edit) => {
      const { server, editor, linkAs, stored, conflicts } = openRed('old');
      loseResponse(server.api.saveMatchings);
      editor.editRow(0, link('mine'));
      await expect(editor.saver.save()).rejects.toThrow('timeout');
      linkAs('theirs');
      editor.editRow(0, edit);

      await editor.saver.save();

      expect(stored()).toEqual(['theirs']);
      expect(conflicts()).toEqual([['theirs', editor.form().rows[0].sku?.id]]);
    }
  );

  it('다시 보낸 요청이 거절되면 같은 요청에 매달리지 않고, 되돌린 줄도 지금 값으로 저장한다', async () => {
    const { server, editor, stored, conflicts, choose } = openRed('old');
    loseResponse(server.api.saveMatchings);
    editor.editRow(0, link('mine'));
    await expect(editor.saver.save()).rejects.toThrow('timeout');
    editor.editRow(0, link('old'));
    server.api.saveMatchings.mockRejectedValueOnce({
      statusCode: 400,
      response: { message: '지운 재고예요' },
    });
    await expect(editor.saver.save()).rejects.toMatchObject({
      statusCode: 400,
    });

    await editor.saver.save();
    expect(conflicts()).toEqual([['mine', 'old']]);

    choose('mine');
    await editor.saver.save();
    expect(stored()).toEqual(['old']);
    expect(editor.saver.getHeld()).toEqual([]);
  });

  it('한 옵션이 어긋나도 같은 저장의 나머지는 저장하고, 다른 칸도 이어서 저장한다', async () => {
    const { server, editor, linkAs, stored, storedBlue, conflicts } = openRed();
    linkAs('theirs');
    editor.editRow(0, link('mine'));
    editor.editRow(1, link('blue'));

    await editor.saver.save();

    expect(stored()).toEqual(['theirs']);
    expect(storedBlue()).toEqual(['blue']);
    expect(conflicts()).toEqual([['theirs', 'mine']]);
    expect(server.sent.matchings.map((items) => items.length)).toEqual([2, 1]);

    editor.editRow(0, { price: 1000 });
    editor.editRow(1, link('blue-2'));
    await editor.saver.save();

    expect(storedBlue()).toEqual(['blue-2']);
    expect(server.sent.rules).toHaveLength(1);
    expect(stored()).toEqual(['theirs']);
  });

  describe('다른 직원이 판매 방식만 바꿨으면', () => {
    const RESTOCK: StockPolicyDto = {
      ...DEFAULT_POLICY,
      restockDate: '2027-02-01',
    };

    function openRestocked(edit: Partial<EditorRow>) {
      const opened = openRed('old');
      const [{ id }] = opened.server.variants();
      const change = (policy: StockPolicyDto) =>
        opened.server.matchings.set(id, {
          links: opened.server.matchings.get(id)?.links ?? [],
          policy,
        });

      change(RESTOCK);
      opened.editor.editRow(0, edit);

      return {
        ...opened,
        change,
        policy: () => opened.server.policyOf(id),
      };
    }

    it.each<[string, Partial<EditorRow>]>([
      ['재고를 바꿔', link('mine')],
      ['재고를 끊어', { sku: null }],
      ['판매 방식을 바꿔', { saleMode: 'soldOut' }],
    ])('%s 저장해도 덮어쓰지 않고 그 옵션을 묻는다', async (_name, edit) => {
      const { editor, stored, policy } = openRestocked(edit);

      await editor.saver.save();

      expect(policy()).toEqual(RESTOCK);
      expect(stored()).toEqual(['old']);
      expect(editor.saver.getHeld()).toEqual(['links']);
      expect(editor.saver.getLinkConflicts()).toMatchObject([
        { row: edit, current: { date: '2027-02-01', sku: { id: 'old' } } },
      ]);
    });

    it('내 값을 고르면 들은 값을 본 값으로 보내 저장한다', async () => {
      const { server, editor, stored, policy, choose } = openRestocked(
        link('mine')
      );
      await editor.saver.save();

      choose('mine');
      await editor.saver.save();

      expect(server.sent.matchings.at(-1)?.[0].expectedPolicy).toEqual(RESTOCK);
      expect(stored()).toEqual(['mine']);
      expect(policy()).toEqual(DEFAULT_POLICY);
    });

    it('줄을 지금 값과 같게 고쳤으면 그 값을 본 값으로 삼아, 그 뒤 또 바뀐 값을 덮어쓰지 않는다', async () => {
      const { editor, policy, change } = openRestocked({ saleMode: 'soldOut' });
      await editor.saver.save();
      editor.editRow(0, { saleMode: 'backorder', date: '2027-02-01' });
      await editor.saver.save();
      expect(editor.saver.getHeld()).toEqual([]);

      change(DEFAULT_POLICY);
      editor.editRow(0, link('mine'));
      await editor.saver.save();

      expect(policy()).toEqual(DEFAULT_POLICY);
      expect(editor.saver.getHeld()).toEqual(['links']);
    });
  });

  it('지금 값을 고르면 그 연결이 줄에 들어오고 끝나며, 연결은 다시 보내지 않는다', async () => {
    const { server, editor, linkAs, stored, conflicts, choose } = openRed();
    linkAs('theirs');
    editor.editRow(0, link('mine'));
    await editor.saver.save();

    choose('current');
    await editor.saver.save();

    expect(editor.form().rows[0].sku).toEqual({ id: 'theirs', name: 'theirs' });
    expect(conflicts()).toEqual([]);
    expect(editor.saver.getHeld()).toEqual([]);
    expect(stored()).toEqual(['theirs']);
    expect(server.sent.matchings).toHaveLength(1);
  });

  it('다시 보낸 요청이 거절된 옵션도 지금 값을 고르면 끝나고 다시 보내지 않는다', async () => {
    const { server, editor, linkAs, stored, choose } = openRed('old');
    loseResponse(server.api.saveMatchings);
    editor.editRow(0, link('mine'));
    await expect(editor.saver.save()).rejects.toThrow('timeout');
    linkAs('theirs');
    await editor.saver.save();

    choose('current');
    await editor.saver.save();

    expect(server.sent.matchings).toHaveLength(2);
    expect(stored()).toEqual(['theirs']);
  });

  it('물을 때 판매 방식도 새로 읽어 옵션 전체를 견주고, 지금 값을 고르면 그 옵션은 더 보내지 않는다', async () => {
    const { server, editor, linkAs, stored, choose } = openRed();
    const [{ id }] = server.variants();
    linkAs('theirs');
    server.matchings.set(id, {
      links: [{ skuId: 'theirs', skuName: 'theirs', quantity: 1 }],
      policy: { ...DEFAULT_POLICY, discontinuing: true },
    });
    editor.editRow(0, { ...link('mine'), saleMode: 'soldOut' });
    await editor.saver.save();

    expect(editor.saver.getLinkConflicts()).toMatchObject([
      {
        row: { sku: { id: 'mine' }, saleMode: 'soldOut', discontinuing: false },
        current: {
          sku: { id: 'theirs' },
          saleMode: 'backorder',
          discontinuing: true,
        },
      },
    ]);

    choose('current');
    await editor.saver.save();

    expect(stored()).toEqual(['theirs']);
    expect(server.sent.matchings).toHaveLength(1);
    expect(server.policyOf(id)).toEqual({
      ...DEFAULT_POLICY,
      discontinuing: true,
    });
  });

  it('내가 고른 값을 고르면 지금 연결을 본 연결로 보내 저장한다', async () => {
    const { server, editor, linkAs, stored, choose } = openRed();
    linkAs('theirs');
    editor.editRow(0, link('mine'));
    await editor.saver.save();

    choose('mine');
    await editor.saver.save();

    expect(server.sent.matchings.at(-1)?.[0].expectedLinks).toEqual([
      { skuId: 'theirs', quantity: 1 },
    ]);
    expect(stored()).toEqual(['mine']);
    expect(editor.saver.getHeld()).toEqual([]);
  });

  it.each<HeldChoice>(['mine', 'current'])(
    '%s 을 고른 뒤 다른 직원이 또 바꾸면 다시 묻는다',
    async (choice) => {
      const { editor, linkAs, stored, conflicts, choose } = openRed();
      linkAs('theirs');
      editor.editRow(0, link('mine'));
      await editor.saver.save();
      choose(choice);
      linkAs('again');
      editor.editRow(0, { discontinuing: true });

      await editor.saver.save();

      expect(stored()).toEqual(['again']);
      expect(conflicts()).toEqual([
        ['again', choice === 'mine' ? 'mine' : 'theirs'],
      ]);
    }
  );

  it('줄에서 지금 연결과 같은 재고를 직접 고르면 묻지 않고 저장한다', async () => {
    const { editor, linkAs, conflicts } = openRed();
    linkAs('theirs');
    editor.editRow(0, link('mine'));
    await editor.saver.save();
    editor.editRow(0, link('theirs'));

    expect(conflicts()).toEqual([]);
    await editor.saver.save();
    expect(editor.saver.getHeld()).toEqual([]);
  });

  it('어긋난 연결을 읽는 동안 지금 값으로 돌렸으면, 먼저 보내려던 값을 다시 보내지 않는다', async () => {
    const { server, editor, linkAs, stored } = openRed('old');
    linkAs('theirs');
    editor.editRow(0, link('mine'));
    duringResponse(server.api.readMatchings, () =>
      editor.editRow(0, link('theirs'))
    );

    await editor.saver.save();
    await editor.saver.save();

    expect(server.sent.matchings.flat().map(({ links }) => links)).toEqual([
      [{ skuId: 'mine', quantity: 1 }],
    ]);
    expect(stored()).toEqual(['theirs']);
    expect(editor.form().rows[0].sku?.id).toBe('theirs');
    expect(editor.saver.getHeld()).toEqual([]);
  });

  it('어긋난 연결을 읽는 동안 또 다른 값으로 바꿨으면, 그 값으로 묻고 옛 값은 보내지 않는다', async () => {
    const { server, editor, linkAs, stored, conflicts } = openRed('old');
    linkAs('theirs');
    editor.editRow(0, link('mine'));
    duringResponse(server.api.readMatchings, () =>
      editor.editRow(0, link('third'))
    );

    await editor.saver.save();

    expect(server.sent.matchings).toHaveLength(1);
    expect(stored()).toEqual(['theirs']);
    expect(conflicts()).toEqual([['theirs', 'third']]);
  });

  it('어긋난 연결을 읽는 동안 고친 다른 옵션은 새 값으로만 보낸다', async () => {
    const { server, editor, linkAs, storedBlue } = openRed('old');
    linkAs('theirs');
    editor.editRow(0, link('mine'));
    editor.editRow(1, link('first'));
    duringResponse(server.api.readMatchings, () =>
      editor.editRow(1, link('second'))
    );

    await editor.saver.save();

    expect(storedBlue()).toEqual(['second']);
    expect(
      server.sent.matchings
        .slice(1)
        .flatMap((items) =>
          items.flatMap(({ links }) => links.map(({ skuId }) => skuId))
        )
    ).toEqual(['second']);
  });

  it('어긋난 옵션을 읽을 수 없는 거절은 저장 실패로 둔다', async () => {
    const { server, editor, conflicts } = openRed();
    server.api.saveMatchings.mockRejectedValueOnce(
      refuse('바뀐 옵션이 있어요', 'VARIANT_LINKS_CHANGED')
    );
    editor.editRow(0, link('mine'));

    await expect(editor.saver.save()).rejects.toThrow('바뀐 옵션이 있어요');
    expect(conflicts()).toEqual([]);
  });
});
