import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

// A test that forgets GRENIER_HOME lands in this throwaway home, never in the real ~/.grenier.
const home = realpathSync(mkdtempSync(join(tmpdir(), "grenier-home-")));
process.env.HOME = home;
process.env.USERPROFILE = home;
afterAll(() => rmSync(home, { recursive: true, force: true }));
