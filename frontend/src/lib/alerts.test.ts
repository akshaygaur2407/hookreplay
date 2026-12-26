import { describe, expect, it } from "vitest";
import {
  DEFAULT_ALERTS,
  WINDOW_CHOICES,
  describeRules,
  historyLabel,
  parseAlertForm,
  sameSettings,
  toForm,
  type AlertForm,
} from "./alerts";

const form = (o: Partial<AlertForm> = {}): AlertForm => ({
  failuresEnabled: true,
  threshold: "5",
  window: "10",
  quietEnabled: true,
  hours: "6",
  ...o,
});

describe("toForm", () => {
  it("turns settings into text fields", () => {
    expect(toForm(DEFAULT_ALERTS)).toEqual({
      failuresEnabled: false,
      threshold: "5",
      window: "10",
      quietEnabled: false,
      hours: "6",
    });
  });
});

describe("parseAlertForm", () => {
  it("accepts a valid form", () => {
    expect(parseAlertForm(form({ threshold: " 12 ", window: "30", hours: "168" }))).toEqual({
      ok: true,
      settings: {
        failures_enabled: true,
        failures_threshold: 12,
        failures_window_min: 30,
        quiet_enabled: true,
        quiet_hours: 168,
      },
    });
  });

  it("accepts the edges of the allowed ranges", () => {
    expect(parseAlertForm(form({ threshold: "1", hours: "1" })).ok).toBe(true);
    expect(parseAlertForm(form({ threshold: "100" })).ok).toBe(true);
  });

  it.each(["", "0", "101", "-1", "1.5", "abc", "1e2", "1234567"])(
    "refuses %j as a number of failures when that alert is on",
    (threshold) => {
      const r = parseAlertForm(form({ threshold }));
      expect(r).toEqual({ ok: false, error: expect.stringContaining("number of failures") });
    },
  );

  it.each(["", "0", "169", "x", "2.5"])("refuses %j as a quiet period when that alert is on", (hours) => {
    expect(parseAlertForm(form({ hours }))).toEqual({
      ok: false,
      error: expect.stringContaining("quiet period"),
    });
  });

  it("refuses a window that is not on the list", () => {
    expect(parseAlertForm(form({ window: "7" }))).toEqual({
      ok: false,
      error: expect.stringContaining("how long"),
    });
  });

  it("lets a switched-off rule keep a bad number, and falls back to the default", () => {
    const r = parseAlertForm(
      form({ failuresEnabled: false, threshold: "", window: "x", quietEnabled: false, hours: "999" }),
    );
    expect(r).toEqual({
      ok: true,
      settings: {
        failures_enabled: false,
        failures_threshold: DEFAULT_ALERTS.failures_threshold,
        failures_window_min: DEFAULT_ALERTS.failures_window_min,
        quiet_enabled: false,
        quiet_hours: DEFAULT_ALERTS.quiet_hours,
      },
    });
  });

  it("only complains about the rule that is on", () => {
    expect(parseAlertForm(form({ quietEnabled: false, hours: "" })).ok).toBe(true);
    expect(parseAlertForm(form({ failuresEnabled: false, threshold: "" })).ok).toBe(true);
  });
});

describe("window choices", () => {
  it("match what the server accepts", () => {
    expect([...WINDOW_CHOICES]).toEqual([5, 10, 30, 60]);
    expect(WINDOW_CHOICES.some((w) => w === DEFAULT_ALERTS.failures_window_min)).toBe(true);
  });
});

describe("sameSettings", () => {
  it("compares every field", () => {
    expect(sameSettings(DEFAULT_ALERTS, { ...DEFAULT_ALERTS })).toBe(true);
    for (const change of [
      { failures_enabled: true },
      { failures_threshold: 6 },
      { failures_window_min: 30 },
      { quiet_enabled: true },
      { quiet_hours: 7 },
    ]) {
      expect(sameSettings(DEFAULT_ALERTS, { ...DEFAULT_ALERTS, ...change })).toBe(false);
    }
  });
});

describe("describeRules", () => {
  it("says nothing when everything is off", () => {
    expect(describeRules(DEFAULT_ALERTS)).toEqual([]);
  });

  it("describes both rules", () => {
    expect(
      describeRules({
        failures_enabled: true,
        failures_threshold: 5,
        failures_window_min: 10,
        quiet_enabled: true,
        quiet_hours: 6,
      }),
    ).toEqual([
      "Email me when 5 forwarded requests fail within 10 minutes.",
      "Email me when no request arrives for 6 hours.",
    ]);
  });

  it("uses the singular for one", () => {
    expect(
      describeRules({ ...DEFAULT_ALERTS, failures_enabled: true, failures_threshold: 1, quiet_enabled: true, quiet_hours: 1 }),
    ).toEqual([
      "Email me when 1 forwarded request fails within 10 minutes.",
      "Email me when no request arrives for 1 hour.",
    ]);
  });
});

describe("historyLabel", () => {
  it("names each kind", () => {
    expect(historyLabel("failures")).toBe("Failed deliveries");
    expect(historyLabel("quiet")).toBe("Went quiet");
  });
});