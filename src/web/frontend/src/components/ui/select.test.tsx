import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";

import { Select } from "@/components/ui/select";

afterEach(cleanup);

function ControlledSelect({ onChangeValue }: { onChangeValue?: (value: string) => void }) {
  const [value, setValue] = useState("1");
  return (
    <Select
      aria-label="Severity"
      value={value}
      onChange={(event) => {
        setValue(event.target.value);
        onChangeValue?.(event.target.value);
      }}
    >
      <option value="">any severity</option>
      <option value="1">info+</option>
      <option value="3">error+</option>
    </Select>
  );
}

describe("Select", () => {
  it("renders a native select with its options", () => {
    render(<ControlledSelect />);
    const select = screen.getByLabelText("Severity") as HTMLSelectElement;
    expect(select.tagName).toBe("SELECT");
    expect(select.options.length).toBe(3);
    expect(select.value).toBe("1");
  });

  it("propagates changes through onChange", () => {
    const spy = vi.fn();
    render(<ControlledSelect onChangeValue={spy} />);
    const select = screen.getByLabelText("Severity") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "3" } });
    expect(spy).toHaveBeenCalledWith("3");
    expect(select.value).toBe("3");
  });

  it("respects the disabled attribute", () => {
    render(
      <Select aria-label="Disabled select" disabled defaultValue="a">
        <option value="a">A</option>
      </Select>,
    );
    const select = screen.getByLabelText("Disabled select") as HTMLSelectElement;
    expect(select.disabled).toBe(true);
  });
});
