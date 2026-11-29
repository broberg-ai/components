// @vitest-environment happy-dom
/** @jsxImportSource preact */
// F092.38 — Drawer: a side panel from the right. Asked by buzzalert so a click on
// an alarm row can open its details (owner-reported defect in Buzz admin).
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useState } from "preact/hooks";
import { Drawer, type DrawerProps } from "../src/preact";

afterEach(() => {
  cleanup();
  document.body.style.overflow = "";
});
const tid = (id: string) => screen.getByTestId(id);
const base = (over: Partial<DrawerProps> = {}): DrawerProps => ({
  open: true,
  title: "Alarm #42",
  onClose: vi.fn(),
  children: <p>Brand i køkken</p>,
  ...over,
});

describe("AC0 — what it renders", () => {
  it("a modal dialog labelled by its title, with the body inside; closed renders nothing", () => {
    const { rerender } = render(<Drawer {...base()} />);
    const dlg = tid("drawer");
    expect([dlg.getAttribute("role"), dlg.getAttribute("aria-modal")]).toEqual(["dialog", "true"]);
    expect(document.getElementById(dlg.getAttribute("aria-labelledby")!)!.textContent).toBe("Alarm #42");
    expect(tid("drawer-body").textContent).toBe("Brand i køkken");
    expect(tid("drawer-close").getAttribute("aria-label")).toBe("Luk");
    rerender(<Drawer {...base({ open: false })} />);
    expect(screen.queryByTestId("drawer")).toBeNull();
    expect(screen.queryByTestId("drawer-backdrop")).toBeNull();
  });
  it("testId prefixes every test id; width: number = px, string as given; default 480px", () => {
    const { rerender } = render(<Drawer {...base({ testId: "alarm-drawer", width: 600 })} />);
    expect(tid("alarm-drawer").style.getPropertyValue("--bas-drawer-w")).toBe("600px");
    expect(tid("alarm-drawer-close")).toBeTruthy();
    expect(tid("alarm-drawer-backdrop")).toBeTruthy();
    rerender(<Drawer {...base({ testId: "alarm-drawer", width: "40rem" })} />);
    expect(tid("alarm-drawer").style.getPropertyValue("--bas-drawer-w")).toBe("40rem");
    rerender(<Drawer {...base({ testId: "alarm-drawer" })} />);
    expect(tid("alarm-drawer").style.getPropertyValue("--bas-drawer-w")).toBe("480px");
  });
});

describe("AC1 — closing", () => {
  it("Escape, the backdrop and the close button call onClose; a click inside does not", () => {
    const onClose = vi.fn();
    render(<Drawer {...base({ onClose })} />);
    fireEvent.mouseDown(tid("drawer-body"));
    fireEvent.mouseDown(tid("drawer"));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.mouseDown(tid("drawer-backdrop"));
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.click(tid("drawer-close"));
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});

function Harness(props: { body?: "input" | "button" | "text" }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button data-testid="opener" onClick={() => setOpen(true)}>Åbn</button>
      <Drawer open={open} title="Alarm" onClose={() => setOpen(false)}>
        {props.body === "input" ? (
          <div><button data-testid="b1">Kvittér</button><input data-testid="note" /><button data-testid="b2">Gem</button></div>
        ) : props.body === "button" ? (
          <button data-testid="b1">Kvittér</button>
        ) : (
          <p>Bare tekst</p>
        )}
      </Drawer>
    </div>
  );
}

describe("AC2 — focus (D-249935)", () => {
  it("lands in the first input of the body, and goes back to the opener on close", () => {
    render(<Harness body="input" />);
    const opener = tid("opener");
    opener.focus();
    fireEvent.click(opener);
    expect(document.activeElement).toBe(tid("note"));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("drawer")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
  it("no input: the first focusable in the body (not the close button)", () => {
    render(<Harness body="button" />);
    fireEvent.click(tid("opener"));
    expect(document.activeElement).toBe(tid("b1"));
  });
  it("nothing focusable in the body: the panel itself", () => {
    render(<Harness body="text" />);
    fireEvent.click(tid("opener"));
    expect(document.activeElement).toBe(tid("drawer"));
  });
  it("Tab is trapped: from the last focusable it wraps to the first, Shift+Tab the other way", () => {
    render(<Harness body="input" />);
    fireEvent.click(tid("opener"));
    tid("b2").focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(tid("drawer-close"));
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(tid("b2"));
  });
});

describe("AC3 — body scroll lock", () => {
  it("locks while open and restores the previous value on close", () => {
    document.body.style.overflow = "scroll";
    const { rerender } = render(<Drawer {...base()} />);
    expect(document.body.style.overflow).toBe("hidden");
    rerender(<Drawer {...base({ open: false })} />);
    expect(document.body.style.overflow).toBe("scroll");
  });
});

describe("AC4 — CSS: right side, full width on a phone, tokens only", () => {
  const css = readFileSync(join(__dirname, "../css/app-shell.css"), "utf8");
  const block = css.slice(css.indexOf("/* ── F092.38"), css.indexOf("/* ── end F092.38"));
  it("the drawer block exists, is anchored right and goes full width at ≤640px", () => {
    expect(block.length).toBeGreaterThan(100);
    expect(block).toMatch(/\.bas-drawer\s*\{[^}]*right:\s*0/);
    expect(block).toMatch(/@media \(max-width: 640px\)\s*\{[^}]*\.bas-drawer\s*\{[^}]*width:\s*100%/);
  });
  it("no raw hex colours — theme tokens only", () => {
    expect(block.match(/#[0-9a-fA-F]{3,8}\b/g)).toBeNull();
  });
});
