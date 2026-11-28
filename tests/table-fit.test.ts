import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stackClassForColumns } from "@/components/ui/data-table";

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return tsxFiles(path);
    return path.endsWith(".tsx") ? [path] : [];
  });
}

describe("tables never scroll sideways", () => {
  const files = [...tsxFiles(join(process.cwd(), "components")), ...tsxFiles(join(process.cwd(), "app"))];

  it("no table sits in a horizontal scroll container or has a fixed minimum width", () => {
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toContain("overflow-x-auto");
      expect(source, file).not.toMatch(/<table[^>]*min-w-\[\d+px\]/);
    }
  });

  it("every table uses the fit-table layout", () => {
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      const tables = source.match(/<table\b[^>]*>/g) ?? [];
      for (const tag of tables) expect(tag, file).toContain("fit-table");
    }
  });

  it("more columns switch to stacked cards at a wider container width", () => {
    expect(stackClassForColumns(4)).toBe("stack-480");
    expect(stackClassForColumns(6)).toBe("stack-640");
    expect(stackClassForColumns(8)).toBe("stack-800");
    expect(stackClassForColumns(9)).toBe("stack-960");
    expect(stackClassForColumns(12)).toBe("stack-1120");
  });

  it("the stylesheet defines every stack width as a container query", () => {
    const css = readFileSync(join(process.cwd(), "app", "globals.css"), "utf8");
    expect(css).toContain("container-type: inline-size");
    for (const width of [480, 640, 800, 960, 1120]) {
      expect(css).toContain(`@container (max-width: ${width - 1}px)`);
      expect(css).toContain(`.fit-table.stack-${width} td[data-label]::before`);
    }
  });
});
