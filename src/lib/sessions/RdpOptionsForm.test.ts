/**
 * Tests for the Remote Desktop options form, rendered on its own: what typing in it does to the options it's given.
 * Nothing is stood in.
 */
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { formatRdpOptions, userDefaults, type RdpOptions } from "./rdpOptions";
import RdpOptionsForm from "./RdpOptionsForm.svelte";

describe("RDP options form", () => {
  it("keeps a session's KDC proxy, and goes back to Default when it's emptied", async () => {
    let value: RdpOptions = {};
    let saved = "";
    render(RdpOptionsForm, {
      get value() { return value; },
      set value(v) { value = v; },
      defaults: userDefaults("KdcProxy=rdg.example.com"),
      onChange: () => (saved = formatRdpOptions(value)),
    });
    const field = screen.getByLabelText<HTMLInputElement>("KDC proxy:");
    expect(field.placeholder).toBe("Default (rdg.example.com)");

    await userEvent.type(field, " kdc.example.com ");
    await userEvent.tab();
    expect(saved).toBe("KdcProxy=kdc.example.com");

    await userEvent.clear(field);
    await userEvent.tab();
    expect(saved).toBe("");
  });
});
