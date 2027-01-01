import { DEFAULT_USER_AGENT } from "../version.ts";

declare const brandSymbol: unique symbol;

type Brand<T, Name extends string> = T & { readonly [brandSymbol]: Name };

export type BsgId = Brand<string, "BsgId">;
export type GameVersion = Brand<string, "GameVersion">;
export type WikiTitle = Brand<string, "WikiTitle">;
export type ETag = Brand<string, "ETag">;

const BSG_ID_RE = /^[0-9a-f]{24}$/;
const GAME_VERSION_RE = /^\d+(?:\.\d+)+$/;

export function isBsgId(value: string): value is BsgId {
  return BSG_ID_RE.test(value);
}

export function asBsgId(value: string): BsgId {
  if (!isBsgId(value)) {
    throw new AppError("USAGE", `Invalid BSG ID: ${value}`);
  }
  return value;
}

export function asGameVersion(value: string): GameVersion {
  const trimmed = value.trim();
  if (!GAME_VERSION_RE.test(trimmed)) {
    throw new AppError("USAGE", `Invalid game version: ${value}`);
  }
  return trimmed as GameVersion;
}

export function asWikiTitle(value: string): WikiTitle {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new AppError("USAGE", "Wiki title cannot be empty");
  }
  return trimmed as WikiTitle;
}

export function asETag(value: string): ETag {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new AppError("USAGE", "ETag cannot be empty");
  }
  return trimmed as ETag;
}

export const GAME_MODES = ["regular", "pve", "pvp-season"] as const;
export type GameMode = (typeof GAME_MODES)[number];

export const TARKOV_LANGS = [
  "cs",
  "de",
  "en",
  "es",
  "es-mx",
  "fr",
  "hu",
  "id",
  "it",
  "ja",
  "ko",
  "pl",
  "pt",
  "ro",
  "ru",
  "sk",
  "th",
  "tr",
  "vn",
  "zh",
] as const;
export type TarkovLang = (typeof TARKOV_LANGS)[number];

export const FANDOM_WIKI_LANGS = [
  "en",
  "cs",
  "de",
  "es",
  "fr",
  "ko",
  "pl",
  "pt-br",
  "ru",
  "zh",
] as const;
export type FandomWikiLang = (typeof FANDOM_WIKI_LANGS)[number];

export const OUTPUT_FORMATS = ["json", "md", "tsv"] as const;
export type OutputFormat = (typeof OUTPUT_FORMATS)[number];

export const VOLATILITY_TIERS = [
  "static-patch",
  "season",
  "economy-live",
  "wiki-content",
  "wiki-map",
] as const;
export type VolatilityTier = (typeof VOLATILITY_TIERS)[number];

export const ENTITY_KINDS = [
  "item",
  "task",
  "quest_item",
  "achievement",
  "prestige",
  "map",
  "mob",
  "trader",
  "hideout",
  "barter",
  "craft",
] as const;
export type EntityKind = (typeof ENTITY_KINDS)[number];

export const LOOKUP_KINDS = [
  "item",
  "task",
  "key",
  "map",
  "trader",
  "boss",
  "hideout",
  "barter",
  "craft",
  "guide",
  "status",
  "season",
  "search",
] as const;
export type LookupKind = (typeof LOOKUP_KINDS)[number];

export const SOURCE_KINDS = ["tarkov-dev", "fandom"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export const ERROR_CODES = [
  "USAGE",
  "NOT_FOUND",
  "AMBIGUOUS",
  "OFFLINE_MISS",
  "RATE_LIMITED",
  "UPSTREAM_ERROR",
  "SCHEMA_DRIFT",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const EXIT_CODES = {
  OK: 0,
  UPSTREAM: 1,
  USAGE: 2,
  NOT_FOUND: 3,
  AMBIGUOUS: 4,
} as const;

export function exitCodeForError(code: ErrorCode): number {
  switch (code) {
    case "UPSTREAM_ERROR":
    case "RATE_LIMITED":
    case "SCHEMA_DRIFT":
      return EXIT_CODES.UPSTREAM;
    case "USAGE":
      return EXIT_CODES.USAGE;
    case "NOT_FOUND":
    case "OFFLINE_MISS":
      return EXIT_CODES.NOT_FOUND;
    case "AMBIGUOUS":
      return EXIT_CODES.AMBIGUOUS;
    default: {
      const _exhaustive: never = code;
      return _exhaustive;
    }
  }
}

const LANG_TO_WIKI_LANG: Record<TarkovLang, FandomWikiLang> = {
  cs: "cs",
  de: "de",
  en: "en",
  es: "es",
  "es-mx": "es",
  fr: "fr",
  hu: "en",
  id: "en",
  it: "en",
  ja: "en",
  ko: "ko",
  pl: "pl",
  pt: "pt-br",
  ro: "en",
  ru: "ru",
  sk: "en",
  th: "en",
  tr: "en",
  vn: "en",
  zh: "zh",
};

export function mapLangToWikiLang(lang: TarkovLang): FandomWikiLang {
  return LANG_TO_WIKI_LANG[lang];
}

export const WIKI_LANG_SPARSE = new Set<FandomWikiLang>(["pt-br", "es", "pl"]);

export interface SourceMeta {
  source: SourceKind;
  endpoint?: string;
  tier: VolatilityTier;
  fetchedAt: string;
  stale: boolean;
  gameVersion?: GameVersion;
  etag?: ETag;
  url?: string;
  fallbackFrom?: FandomWikiLang;
}

export interface BatchItemError {
  query: string;
  code: Extract<ErrorCode, "NOT_FOUND" | "AMBIGUOUS">;
  message: string;
  candidates?: Array<{ id: string; name: string; kind?: string }>;
  nextCommand?: string;
}

export interface LookupResult<T> {
  kind: LookupKind;
  mode: GameMode;
  lang: TarkovLang;
  query: string;
  data: T;
  sources: SourceMeta[];
  warnings?: string[];
  errors?: BatchItemError[];
}

export interface CliError {
  code: ErrorCode;
  message: string;
  hint?: string;
  nextCommand?: string;
  candidates?: Array<{ id: string; name: string; kind?: string }>;
  details?: Record<string, unknown>;
}

export class AppError extends Error {
  readonly payload: CliError;

  constructor(
    code: ErrorCode,
    message: string,
    options?: Omit<CliError, "code" | "message">,
  ) {
    super(message);
    this.name = "AppError";
    this.payload = {
      code,
      message,
      ...options,
    };
  }

  get code(): ErrorCode {
    return this.payload.code;
  }

  get exitCode(): number {
    return exitCodeForError(this.payload.code);
  }
}

export interface UserConfig {
  mode: GameMode;
  lang: TarkovLang;
  format: OutputFormat;
  cacheDir: string;
  offline: boolean;
  userAgent: string;
}

export const DEFAULT_CONFIG: Omit<UserConfig, "cacheDir"> = {
  mode: "regular",
  lang: "en",
  format: "md",
  offline: false,
  userAgent: DEFAULT_USER_AGENT,
};

interface BaseItemProperties {
  [key: string]: unknown;
}

export interface ItemPropertiesAmmo extends BaseItemProperties {
  propertiesType: "ItemPropertiesAmmo";
  caliber?: string;
  damage?: number;
  penetrationPower?: number;
  armorDamage?: number;
  projectileCount?: number;
  initialSpeed?: number;
  tracer?: boolean;
  fragmentationChance?: number;
  ricochetChance?: number;
  lightBleedModifier?: number;
  heavyBleedModifier?: number;
}

export interface ItemPropertiesArmor extends BaseItemProperties {
  propertiesType: "ItemPropertiesArmor";
  class?: number;
  durability?: number;
  zones?: string[];
  material?: { name?: string };
  ergoPenalty?: number;
  speedPenalty?: number;
  turnPenalty?: number;
}

export interface ItemPropertiesArmorAttachment extends BaseItemProperties {
  propertiesType: "ItemPropertiesArmorAttachment";
  class?: number;
  durability?: number;
  headZones?: string[];
  ergoPenalty?: number;
  speedPenalty?: number;
  turnPenalty?: number;
}

export interface ItemPropertiesBackpack extends BaseItemProperties {
  propertiesType: "ItemPropertiesBackpack";
  capacity?: number;
  speedPenalty?: number;
  turnPenalty?: number;
  ergoPenalty?: number;
}

export interface ItemPropertiesBarrel extends BaseItemProperties {
  propertiesType: "ItemPropertiesBarrel";
  ergonomics?: number;
  recoilModifier?: number;
  centerOfImpact?: number;
  deviationCurve?: number;
}

export interface ItemPropertiesChestRig extends BaseItemProperties {
  propertiesType: "ItemPropertiesChestRig";
  class?: number;
  durability?: number;
  capacity?: number;
  zones?: string[];
  ergoPenalty?: number;
  speedPenalty?: number;
  turnPenalty?: number;
}

export interface ItemPropertiesContainer extends BaseItemProperties {
  propertiesType: "ItemPropertiesContainer";
  capacity?: number;
}

export interface ItemPropertiesFoodDrink extends BaseItemProperties {
  propertiesType: "ItemPropertiesFoodDrink";
  energy?: number;
  hydration?: number;
  units?: number;
}

export interface ItemPropertiesGlasses extends BaseItemProperties {
  propertiesType: "ItemPropertiesGlasses";
  class?: number;
  durability?: number;
  blindnessProtection?: number;
}

export interface ItemPropertiesGrenade extends BaseItemProperties {
  propertiesType: "ItemPropertiesGrenade";
  type?: string;
  fuse?: number;
  minExplosionDistance?: number;
  maxExplosionDistance?: number;
  fragments?: number;
}

export interface ItemPropertiesHeadphone extends BaseItemProperties {
  propertiesType: "ItemPropertiesHeadphone";
  ambientVolume?: number;
  compressorAttack?: number;
  compressorGain?: number;
  compressorRelease?: number;
  compressorThreshold?: number;
  compressorVolume?: number;
  cutoffFrequency?: number;
  distanceModifier?: number;
  distortion?: number;
  dryVolume?: number;
  highFrequencyGain?: number;
  resonance?: number;
}

export interface ItemPropertiesHeadwear extends BaseItemProperties {
  propertiesType: "ItemPropertiesHeadwear";
  ergoPenalty?: number;
  speedPenalty?: number;
  turnPenalty?: number;
}

export interface ItemPropertiesHelmet extends BaseItemProperties {
  propertiesType: "ItemPropertiesHelmet";
  class?: number;
  durability?: number;
  headZones?: string[];
  ricochetY?: number;
  deafening?: string;
  blocksHeadset?: boolean;
  ergoPenalty?: number;
  speedPenalty?: number;
  turnPenalty?: number;
}

export interface ItemPropertiesInfoContent extends BaseItemProperties {
  propertiesType: "ItemPropertiesInfoContent";
}

export interface ItemPropertiesKey extends BaseItemProperties {
  propertiesType: "ItemPropertiesKey";
  uses?: number;
}

export interface ItemPropertiesMagazine extends BaseItemProperties {
  propertiesType: "ItemPropertiesMagazine";
  capacity?: number;
  ergonomics?: number;
  recoilModifier?: number;
  loadModifier?: number;
  ammoCheckModifier?: number;
  malfunctionChance?: number;
}

export interface ItemPropertiesMedKit extends BaseItemProperties {
  propertiesType: "ItemPropertiesMedKit";
  hitpoints?: number;
  useTime?: number;
  maxHealPerUse?: number;
  cures?: string[];
  hpCostLightBleeding?: number;
  hpCostHeavyBleeding?: number;
}

export interface ItemPropertiesMedicalItem extends BaseItemProperties {
  propertiesType: "ItemPropertiesMedicalItem";
  uses?: number;
  useTime?: number;
  cures?: string[];
}

export interface ItemPropertiesMelee extends BaseItemProperties {
  propertiesType: "ItemPropertiesMelee";
  slashDamage?: number;
  stabDamage?: number;
  hitRadius?: number;
}

export interface ItemPropertiesNightVision extends BaseItemProperties {
  propertiesType: "ItemPropertiesNightVision";
  intensity?: number;
  noiseIntensity?: number;
  noiseScale?: number;
  diffuseIntensity?: number;
}

export interface ItemPropertiesPainkiller extends BaseItemProperties {
  propertiesType: "ItemPropertiesPainkiller";
  uses?: number;
  useTime?: number;
  cures?: string[];
  painkillerDuration?: number;
  energyImpact?: number;
  hydrationImpact?: number;
}

export interface ItemPropertiesPreset extends BaseItemProperties {
  propertiesType: "ItemPropertiesPreset";
  baseItem?: { id: string; name?: string };
  ergonomics?: number;
  recoilVertical?: number;
  recoilHorizontal?: number;
  default?: boolean;
}

export interface ItemPropertiesResource extends BaseItemProperties {
  propertiesType: "ItemPropertiesResource";
  units?: number;
}

export interface ItemPropertiesScope extends BaseItemProperties {
  propertiesType: "ItemPropertiesScope";
  ergonomics?: number;
  sightingRange?: number;
  recoilModifier?: number;
  zoomLevels?: number[][];
}

export interface ItemPropertiesStim extends BaseItemProperties {
  propertiesType: "ItemPropertiesStim";
  useTime?: number;
  cures?: string[];
  stimEffects?: Array<{
    type: string;
    chance?: number;
    delay?: number;
    duration?: number;
    value?: number;
    percent?: boolean;
    skillName?: string;
  }>;
}

export interface ItemPropertiesSurgicalKit extends BaseItemProperties {
  propertiesType: "ItemPropertiesSurgicalKit";
  uses?: number;
  useTime?: number;
  cures?: string[];
  minLimbHealth?: number;
  maxLimbHealth?: number;
}

export interface ItemPropertiesWeapon extends BaseItemProperties {
  propertiesType: "ItemPropertiesWeapon";
  caliber?: string;
  defaultAmmo?: { id: string; name?: string };
  effectiveDistance?: number;
  ergonomics?: number;
  fireModes?: string[];
  fireRate?: number;
  recoilVertical?: number;
  recoilHorizontal?: number;
  sightingRange?: number;
}

export interface ItemPropertiesWeaponMod extends BaseItemProperties {
  propertiesType: "ItemPropertiesWeaponMod";
  ergonomics?: number;
  recoilModifier?: number;
  accuracyModifier?: number;
}

export interface UnknownItemProperties extends BaseItemProperties {
  propertiesType: "Unknown";
  rawPropertiesType?: string;
}

export type ItemProperties =
  | ItemPropertiesAmmo
  | ItemPropertiesArmor
  | ItemPropertiesArmorAttachment
  | ItemPropertiesBackpack
  | ItemPropertiesBarrel
  | ItemPropertiesChestRig
  | ItemPropertiesContainer
  | ItemPropertiesFoodDrink
  | ItemPropertiesGlasses
  | ItemPropertiesGrenade
  | ItemPropertiesHeadphone
  | ItemPropertiesHeadwear
  | ItemPropertiesHelmet
  | ItemPropertiesInfoContent
  | ItemPropertiesKey
  | ItemPropertiesMagazine
  | ItemPropertiesMedKit
  | ItemPropertiesMedicalItem
  | ItemPropertiesMelee
  | ItemPropertiesNightVision
  | ItemPropertiesPainkiller
  | ItemPropertiesPreset
  | ItemPropertiesResource
  | ItemPropertiesScope
  | ItemPropertiesStim
  | ItemPropertiesSurgicalKit
  | ItemPropertiesWeapon
  | ItemPropertiesWeaponMod
  | UnknownItemProperties
  | null;

export interface TarkovItem {
  id: string;
  name: string;
  shortName?: string;
  normalizedName?: string;
  description?: string;
  basePrice?: number;
  avg24hPrice?: number;
  lastLowPrice?: number;
  low24hPrice?: number;
  high24hPrice?: number;
  changeLast48hPercent?: number;
  weight?: number;
  width?: number;
  height?: number;
  types?: string[];
  category?: { id?: string; name: string };
  wikiLink?: string;
  iconLink?: string;
  link?: string;
  properties?: ItemProperties;
  sellFor?: Array<{
    vendor: { name: string; normalizedName?: string };
    price: number;
    currency: string;
    priceRUB: number;
  }>;
  buyFor?: Array<{
    vendor: { name: string; normalizedName?: string };
    price: number;
    currency: string;
    priceRUB: number;
  }>;
}

export interface TaskObjectiveBase {
  id?: string;
  description: string;
  optional?: boolean;
  maps?: Array<{ id: string; name: string }>;
}

export type TaskObjective =
  | (TaskObjectiveBase & { type: "buildWeapon"; item?: { id: string; name: string } })
  | (TaskObjectiveBase & { type: "experience"; count?: number })
  | (TaskObjectiveBase & { type: "extract"; exitStatus?: string[]; exitName?: string; count?: number })
  | (TaskObjectiveBase & { type: "findItem"; item?: { id: string; name: string }; count?: number; foundInRaid?: boolean })
  | (TaskObjectiveBase & { type: "findQuestItem"; questItem?: { id: string; name: string }; count?: number })
  | (TaskObjectiveBase & { type: "giveItem"; item?: { id: string; name: string }; count?: number; foundInRaid?: boolean })
  | (TaskObjectiveBase & { type: "giveQuestItem"; questItem?: { id: string; name: string }; count?: number })
  | (TaskObjectiveBase & { type: "mark"; markerItem?: { id: string; name: string } })
  | (TaskObjectiveBase & { type: "plantItem"; item?: { id: string; name: string }; count?: number })
  | (TaskObjectiveBase & { type: "plantQuestItem"; questItem?: { id: string; name: string }; count?: number })
  | (TaskObjectiveBase & { type: "sellItem"; item?: { id: string; name: string }; count?: number })
  | (TaskObjectiveBase & { type: "shoot"; target?: string; count?: number; shotType?: string })
  | (TaskObjectiveBase & { type: "skill"; skillLevel?: { name: string; level: number } })
  | (TaskObjectiveBase & { type: "taskStatus"; task?: { id: string; name: string }; status?: string[] })
  | (TaskObjectiveBase & { type: "traderLevel"; trader?: { id: string; name: string }; level?: number })
  | (TaskObjectiveBase & { type: "traderStanding"; trader?: { id: string; name: string }; value?: number })
  | (TaskObjectiveBase & { type: "useItem"; useAny?: Array<{ id: string; name: string }>; count?: number })
  | (TaskObjectiveBase & { type: "visit"; zoneKeys?: string[] })
  | (TaskObjectiveBase & { type: "hideoutStation"; hideoutStation?: { id: string; name: string }; level?: number })
  | (TaskObjectiveBase & { type: "custom"; [key: string]: unknown });

export interface TarkovTask {
  id: string;
  name: string;
  normalizedName?: string;
  trader: { id: string; name: string };
  map?: { id: string; name: string } | null;
  experience?: number;
  minPlayerLevel?: number;
  kappaRequired?: boolean;
  lightkeeperRequired?: boolean;
  wikiLink?: string;
  taskRequirements?: Array<{ task: { id: string; name: string }; status?: string[] }>;
  objectives?: TaskObjective[];
  neededKeys?: Array<{ keys: Array<{ id: string; name: string }>; map?: { id: string; name: string } }>;
  finishRewards?: {
    traderStanding?: Array<{ trader: { id: string; name: string }; standing: number }>;
    items?: Array<{ item: { id: string; name: string }; count: number }>;
  };
}

export interface MapPosition {
  x: number;
  y: number;
  z: number;
}

export interface TarkovMapLock {
  id?: string;
  lockType?: string;
  key?: string;
  keyName?: string;
  needsPower?: boolean;
  position?: MapPosition;
}

export interface TarkovMap {
  id: string;
  name: string;
  normalizedName?: string;
  wiki?: string;
  description?: string;
  players?: string;
  raidDuration?: number;
  enemies?: string[];
  bosses?: Array<{
    boss: { id?: string; name: string };
    spawnChance: number;
    spawnLocations?: Array<{ name: string; chance: number }>;
  }>;
  extracts?: Array<{
    id?: string;
    name: string;
    faction?: string;
  }>;
  spawns?: Array<{ zoneName?: string; sides?: string[] }>;
  locks?: TarkovMapLock[];
  switches?: Array<Record<string, unknown>>;
  transits?: Array<Record<string, unknown>>;
  hazards?: Array<Record<string, unknown>>;
  btrStops?: Array<Record<string, unknown>>;
  padlocks?: Array<Record<string, unknown>>;
}

export interface TarkovMob {
  id: string;
  name: string;
  normalizedName?: string;
  health?: Array<{ id: string; max: number }>;
  equipment?: Array<{ item: { id: string; name: string }; count?: number }>;
  items?: Array<{ id: string; name: string }>;
  wikiLink?: string;
}

export interface TarkovTrader {
  id: string;
  name: string;
  normalizedName?: string;
  description?: string;
  resetTime?: string;
  currency?: { id: string; name: string };
  levels?: Array<{
    level: number;
    requiredPlayerLevel: number;
    requiredReputation: number;
    requiredCommerce: number;
  }>;
}

export interface TarkovHideoutStation {
  id: string;
  name: string;
  normalizedName?: string;
  levels: Array<{
    level: number;
    constructionTime: number;
    description?: string;
    itemRequirements?: Array<{ item: { id: string; name: string }; count: number }>;
    stationLevelRequirements?: Array<{ station: { id: string; name: string }; level: number }>;
    traderRequirements?: Array<{ trader: { id: string; name: string }; level: number }>;
  }>;
}

export interface TarkovBarter {
  id: string;
  trader: { id: string; name: string };
  level: number;
  taskUnlock?: { id: string; name: string } | null;
  requiredItems: Array<{ item: { id: string; name: string }; count: number }>;
  rewardItems: Array<{ item: { id: string; name: string }; count: number }>;
}

export interface TarkovCraft {
  id: string;
  station: { id: string; name: string };
  level: number;
  duration: number;
  taskUnlock?: { id: string; name: string } | null;
  requiredItems: Array<{ item: { id: string; name: string }; count: number }>;
  rewardItems: Array<{ item: { id: string; name: string }; count: number }>;
}

export interface TarkovPriceEntry {
  itemId: string;
  currency: string;
  price: number;
  priceRUB: number;
  vendor?: string;
  avg24hPrice?: number;
  low24hPrice?: number;
  high24hPrice?: number;
  fetchedAt: string;
}

export interface TarkovPricePoint {
  price: number;
  priceMin?: number;
  timestamp: number;
}

export interface TarkovStatus {
  generalStatus?: { name: string; message?: string; status: number; statusCode?: string };
  currentStatuses?: Array<{ name: string; message?: string; status: number; statusCode?: string }>;
  messages?: Array<{ time: string; type: number; content: string; solveTime?: string | null }>;
}

export interface TarkovSeason {
  name: string;
  startDate?: string;
  endDate?: string;
  gameVersion?: GameVersion;
  [key: string]: unknown;
}

export interface WikiPage {
  lang: FandomWikiLang;
  title: WikiTitle;
  pageid: number | null;
  revid: number | null;
  timestamp: string | null;
  contentModel: string | null;
  categories: string[];
  infobox: Record<string, unknown> | null;
  sections: Array<{ index: string; title: string; level: number }> | null;
  wikitext: string | null;
  missing: boolean;
  fetchedAt: string;
}

export interface MapPin {
  lang: FandomWikiLang;
  mapTitle: WikiTitle;
  markerId: string;
  category: string;
  title: string;
  x: number;
  y: number;
  description: string;
  linkUrl: string;
}

export interface WikiLinkEntry {
  bsgId: string;
  lang: FandomWikiLang;
  title: WikiTitle | null;
  source: string;
  missing: boolean;
  resolvedAt: string;
}

export interface SyncCheckpoint {
  jobId: string;
  phase: string;
  cursor: string | null;
  doneCount: number;
  totalEstimate: number | null;
  updatedAt: string;
  lastError: string | null;
}
