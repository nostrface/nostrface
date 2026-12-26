import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const pkg = require("../package.json") as { version?: string };

export const CLI_VERSION = pkg.version || "0.7.1";
export const CLI_USER_AGENT = `nf-nodejs/${CLI_VERSION}`;
