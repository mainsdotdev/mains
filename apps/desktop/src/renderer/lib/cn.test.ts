import { describe, expect, it } from "vitest";
import { cn } from "./cn";

describe("cn", () => {
  it.each(["xt", "t", "xxs", "s"])("keeps text-%s independent of theme colors", (size) => {
    const small = `text-${size}`;
    const colors = "text-primary-800 dark:text-primary-200";

    expect(cn("text-base", colors, small)).toBe(`${colors} ${small}`);
    expect(cn(small, colors, "text-sm")).toBe(`${colors} text-sm`);
  });

  it("overrides only the color for the matching theme", () => {
    expect(cn("text-s text-primary-800 dark:text-primary-200", "dark:text-primary-100"))
      .toBe("text-s text-primary-800 dark:text-primary-100");
  });
});
