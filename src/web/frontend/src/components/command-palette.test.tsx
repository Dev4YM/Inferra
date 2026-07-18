import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CommandPalette, type PaletteCommand, filterCommands } from "@/components/command-palette";

afterEach(cleanup);

function commands(overrides?: Partial<Record<string, () => void>>): PaletteCommand[] {
  return [
    { id: "nav:/", label: "Overview", hint: "/", group: "Navigate", run: overrides?.overview ?? vi.fn() },
    { id: "nav:/incidents", label: "Incidents", hint: "/incidents", group: "Navigate", run: overrides?.incidents ?? vi.fn() },
    { id: "nav:/evidence", label: "Evidence", hint: "/evidence", group: "Navigate", run: overrides?.evidence ?? vi.fn() },
    {
      id: "action:theme",
      label: "Switch to light theme",
      hint: "Theme",
      group: "Actions",
      keywords: "dark light appearance",
      run: overrides?.theme ?? vi.fn(),
    },
  ];
}

describe("filterCommands", () => {
  it("returns everything for an empty query", () => {
    expect(filterCommands(commands(), "")).toHaveLength(4);
  });

  it("ranks label prefix matches first", () => {
    const result = filterCommands(commands(), "ev");
    expect(result[0]?.label).toBe("Evidence");
  });

  it("matches keywords and loose subsequences", () => {
    expect(filterCommands(commands(), "appearance")[0]?.label).toBe("Switch to light theme");
    expect(filterCommands(commands(), "ovw").some((command) => command.label === "Overview")).toBe(true);
  });

  it("returns nothing for a hopeless query", () => {
    expect(filterCommands(commands(), "zzzzqqq")).toHaveLength(0);
  });
});

describe("CommandPalette", () => {
  it("renders nothing while closed", () => {
    render(<CommandPalette open={false} onClose={vi.fn()} commands={commands()} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("filters the visible commands as the user types", () => {
    render(<CommandPalette open onClose={vi.fn()} commands={commands()} />);
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "incid" } });
    expect(screen.getByText("Incidents")).toBeTruthy();
    expect(screen.queryByText("Evidence")).toBeNull();
  });

  it("navigates with arrow keys and runs the active command on Enter", () => {
    const incidents = vi.fn();
    const onClose = vi.fn();
    render(<CommandPalette open onClose={onClose} commands={commands({ incidents })} />);
    const input = screen.getByRole("combobox");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(incidents).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("runs a command on click", () => {
    const theme = vi.fn();
    const onClose = vi.fn();
    render(<CommandPalette open onClose={onClose} commands={commands({ theme })} />);
    fireEvent.click(screen.getByText("Switch to light theme"));
    expect(theme).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes on Escape without running anything", () => {
    const overview = vi.fn();
    const onClose = vi.fn();
    render(<CommandPalette open onClose={onClose} commands={commands({ overview })} />);
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(overview).not.toHaveBeenCalled();
  });

  it("shows an empty state when nothing matches", () => {
    render(<CommandPalette open onClose={vi.fn()} commands={commands()} />);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "zzzzqqq" } });
    expect(screen.getByText("No matching commands.")).toBeTruthy();
  });
});
