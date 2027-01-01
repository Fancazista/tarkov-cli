import pkg from "../package.json" with { type: "json" };

export const CLI_VERSION: string = pkg.version;
export const DEFAULT_USER_AGENT = `tarkov-cli/${CLI_VERSION} (+https://github.com/Fancazista/tarkov-cli)`;
