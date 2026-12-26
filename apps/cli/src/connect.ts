import { realpathSync } from "node:fs";
import { basename, delimiter, join } from "node:path";
import { addClient, resolveScopes } from "@grenier/index";
import type { Store } from "@grenier/store";
import { isAgent, type McpClient, type Where } from "./agents/index.ts";
import { Refusal } from "./io.ts";
import { SETUP_SKILL } from "./setup-skill.ts";
import { writeSkill } from "./skill-files.ts";

/** The program's path on PATH, which stays the same after an upgrade; Homebrew's Cellar path has the version in it. */
function stableProgram(program: string, searchPath: string | undefined): string {
  let real: string;
  try {
    real = realpathSync(program);
  } catch {
    return program;
  }
  for (const dir of (searchPath ?? "").split(delimiter).filter(Boolean)) {
    const candidate = join(dir, basename(program));
    if (candidate === program || /[\\/]Cellar[\\/]|[\\/]versions[\\/]/.test(candidate)) continue;
    try {
      if (realpathSync(candidate) === real) return candidate;
    } catch {
      // Not there: try the next folder.
    }
  }
  return program;
}

/** Whether an app's config starts Grenier's MCP server. */
export function connected(client: McpClient, where: Where): boolean {
  try {
    return Boolean(client.servers(where).grenier);
  } catch {
    return false;
  }
}

/**
 * Adds Grenier's MCP server to an app, with a new token each time. An agent also gets Grenier's setup skill for the
 * knowledge base.
 */
export async function connectApp(store: Store, client: McpClient, scopes: string[], where: Where): Promise<string> {
  const [self = process.execPath, ...prefix] = where.self;
  const command = stableProgram(self, where.env.PATH);
  const homes: Record<string, string> = {};
  for (const name of ["GRENIER_HOME", "GRENIER_CONFIG", "GRENIER_DB"]) {
    const value = where.env[name];
    if (value) homes[name] = value;
  }
  const entryFor = (token: string) => ({
    command,
    args: [...prefix, "mcp", "serve"],
    env: { GRENIER_CLIENT_TOKEN: token, ...homes },
  });
  // Check the config and the folders before revoking the old token, so the app still works if this fails.
  client.servers(where);
  try {
    resolveScopes(scopes);
  } catch (error) {
    throw new Refusal((error as Error).message);
  }
  await store.clients.revoke(client.id, Date.now());
  const token = await addClient(store, client.id, scopes);
  client.editServers(where, (servers) => {
    servers.grenier = entryFor(token);
  });
  if (isAgent(client)) {
    writeSkill(join(client.skillsDir(where), "grenier-setup"), { "SKILL.md": SETUP_SKILL });
    // Agents don't always load a deferred tool, but they do read what a hook gives them.
    client.startHook?.(where, [command, ...prefix], homes);
  }
  return client.configPath(where);
}
