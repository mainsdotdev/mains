import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Input, NativeSelect, Textarea } from "./input";
import { describe, expect, it } from "vitest";

describe("form control primitives", () => {
  it("uses the standard field fill without imposing a minimum width", () => {
    const markup = renderToStaticMarkup(createElement(Input));

    expect(markup).toContain("bg-primary-50");
    expect(markup).toContain("dark:bg-primary-950");
    expect(markup).toContain("min-w-0");
    expect(markup).not.toContain("min-w-60");
  });

  it("leaves surface and layout styling to bare consumers", () => {
    const markup = renderToStaticMarkup(
      createElement(Textarea, { variant: "bare", className: "resize-none" }),
    );

    expect(markup).not.toContain("bg-primary-");
    expect(markup).not.toContain("min-h-16");
    expect(markup).toContain("resize-none");
  });

  it.each([
    createElement(Input, { hasError: true }),
    createElement(Textarea, { hasError: true }),
    createElement(NativeSelect, { variant: "bare", "aria-invalid": true }),
  ])("exposes invalid state and applies the shared error outline", (control) => {
    const markup = renderToStaticMarkup(control);

    expect(markup).toContain('aria-invalid="true"');
    expect(markup).toContain("aria-[invalid=true]:inset-ring-1");
    expect(markup).toContain("aria-[invalid=true]:inset-ring-danger");
  });

  it("provides a distinctly named native select primitive", () => {
    const markup = renderToStaticMarkup(
      createElement(
        NativeSelect,
        { defaultValue: "one" },
        createElement("option", { value: "one" }, "One"),
      ),
    );

    expect(markup).toContain("<select");
    expect(markup).toContain("bg-primary-50");
  });
});
