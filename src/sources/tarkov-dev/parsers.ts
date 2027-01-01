import { wikiUrlToTitle } from "../../domain/normalize.ts";
import {
  AppError,
  type ItemProperties,
  type TarkovBarter,
  type TarkovCraft,
  type TarkovHideoutStation,
  type TarkovItem,
  type TarkovMap,
  type TarkovMob,
  type TarkovPriceEntry,
  type TarkovPricePoint,
  type TarkovSeason,
  type TarkovStatus,
  type TarkovTask,
  type TarkovTrader,
  type TaskObjective,
  type WikiTitle,
} from "../../domain/types.ts";

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function schemaDrift(path: string, expected: string): never {
  throw new AppError("SCHEMA_DRIFT", `Invalid tarkov.dev payload at ${path}: expected ${expected}`, {
    hint: "Upstream json.tarkov.dev schema may have changed.",
    details: { path, expected },
  });
}

function expectRecord(value: unknown, path: string): JsonRecord {
  if (!isRecord(value)) schemaDrift(path, "object");
  return value;
}

function expectArray(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) schemaDrift(path, "array");
  return value;
}

function expectString(value: unknown, path: string): string {
  if (typeof value !== "string") schemaDrift(path, "string");
  return value;
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asOptionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asOptionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === "string");
}

function unwrapData(raw: unknown, rootPath: string): unknown {
  const root = expectRecord(raw, rootPath);
  if (!("data" in root)) schemaDrift(`${rootPath}.data`, "present");
  return root.data;
}

export function resolveText(value: string, tr: Record<string, string>): string {
  return tr[value] ?? value;
}

export function parseTranslationMap(raw: unknown): Record<string, string> {
  const data = expectRecord(unwrapData(raw, "translation"), "translation.data");
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(data)) {
    if (typeof v === "string") {
      out[k] = v;
    }
  }
  return out;
}

export interface TraderPriceOffer {
  trader: string;
  price: number;
  priceRUB: number;
  currency: string;
  currencyItem?: string;
  minTraderLevel?: number;
  taskUnlock?: string | null;
  taskUnlockName?: string | null;
  restockAmount?: number;
  buyLimit?: number;
}

export interface ParsedTarkovItem extends TarkovItem {
  wikiTitle: WikiTitle | null;
  inspectImageLink?: string;
  image512pxLink?: string;
  changeLast48h?: number;
  minLevelForFlea?: number;
  discardLimit?: number;
  categories?: string[];
  conflictingItems?: string[];
  containsItems?: unknown[];
  buyFromTrader?: TraderPriceOffer[];
  sellToTrader?: TraderPriceOffer[];
}

export interface ParsedItemsPayload {
  items: ParsedTarkovItem[];
  itemCategories: Record<string, unknown>;
  handbookCategories: Record<string, unknown>;
  fleaMarket: Record<string, unknown>;
  armorMaterials: Record<string, unknown>;
  playerLevels: unknown[];
  mastering: unknown[];
  skills: unknown[];
  specialItems: unknown[];
  settings: Record<string, unknown>;
  fallbackWarning?: string;
}

const KNOWN_PROPERTY_TYPES = new Set<string>([
  "ItemPropertiesAmmo",
  "ItemPropertiesArmor",
  "ItemPropertiesArmorAttachment",
  "ItemPropertiesBackpack",
  "ItemPropertiesBarrel",
  "ItemPropertiesChestRig",
  "ItemPropertiesContainer",
  "ItemPropertiesFoodDrink",
  "ItemPropertiesGlasses",
  "ItemPropertiesGrenade",
  "ItemPropertiesHeadphone",
  "ItemPropertiesHeadwear",
  "ItemPropertiesHelmet",
  "ItemPropertiesInfoContent",
  "ItemPropertiesKey",
  "ItemPropertiesMagazine",
  "ItemPropertiesMedKit",
  "ItemPropertiesMedicalItem",
  "ItemPropertiesMelee",
  "ItemPropertiesNightVision",
  "ItemPropertiesPainkiller",
  "ItemPropertiesPreset",
  "ItemPropertiesResource",
  "ItemPropertiesScope",
  "ItemPropertiesStim",
  "ItemPropertiesSurgicalKit",
  "ItemPropertiesWeapon",
  "ItemPropertiesWeaponMod",
]);

function parseItemProperties(raw: unknown): ItemProperties {
  if (raw === null || raw === undefined) return null;
  if (!isRecord(raw)) return null;
  const propType = typeof raw.propertiesType === "string" ? raw.propertiesType : undefined;
  if (propType && KNOWN_PROPERTY_TYPES.has(propType)) {
    return raw as ItemProperties;
  }
  return {
    ...raw,
    propertiesType: "Unknown",
    rawPropertiesType: propType,
  };
}

function parseTraderOffers(raw: unknown): TraderPriceOffer[] {
  if (!Array.isArray(raw)) return [];
  const offers: TraderPriceOffer[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const trader = asOptionalString(entry.trader);
    const price = asOptionalNumber(entry.price);
    const priceRUB = asOptionalNumber(entry.priceRUB);
    const currency = asOptionalString(entry.currency);
    if (!trader || price === undefined || priceRUB === undefined || !currency) continue;
    offers.push({
      trader,
      price,
      priceRUB,
      currency,
      currencyItem: asOptionalString(entry.currencyItem),
      minTraderLevel: asOptionalNumber(entry.minTraderLevel),
      taskUnlock: typeof entry.taskUnlock === "string" ? entry.taskUnlock : null,
      restockAmount: asOptionalNumber(entry.restockAmount),
      buyLimit: asOptionalNumber(entry.buyLimit),
    });
  }
  return offers;
}

export function parseItemsPayload(
  raw: unknown,
  tr: Record<string, string>,
): ParsedItemsPayload {
  const data = expectRecord(unwrapData(raw, "items"), "items.data");
  const rawItems = expectRecord(data.items, "items.data.items");
  const itemCategories = isRecord(data.itemCategories) ? data.itemCategories : {};
  const handbookCategories = isRecord(data.handbookCategories) ? data.handbookCategories : {};
  const fleaMarket = isRecord(data.fleaMarket) ? data.fleaMarket : {};
  const armorMaterials = isRecord(data.armorMaterials) ? data.armorMaterials : {};
  const playerLevels = Array.isArray(data.playerLevels) ? data.playerLevels : [];
  const mastering = Array.isArray(data.mastering) ? data.mastering : [];
  const skills = Array.isArray(data.skills) ? data.skills : [];
  const specialItems = Array.isArray(data.specialItems) ? data.specialItems : [];
  const settings = isRecord(data.settings) ? data.settings : {};

  const items: ParsedTarkovItem[] = [];
  let untranslatedCount = 0;

  for (const [idKey, value] of Object.entries(rawItems)) {
    const rec = expectRecord(value, `items.data.items.${idKey}`);
    const id = asOptionalString(rec.id) ?? idKey;
    const rawName = asOptionalString(rec.name) ?? id;
    const name = resolveText(rawName, tr);
    if (name === rawName && rawName.endsWith(" Name")) {
      untranslatedCount++;
    }
    const rawShortName = asOptionalString(rec.shortName);
    const shortName = rawShortName ? resolveText(rawShortName, tr) : undefined;
    const rawDesc = asOptionalString(rec.description);
    const description = rawDesc ? resolveText(rawDesc, tr) : undefined;
    const wikiLink = asOptionalString(rec.wikiLink);
    const wikiTitle = wikiLink ? wikiUrlToTitle(wikiLink) : null;

    const buyFromTrader = parseTraderOffers(rec.buyFromTrader);
    const sellToTrader = parseTraderOffers(rec.sellToTrader);
    const categories = asStringArray(rec.categories);
    const firstCatId = categories[0];
    let category: { id?: string; name: string } | undefined;
    if (firstCatId && isRecord(itemCategories[firstCatId])) {
      const catRec = itemCategories[firstCatId] as JsonRecord;
      const catRawName = asOptionalString(catRec.name) ?? firstCatId;
      category = { id: firstCatId, name: resolveText(catRawName, tr) };
    }

    items.push({
      id,
      name,
      shortName,
      normalizedName: asOptionalString(rec.normalizedName),
      description,
      basePrice: asOptionalNumber(rec.basePrice),
      avg24hPrice: asOptionalNumber(rec.avg24hPrice),
      lastLowPrice: asOptionalNumber(rec.lastLowPrice),
      low24hPrice: asOptionalNumber(rec.low24hPrice),
      high24hPrice: asOptionalNumber(rec.high24hPrice),
      changeLast48h: asOptionalNumber(rec.changeLast48h),
      changeLast48hPercent: asOptionalNumber(rec.changeLast48hPercent),
      minLevelForFlea: asOptionalNumber(rec.minLevelForFlea),
      discardLimit: asOptionalNumber(rec.discardLimit),
      weight: asOptionalNumber(rec.weight),
      width: asOptionalNumber(rec.width),
      height: asOptionalNumber(rec.height),
      types: asStringArray(rec.types),
      categories,
      category,
      wikiLink,
      wikiTitle,
      iconLink: asOptionalString(rec.iconLink),
      inspectImageLink: asOptionalString(rec.inspectImageLink),
      image512pxLink: asOptionalString(rec.image512pxLink),
      link: asOptionalString(rec.link),
      properties: parseItemProperties(rec.properties),
      conflictingItems: asStringArray(rec.conflictingItems),
      containsItems: Array.isArray(rec.containsItems) ? rec.containsItems : [],
      buyFromTrader,
      sellToTrader,
      buyFor: buyFromTrader.map((o) => ({
        vendor: { name: o.trader },
        price: o.price,
        currency: o.currency,
        priceRUB: o.priceRUB,
      })),
      sellFor: sellToTrader.map((o) => ({
        vendor: { name: o.trader },
        price: o.price,
        currency: o.currency,
        priceRUB: o.priceRUB,
      })),
    });
  }

  const result: ParsedItemsPayload = {
    items,
    itemCategories,
    handbookCategories,
    fleaMarket,
    armorMaterials,
    playerLevels,
    mastering,
    skills,
    specialItems,
    settings,
  };

  if (items.length > 0 && untranslatedCount === items.length) {
    result.fallbackWarning =
      "Translation map did not resolve item names; raw BSG localization keys are shown.";
  }

  return result;
}

export interface ParsedQuestItem {
  id: string;
  name: string;
  shortName?: string;
  description?: string;
  normalizedName?: string;
  width?: number;
  height?: number;
  iconLink?: string;
}

export interface ParsedAchievement {
  id: string;
  name: string;
  description?: string;
  normalizedName?: string;
  hidden?: boolean;
  side?: string;
  rarity?: string;
  playersCompletedPercent?: number;
  imageLink?: string;
}

export interface ParsedPrestige {
  id: string;
  name: string;
  prestigeLevel?: number;
  conditions?: unknown[];
  rewards?: unknown;
  iconLink?: string;
  imageLink?: string;
}

export interface ParsedTasksPayload {
  tasks: TarkovTask[];
  questItems: ParsedQuestItem[];
  achievements: ParsedAchievement[];
  prestige: ParsedPrestige[];
  warnings: string[];
}

function parseTaskObjective(raw: unknown, tr: Record<string, string>): TaskObjective | null {
  if (!isRecord(raw)) return null;
  const rawDesc = asOptionalString(raw.description) ?? asOptionalString(raw.id) ?? "";
  const description = resolveText(rawDesc, tr);
  const type = asOptionalString(raw.type) ?? "custom";
  const maps = Array.isArray(raw.maps)
    ? raw.maps
        .filter((m): m is string => typeof m === "string")
        .map((id) => ({ id, name: resolveText(id, tr) }))
    : undefined;

  return {
    ...raw,
    id: asOptionalString(raw.id),
    description,
    optional: asOptionalBoolean(raw.optional),
    maps,
    type,
  } as TaskObjective;
}

export function parseTasksPayload(
  raw: unknown,
  tr: Record<string, string>,
): ParsedTasksPayload {
  const data = expectRecord(unwrapData(raw, "tasks"), "tasks.data");
  const rawTasks = expectRecord(data.tasks, "tasks.data.tasks");
  const rawQuestItems = isRecord(data.questItems) ? data.questItems : {};
  const rawAchievements = isRecord(data.achievements) ? data.achievements : {};
  const rawPrestige = Array.isArray(data.prestige) ? data.prestige : [];

  const tasks: TarkovTask[] = [];
  let kappaCount = 0;
  let lightkeeperCount = 0;

  for (const [idKey, value] of Object.entries(rawTasks)) {
    const rec = expectRecord(value, `tasks.data.tasks.${idKey}`);
    const id = asOptionalString(rec.id) ?? idKey;
    const name = resolveText(asOptionalString(rec.name) ?? id, tr);
    const traderId = asOptionalString(rec.trader) ?? "";
    const mapId = asOptionalString(rec.map);
    const kappaRequired = asOptionalBoolean(rec.kappaRequired) ?? false;
    const lightkeeperRequired = asOptionalBoolean(rec.lightkeeperRequired) ?? false;

    if (kappaRequired) kappaCount++;
    if (lightkeeperRequired) lightkeeperCount++;

    const objectives = Array.isArray(rec.objectives)
      ? rec.objectives
          .map((obj) => parseTaskObjective(obj, tr))
          .filter((obj): obj is TaskObjective => obj !== null)
      : [];

    const taskRequirements = Array.isArray(rec.taskRequirements)
      ? rec.taskRequirements
          .filter(isRecord)
          .map((req) => {
            const reqTaskId = asOptionalString(req.task) ?? "";
            return {
              task: { id: reqTaskId, name: resolveText(reqTaskId, tr) },
              status: asStringArray(req.status),
            };
          })
      : [];

    const neededKeys = Array.isArray(rec.neededKeys)
      ? rec.neededKeys
          .filter(isRecord)
          .map((nk) => ({
            keys: asStringArray(nk.keys).map((k) => ({ id: k, name: resolveText(k, tr) })),
            map: asOptionalString(nk.map)
              ? { id: nk.map as string, name: resolveText(nk.map as string, tr) }
              : undefined,
          }))
      : [];

    tasks.push({
      id,
      name,
      normalizedName: asOptionalString(rec.normalizedName),
      trader: { id: traderId, name: resolveText(traderId, tr) },
      map: mapId ? { id: mapId, name: resolveText(mapId, tr) } : null,
      experience: asOptionalNumber(rec.experience),
      minPlayerLevel: asOptionalNumber(rec.minPlayerLevel),
      kappaRequired,
      lightkeeperRequired,
      wikiLink: asOptionalString(rec.wikiLink),
      taskRequirements,
      objectives,
      neededKeys,
    });
  }

  const questItems: ParsedQuestItem[] = [];
  for (const [idKey, value] of Object.entries(rawQuestItems)) {
    if (!isRecord(value)) continue;
    const id = asOptionalString(value.id) ?? idKey;
    const rawShort = asOptionalString(value.shortName);
    const rawDesc = asOptionalString(value.description);
    questItems.push({
      id,
      name: resolveText(asOptionalString(value.name) ?? id, tr),
      shortName: rawShort ? resolveText(rawShort, tr) : undefined,
      description: rawDesc ? resolveText(rawDesc, tr) : undefined,
      normalizedName: asOptionalString(value.normalizedName),
      width: asOptionalNumber(value.width),
      height: asOptionalNumber(value.height),
      iconLink: asOptionalString(value.iconLink),
    });
  }

  const achievements: ParsedAchievement[] = [];
  for (const [idKey, value] of Object.entries(rawAchievements)) {
    if (!isRecord(value)) continue;
    const id = asOptionalString(value.id) ?? idKey;
    const rawDesc = asOptionalString(value.description);
    achievements.push({
      id,
      name: resolveText(asOptionalString(value.name) ?? id, tr),
      description: rawDesc ? resolveText(rawDesc, tr) : undefined,
      normalizedName: asOptionalString(value.normalizedName),
      hidden: asOptionalBoolean(value.hidden),
      side: asOptionalString(value.side),
      rarity: asOptionalString(value.rarity),
      playersCompletedPercent: asOptionalNumber(value.playersCompletedPercent),
      imageLink: asOptionalString(value.imageLink),
    });
  }

  const prestige: ParsedPrestige[] = [];
  for (const value of rawPrestige) {
    if (!isRecord(value)) continue;
    const id = asOptionalString(value.id) ?? "";
    prestige.push({
      id,
      name: resolveText(asOptionalString(value.name) ?? id, tr),
      prestigeLevel: asOptionalNumber(value.prestigeLevel),
      conditions: Array.isArray(value.conditions) ? value.conditions : undefined,
      rewards: value.rewards,
      iconLink: asOptionalString(value.iconLink),
      imageLink: asOptionalString(value.imageLink),
    });
  }

  const warnings: string[] = [];
  if (tasks.length >= 100 && (kappaCount < 50 || lightkeeperCount === 0)) {
    warnings.push(
      `tarkov.dev kappaRequired/lightkeeperRequired flags are incomplete (${kappaCount}/${tasks.length} kappa, ${lightkeeperCount}/${tasks.length} lightkeeper); cross-check Fandom wiki with --with-guide.`,
    );
  }

  return { tasks, questItems, achievements, prestige, warnings };
}

export interface ParsedMapsPayload {
  maps: TarkovMap[];
  mobs: TarkovMob[];
  lootContainers: Record<string, unknown>;
  stationaryWeapons: Record<string, unknown>;
  goonReports: unknown[];
}

export function parseMapsPayload(
  raw: unknown,
  tr: Record<string, string>,
): ParsedMapsPayload {
  const data = expectRecord(unwrapData(raw, "maps"), "maps.data");
  const rawMaps = expectRecord(data.maps, "maps.data.maps");
  const rawMobs = isRecord(data.mobs) ? data.mobs : {};
  const lootContainers = isRecord(data.lootContainers) ? data.lootContainers : {};
  const stationaryWeapons = isRecord(data.stationaryWeapons) ? data.stationaryWeapons : {};
  const goonReports = Array.isArray(data.goonReports) ? data.goonReports : [];

  const maps: TarkovMap[] = [];
  for (const [idKey, value] of Object.entries(rawMaps)) {
    const rec = expectRecord(value, `maps.data.maps.${idKey}`);
    const id = asOptionalString(rec.id) ?? idKey;
    const rawDesc = asOptionalString(rec.description);

    const bosses = Array.isArray(rec.bosses)
      ? rec.bosses.filter(isRecord).map((b) => {
          const mobId = asOptionalString(b.mob) ?? "";
          const spawnLocations = Array.isArray(b.spawnLocations)
            ? b.spawnLocations.filter(isRecord).map((loc) => ({
                name: resolveText(asOptionalString(loc.name) ?? "", tr),
                chance: asOptionalNumber(loc.chance) ?? 0,
              }))
            : undefined;
          return {
            boss: { id: mobId || undefined, name: resolveText(mobId, tr) },
            spawnChance: asOptionalNumber(b.spawnChance) ?? 0,
            spawnLocations,
          };
        })
      : [];

    const extracts = Array.isArray(rec.extracts)
      ? rec.extracts.filter(isRecord).map((ex) => ({
          id: asOptionalString(ex.id),
          name: resolveText(asOptionalString(ex.name) ?? "", tr),
          faction: asOptionalString(ex.faction),
        }))
      : [];

    const spawns = Array.isArray(rec.spawns)
      ? rec.spawns.filter(isRecord).map((sp) => ({
          zoneName: asOptionalString(sp.zoneName),
          sides: asStringArray(sp.sides),
        }))
      : [];

    const locks = Array.isArray(rec.locks)
      ? rec.locks.filter(isRecord).map((lk) => {
          const pos = isRecord(lk.position)
            ? {
                x: asOptionalNumber(lk.position.x) ?? 0,
                y: asOptionalNumber(lk.position.y) ?? 0,
                z: asOptionalNumber(lk.position.z) ?? 0,
              }
            : undefined;
          return {
            id: asOptionalString(lk.id),
            lockType: asOptionalString(lk.lockType),
            key: asOptionalString(lk.key),
            needsPower: asOptionalBoolean(lk.needsPower),
            position: pos,
          };
        })
      : [];

    const switches = Array.isArray(rec.switches) ? rec.switches.filter(isRecord) : [];
    const transits = Array.isArray(rec.transits) ? rec.transits.filter(isRecord) : [];
    const hazards = Array.isArray(rec.hazards) ? rec.hazards.filter(isRecord) : [];
    const btrStops = Array.isArray(rec.btrStops) ? rec.btrStops.filter(isRecord) : [];
    const padlocks = Array.isArray(rec.padlocks) ? rec.padlocks.filter(isRecord) : [];

    maps.push({
      id,
      name: resolveText(asOptionalString(rec.name) ?? id, tr),
      normalizedName: asOptionalString(rec.normalizedName),
      wiki: asOptionalString(rec.wiki),
      description: rawDesc ? resolveText(rawDesc, tr) : undefined,
      players: asOptionalString(rec.players),
      raidDuration: asOptionalNumber(rec.raidDuration),
      enemies: asStringArray(rec.enemies).map((e) => resolveText(e, tr)),
      bosses,
      extracts,
      spawns,
      locks,
      switches,
      transits,
      hazards,
      btrStops,
      padlocks,
    });
  }

  const mobs: TarkovMob[] = [];
  for (const [idKey, value] of Object.entries(rawMobs)) {
    if (!isRecord(value)) continue;
    const id = asOptionalString(value.id) ?? idKey;
    const health = Array.isArray(value.health)
      ? value.health.filter(isRecord).map((h) => ({
          id: asOptionalString(h.id) ?? "",
          max: asOptionalNumber(h.max) ?? 0,
        }))
      : undefined;
    const equipment = Array.isArray(value.equipment)
      ? value.equipment.filter(isRecord).map((eq) => {
          const itemId = asOptionalString(eq.item) ?? "";
          return {
            item: { id: itemId, name: resolveText(itemId, tr) },
            count: asOptionalNumber(eq.count),
          };
        })
      : undefined;
    const items = Array.isArray(value.items)
      ? value.items
          .map((it) => {
            if (typeof it === "string") return { id: it, name: resolveText(it, tr) };
            if (isRecord(it)) {
              const itemId = asOptionalString(it.id) ?? asOptionalString(it.item) ?? "";
              return { id: itemId, name: resolveText(itemId, tr) };
            }
            return null;
          })
          .filter((x): x is { id: string; name: string } => x !== null)
      : undefined;

    mobs.push({
      id,
      name: resolveText(asOptionalString(value.name) ?? id, tr),
      normalizedName: asOptionalString(value.normalizedName),
      health,
      equipment,
      items,
      wikiLink: asOptionalString(value.wikiLink),
    });
  }

  return { maps, mobs, lootContainers, stationaryWeapons, goonReports };
}

export function parseTradersPayload(
  raw: unknown,
  tr: Record<string, string>,
): TarkovTrader[] {
  const data = expectRecord(unwrapData(raw, "traders"), "traders.data");
  const traders: TarkovTrader[] = [];

  for (const [idKey, value] of Object.entries(data)) {
    const rec = expectRecord(value, `traders.data.${idKey}`);
    const id = asOptionalString(rec.id) ?? idKey;
    const rawDesc = asOptionalString(rec.description);
    const currencyId = asOptionalString(rec.currency);

    const levels = Array.isArray(rec.levels)
      ? rec.levels.filter(isRecord).map((lv) => ({
          level: asOptionalNumber(lv.level) ?? 0,
          requiredPlayerLevel: asOptionalNumber(lv.requiredPlayerLevel) ?? 0,
          requiredReputation: asOptionalNumber(lv.requiredReputation) ?? 0,
          requiredCommerce: asOptionalNumber(lv.requiredCommerce) ?? 0,
        }))
      : [];

    traders.push({
      id,
      name: resolveText(asOptionalString(rec.name) ?? id, tr),
      normalizedName: asOptionalString(rec.normalizedName),
      description: rawDesc ? resolveText(rawDesc, tr) : undefined,
      resetTime: asOptionalString(rec.resetTime),
      currency: currencyId ? { id: currencyId, name: resolveText(currencyId, tr) } : undefined,
      levels,
    });
  }

  return traders;
}

export function parseHideoutPayload(
  raw: unknown,
  tr: Record<string, string>,
): TarkovHideoutStation[] {
  const data = expectRecord(unwrapData(raw, "hideout"), "hideout.data");
  const stations: TarkovHideoutStation[] = [];

  for (const [idKey, value] of Object.entries(data)) {
    const rec = expectRecord(value, `hideout.data.${idKey}`);
    const id = asOptionalString(rec.id) ?? idKey;

    const levels = Array.isArray(rec.levels)
      ? rec.levels.filter(isRecord).map((lv) => {
          const rawDesc = asOptionalString(lv.description);
          const itemRequirements = Array.isArray(lv.itemRequirements)
            ? lv.itemRequirements.filter(isRecord).map((req) => {
                const itemId = asOptionalString(req.item) ?? "";
                return {
                  item: { id: itemId, name: resolveText(itemId, tr) },
                  count: asOptionalNumber(req.count) ?? 0,
                };
              })
            : [];
          const stationLevelRequirements = Array.isArray(lv.stationLevelRequirements)
            ? lv.stationLevelRequirements.filter(isRecord).map((req) => {
                const stId = asOptionalString(req.station) ?? "";
                return {
                  station: { id: stId, name: resolveText(stId, tr) },
                  level: asOptionalNumber(req.level) ?? 0,
                };
              })
            : [];
          const traderRequirements = Array.isArray(lv.traderRequirements)
            ? lv.traderRequirements.filter(isRecord).map((req) => {
                const traderId = asOptionalString(req.trader) ?? "";
                return {
                  trader: { id: traderId, name: resolveText(traderId, tr) },
                  level: asOptionalNumber(req.value) ?? asOptionalNumber(req.level) ?? 0,
                };
              })
            : [];

          return {
            level: asOptionalNumber(lv.level) ?? 0,
            constructionTime: asOptionalNumber(lv.constructionTime) ?? 0,
            description: rawDesc ? resolveText(rawDesc, tr) : undefined,
            itemRequirements,
            stationLevelRequirements,
            traderRequirements,
          };
        })
      : [];

    stations.push({
      id,
      name: resolveText(asOptionalString(rec.name) ?? id, tr),
      normalizedName: asOptionalString(rec.normalizedName),
      levels,
    });
  }

  return stations;
}

function parseItemCountList(raw: unknown): Array<{ item: { id: string; name: string }; count: number }> {
  if (!Array.isArray(raw)) return [];
  const out: Array<{ item: { id: string; name: string }; count: number }> = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const itemId = asOptionalString(entry.item);
    if (!itemId) continue;
    out.push({
      item: { id: itemId, name: itemId },
      count: asOptionalNumber(entry.count) ?? 1,
    });
  }
  return out;
}

export function parseBartersPayload(raw: unknown): TarkovBarter[] {
  const data = expectArray(unwrapData(raw, "barters"), "barters.data");
  const barters: TarkovBarter[] = [];

  for (let i = 0; i < data.length; i++) {
    const rec = expectRecord(data[i], `barters.data[${i}]`);
    const id = expectString(rec.id, `barters.data[${i}].id`);
    const traderId = expectString(rec.trader, `barters.data[${i}].trader`);
    const taskUnlockId = asOptionalString(rec.taskUnlock);
    const offered = isRecord(rec.offeredItem) ? rec.offeredItem : null;
    const rewardItems = offered && typeof offered.item === "string"
      ? [{ item: { id: offered.item, name: offered.item }, count: asOptionalNumber(offered.count) ?? 1 }]
      : parseItemCountList(rec.rewardItems);

    barters.push({
      id,
      trader: { id: traderId, name: traderId },
      level: asOptionalNumber(rec.minTraderLevel) ?? asOptionalNumber(rec.level) ?? 1,
      taskUnlock: taskUnlockId ? { id: taskUnlockId, name: taskUnlockId } : null,
      requiredItems: parseItemCountList(rec.requiredItems),
      rewardItems,
    });
  }

  return barters;
}

export function parseCraftsPayload(raw: unknown): TarkovCraft[] {
  const data = expectArray(unwrapData(raw, "crafts"), "crafts.data");
  const crafts: TarkovCraft[] = [];

  for (let i = 0; i < data.length; i++) {
    const rec = expectRecord(data[i], `crafts.data[${i}]`);
    const id = expectString(rec.id, `crafts.data[${i}].id`);
    const stationId = expectString(rec.station, `crafts.data[${i}].station`);
    const taskUnlockId = asOptionalString(rec.taskUnlock);
    const product = isRecord(rec.productItem) ? rec.productItem : null;
    const rewardItems = product && typeof product.item === "string"
      ? [{ item: { id: product.item, name: product.item }, count: asOptionalNumber(product.count) ?? 1 }]
      : parseItemCountList(rec.rewardItems);

    crafts.push({
      id,
      station: { id: stationId, name: stationId },
      level: asOptionalNumber(rec.level) ?? 1,
      duration: asOptionalNumber(rec.duration) ?? 0,
      taskUnlock: taskUnlockId ? { id: taskUnlockId, name: taskUnlockId } : null,
      requiredItems: parseItemCountList(rec.requiredItems),
      rewardItems,
    });
  }

  return crafts;
}

export interface ParsedPricesPayload {
  currencies: Record<string, string>;
  prices: Record<string, Record<string, TarkovPriceEntry>>;
}

export function parsePricesPayload(raw: unknown): ParsedPricesPayload {
  const data = expectRecord(unwrapData(raw, "prices"), "prices.data");
  const rawCurrencies = isRecord(data.currencies) ? data.currencies : {};
  const rawPrices = expectRecord(data.prices, "prices.data.prices");

  const currencies: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawCurrencies)) {
    if (typeof v === "string") currencies[k] = v;
  }

  const prices: Record<string, Record<string, TarkovPriceEntry>> = {};
  for (const [itemId, byCurrency] of Object.entries(rawPrices)) {
    if (!isRecord(byCurrency)) continue;
    const currencyMap: Record<string, TarkovPriceEntry> = {};
    for (const [currency, entry] of Object.entries(byCurrency)) {
      if (!isRecord(entry)) continue;
      const lastLowPrice = asOptionalNumber(entry.lastLowPrice) ?? 0;
      currencyMap[currency] = {
        itemId,
        currency,
        price: lastLowPrice,
        priceRUB: lastLowPrice,
        avg24hPrice: asOptionalNumber(entry.avg24hPrice),
        low24hPrice: asOptionalNumber(entry.low24hPrice),
        high24hPrice: asOptionalNumber(entry.high24hPrice),
        fetchedAt: asOptionalString(entry.lastScan) ?? "",
      };
    }
    prices[itemId] = currencyMap;
  }

  return { currencies, prices };
}

export function parsePriceHistoryPayload(raw: unknown): TarkovPricePoint[] {
  const data = expectArray(unwrapData(raw, "priceHistory"), "priceHistory.data");
  const points: TarkovPricePoint[] = [];

  for (let i = 0; i < data.length; i++) {
    const rec = expectRecord(data[i], `priceHistory.data[${i}]`);
    const price = asOptionalNumber(rec.price);
    const timestamp = asOptionalNumber(rec.timestamp);
    if (price === undefined || timestamp === undefined) {
      schemaDrift(`priceHistory.data[${i}]`, "object with numeric price and timestamp");
    }
    points.push({
      price,
      priceMin: asOptionalNumber(rec.priceMin),
      timestamp,
    });
  }

  return points;
}

function parseStatusEntry(raw: unknown): { name: string; message?: string; status: number; statusCode?: string } | undefined {
  if (!isRecord(raw)) return undefined;
  const name = asOptionalString(raw.name);
  const status = asOptionalNumber(raw.status);
  if (!name || status === undefined) return undefined;
  return {
    name,
    message: asOptionalString(raw.message),
    status,
    statusCode: asOptionalString(raw.statusCode),
  };
}

export function parseStatusPayload(raw: unknown): TarkovStatus {
  const root = expectRecord(raw, "status");
  const data = isRecord(root.data) ? root.data : root;

  const generalStatus = parseStatusEntry(data.generalStatus);
  const currentStatuses = Array.isArray(data.currentStatuses)
    ? data.currentStatuses
        .map(parseStatusEntry)
        .filter((s): s is NonNullable<typeof s> => s !== undefined)
    : undefined;
  const messages = Array.isArray(data.messages)
    ? data.messages.filter(isRecord).map((m) => ({
        time: asOptionalString(m.time) ?? "",
        type: asOptionalNumber(m.type) ?? 0,
        content: asOptionalString(m.content) ?? "",
        solveTime: typeof m.solveTime === "string" ? m.solveTime : null,
      }))
    : undefined;

  if (!generalStatus && !currentStatuses && !messages) {
    schemaDrift("status", "generalStatus, currentStatuses, or messages");
  }

  return { generalStatus, currentStatuses, messages };
}

export function parseSeasonPayload(
  raw: unknown,
  tr: Record<string, string>,
): TarkovSeason {
  const data = expectRecord(unwrapData(raw, "season"), "season.data");
  const rawName = expectString(data.name, "season.data.name");
  const startMs = asOptionalNumber(data.start);
  const endMs = asOptionalNumber(data.end);

  const translatePerkList = (list: unknown): unknown => {
    if (!Array.isArray(list)) return list;
    return list.map((p) => {
      if (!isRecord(p)) return p;
      const rawPerkName = asOptionalString(p.name);
      const rawPerkDesc = asOptionalString(p.description);
      return {
        ...p,
        ...(rawPerkName !== undefined ? { name: resolveText(rawPerkName, tr) } : {}),
        ...(rawPerkDesc !== undefined ? { description: resolveText(rawPerkDesc, tr) } : {}),
      };
    });
  };

  const perks = isRecord(data.perks)
    ? {
        ...data.perks,
        ...(data.perks.common !== undefined ? { common: translatePerkList(data.perks.common) } : {}),
        ...(data.perks.personal !== undefined ? { personal: translatePerkList(data.perks.personal) } : {}),
      }
    : data.perks;

  return {
    ...data,
    ...(perks !== undefined ? { perks } : {}),
    name: resolveText(rawName, tr),
    startDate:
      asOptionalString(data.startDate) ??
      (startMs !== undefined ? new Date(startMs).toISOString() : undefined),
    endDate:
      asOptionalString(data.endDate) ??
      (endMs !== undefined ? new Date(endMs).toISOString() : undefined),
  };
}
