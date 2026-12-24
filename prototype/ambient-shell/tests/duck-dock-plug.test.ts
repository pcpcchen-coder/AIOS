import { describe, expect, it } from "vitest";
import {
  classify,
  DOCK_PLUG_DEFAULTS,
  INITIAL_CLASSIFIER,
  parsePlugDevice,
  pathOf,
  type ClassifierState,
  type DockPowerParams,
  type PlugInput,
} from "../server/duck/dock-plug.ts";
import { fakePlugDevice, type FakePlugOptions } from "./fixtures/dock-plug-hub.ts";

// 驗證層級：單元測試＋合成 fixture。沒有連中控、沒有真的插座讀值。

const reading = (o: FakePlugOptions = {}): PlugInput => {
  const r = parsePlugDevice(fakePlugDevice(o));
  if (!r) throw new Error("fixture should parse");
  return { kind: "reading", reading: r };
};

/** 依序餵讀值，回傳每一步的 report。每步 Nous 時鐘前進 stepMs。 */
function run(inputs: PlugInput[], stepMs = 10_000, start: ClassifierState = INITIAL_CLASSIFIER): DockPowerParams[] {
  let state = start;
  return inputs.map((input, i) => {
    const out = classify(state, input, i * stepMs);
    state = out.state;
    return out.report;
  });
}

describe("parsePlugDevice", () => {
  it("讀出開關、瓦數、年齡、來源，形狀不對回 null", () => {
    expect(parsePlugDevice(fakePlugDevice({ watts: 13.1, energyKwh: 0.42 }))).toEqual({
      available: true,
      plugOn: true,
      watts: 13.1,
      energyKwh: 0.42,
      ageS: 3,
      observedAt: 1_000,
      source: "tuya-lan",
    });
    expect(parsePlugDevice(null)).toBeNull();
    expect(parsePlugDevice({ id: "dock_plug" })).toBeNull();
    expect(parsePlugDevice(fakePlugDevice({ watts: null }))?.watts).toBeNull();
  });

  it("telemetry 比 state 新時用 telemetry 的來源", () => {
    expect(parsePlugDevice(fakePlugDevice({ source: "tuya-cloud-control", telemetrySource: "tuya-cloud-snapshot" }))?.source).toBe("tuya-cloud-snapshot");
  });
});

describe("pathOf", () => {
  it("區網與雲端的來源字串（中控 telemetry.py／tuya_control.py）", () => {
    expect(pathOf("tuya-lan")).toBe("lan");
    expect(pathOf("tuya-gateway-lan")).toBe("lan");
    expect(pathOf("tuya-cloud-control")).toBe("cloud");
    expect(pathOf("tuya-cloud")).toBe("cloud");
    expect(pathOf("tuya-cloud-snapshot")).toBe("cloud");
    expect(pathOf("icmp")).toBeNull();
    expect(pathOf(null)).toBeNull();
  });
});

describe("classify（ADR-0033 §4.1，門檻暫定、未量測）", () => {
  it("drawing 要連續 2 筆不同的讀值；同一筆重複讀到不算", () => {
    const out = run([reading({ watts: 13, observedAt: 1 }), reading({ watts: 13, observedAt: 1 }), reading({ watts: 13, observedAt: 31 })]);
    expect(out.map((r) => r.state)).toEqual(["unknown", "unknown", "drawing"]);
    expect(out[0]!.why).toBe("no_reading");
    expect(out[2]).toEqual({ state: "drawing", watts: 13, plug_on: true, reading_age_s: 3, source: "lan", valid_s: 90, evidence_age_s: 33 });
  });

  it("idle 也要連續 2 筆；從 drawing 換到 idle 的第一筆先保留 drawing", () => {
    const out = run([
      reading({ watts: 13, observedAt: 1 }),
      reading({ watts: 13, observedAt: 31 }),
      reading({ watts: 0, observedAt: 61 }),
      reading({ watts: 0, observedAt: 91 }),
    ]);
    expect(out.map((r) => r.state)).toEqual(["unknown", "drawing", "drawing", "idle"]);
  });

  it("evidence_age_s：確認時是最近連續 2 筆裡較舊那筆的年齡，隨新讀值往前移，不是狀態開始的時間", () => {
    const out = run([1, 31, 61, 91].map((observedAt) => reading({ watts: 13, observedAt })));
    expect(out.map((r) => r.evidence_age_s)).toEqual([undefined, 33, 33, 33]);
  });

  it("evidence_age_s：保留前一個分類時，依據不更新、一直變舊", () => {
    const out = run([
      reading({ watts: 13, observedAt: 1 }),
      reading({ watts: 13, observedAt: 31 }),
      reading({ watts: 0, observedAt: 61 }),
      reading({ watts: 13, observedAt: 91 }),
      reading({ watts: 13, observedAt: 121 }),
    ]);
    expect(out.map((r) => r.state)).toEqual(["unknown", "drawing", "drawing", "drawing", "drawing"]);
    expect(out.map((r) => r.evidence_age_s)).toEqual([undefined, 33, 63, 93, 33]);
    const between = run([reading({ watts: 13, observedAt: 1 }), reading({ watts: 13, observedAt: 31 }), reading({ watts: 1.5, observedAt: 61 })]);
    expect(between[2]).toMatchObject({ state: "drawing", evidence_age_s: 63 });
  });

  it("evidence_age_s：plug_off、foreign_load 就是最新那筆；加上 Nous 端經過的秒數；unknown 不帶", () => {
    expect(run([reading({ plugOn: false })])[0]!.evidence_age_s).toBe(3);
    expect(run([reading({ watts: 25 })])[0]!.evidence_age_s).toBe(3);
    expect(run([{ kind: "unreachable" }])[0]!.evidence_age_s).toBeUndefined();
    const first = classify(INITIAL_CLASSIFIER, reading({ watts: 0, observedAt: 1 }), 0);
    const second = classify(first.state, reading({ watts: 0, observedAt: 11, ageS: 4 }), 10_000, DOCK_PLUG_DEFAULTS, 1.25);
    expect(second.report).toMatchObject({ reading_age_s: 5.3, evidence_age_s: 15.3 });
  });

  it("中控時間倒退：前面的讀值不能拿來湊連續，也不會讓 evidence_age_s 小於 reading_age_s", () => {
    const out = run([
      reading({ watts: 13, observedAt: 1_000 }),
      reading({ watts: 13, observedAt: 1_030 }),
      reading({ watts: 0, observedAt: 10 }),
      reading({ watts: 0, observedAt: 40 }),
    ]);
    expect(out.map((r) => r.state)).toEqual(["unknown", "drawing", "drawing", "idle"]);
    for (const r of out.slice(1)) expect(r.evidence_age_s!).toBeGreaterThanOrEqual(r.reading_age_s!);
  });

  it("隔了超過有效期限才又讀到：不沿用斷線前的 drawing，從頭湊 2 筆", () => {
    const out = run([
      reading({ watts: 13, observedAt: 1 }),
      reading({ watts: 13, observedAt: 31 }),
      { kind: "unreachable" },
      reading({ watts: 0, observedAt: 631 }),
      reading({ watts: 0, observedAt: 661 }),
    ]);
    expect(out.map((r) => r.state)).toEqual(["unknown", "drawing", "unknown", "unknown", "idle"]);
    expect(out[3]).toMatchObject({ why: "no_reading" });
    // 隔 90 s（區網的有效期限）以內還是照常沿用。
    const short = run([reading({ watts: 13, observedAt: 1 }), reading({ watts: 13, observedAt: 31 }), { kind: "unreachable" }, reading({ watts: 0, observedAt: 121 })]);
    expect(short[3]!.state).toBe("drawing");
  });

  it("插座關著是 plug_off，超過 20 W 是 foreign_load，都不用等第二筆", () => {
    expect(run([reading({ plugOn: false })])[0]!.state).toBe("plug_off");
    expect(run([reading({ watts: 25 })])[0]!.state).toBe("foreign_load");
  });

  it("1.0～2.0 W 之間：保留前一個分類最多 60 s，之後變 unknown／between_thresholds", () => {
    const out = run(
      [
        reading({ watts: 13, observedAt: 1 }),
        reading({ watts: 13, observedAt: 31 }),
        reading({ watts: 1.5, observedAt: 61 }),
        reading({ watts: 1.5, observedAt: 91 }),
        reading({ watts: 1.5, observedAt: 121 }),
      ],
      30_000,
    );
    expect(out.map((r) => r.state)).toEqual(["unknown", "drawing", "drawing", "drawing", "drawing"]);
    const later = classify(
      { samples: [{ observedAt: 121, sample: "between" }], held: "drawing", heldOldestAt: 1, betweenSinceMs: 60_000 },
      reading({ watts: 1.5, observedAt: 151 }),
      60_000 + 61_000,
    ).report;
    expect(later).toMatchObject({ state: "unknown", why: "between_thresholds" });
  });

  it("讀值比 valid_s 舊就是 stale；區網 90、雲端 360（暫定）", () => {
    expect(run([reading({ ageS: 91 })])[0]).toMatchObject({ state: "unknown", why: "stale", source: "lan" });
    const cloud = run([reading({ watts: 13, observedAt: 1, ageS: 200, source: "tuya-cloud-control" }), reading({ watts: 13, observedAt: 301, ageS: 200, source: "tuya-cloud-control" })]);
    expect(cloud[1]).toMatchObject({ state: "drawing", source: "cloud", valid_s: 360 });
    expect(run([reading({ ageS: 361, source: "tuya-cloud-control" })])[0]).toMatchObject({ why: "stale" });
  });

  it("不認得的來源用比較短的 valid_s", () => {
    const out = run([reading({ watts: 0, observedAt: 1, source: "something" }), reading({ watts: 0, observedAt: 2, source: "something" })]);
    expect(out[1]).toMatchObject({ state: "idle", source: null, valid_s: 90 });
  });

  it("reading_age_s 加上 Nous 自己拿到回應之後過的秒數", () => {
    const first = classify(INITIAL_CLASSIFIER, reading({ watts: 0, observedAt: 1 }), 0);
    const second = classify(first.state, reading({ watts: 0, observedAt: 2, ageS: 4 }), 10_000, DOCK_PLUG_DEFAULTS, 1.25);
    expect(second.report.reading_age_s).toBe(5.3);
  });

  it("讀不到的情況一律是 unknown，不是 idle", () => {
    expect(run([{ kind: "unreachable" }])[0]).toEqual({ state: "unknown", watts: null, plug_on: null, reading_age_s: null, source: null, why: "hub_unreachable" });
    expect(run([{ kind: "hub_error" }])[0]!.why).toBe("hub_error");
    expect(run([{ kind: "not_configured" }])[0]!.why).toBe("not_configured");
    expect(run([reading({ available: false })])[0]!.why).toBe("plug_offline");
    expect(run([reading({ watts: null })])[0]!.why).toBe("no_metering");
    expect(run([reading({ ageS: null })])[0]!.why).toBe("no_reading");
  });

  it("中控一時連不到，不清掉前面的讀值：恢復後同方向的下一筆就能確認", () => {
    const out = run([reading({ watts: 13, observedAt: 1 }), { kind: "unreachable" }, reading({ watts: 13, observedAt: 31 })]);
    expect(out.map((r) => r.state)).toEqual(["unknown", "unknown", "drawing"]);
  });

  it("輸出符合 dock_power 的規則：unknown 帶 why、不帶 valid_s；有分類帶數字的 reading_age_s 與 valid_s、不帶 why", () => {
    const reports = [
      ...run([reading({ watts: 13, observedAt: 1 }), reading({ watts: 13, observedAt: 31 })]),
      ...run([reading({ plugOn: false })]),
      ...run([{ kind: "unreachable" }]),
    ];
    for (const r of reports) {
      if (r.state === "unknown") {
        expect(r.why).toBeTypeOf("string");
        expect(r.valid_s).toBeUndefined();
      } else {
        expect(r.why).toBeUndefined();
        expect(r.reading_age_s).toBeTypeOf("number");
        expect(r.valid_s).toBeGreaterThanOrEqual(10);
        expect(r.valid_s).toBeLessThanOrEqual(900);
      }
      expect(Object.keys(r).every((k) => ["evidence_age_s", "state", "watts", "plug_on", "reading_age_s", "source", "valid_s", "why"].includes(k))).toBe(true);
    }
  });
});
