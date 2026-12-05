import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** 只給測試用：讀 tests/fixtures 的樣本。 */
export function fixtureText(name: string): string {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "tests", "fixtures");
  return readFileSync(join(root, name), "utf8");
}
