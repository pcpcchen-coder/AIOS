// fixture（合成，mock）：假的中控 GET /api/v1/devices/{id} 回應，只有分類會讀的欄位。
// 不是真的插座資料：設備 ID、名稱都用代號 dock_plug，瓦數是合成值（使用者看曲線說的「約 13 W／0 W」只拿來挑合成值的大小）。

export interface FakePlugOptions {
  watts?: number | null;
  plugOn?: boolean | null;
  available?: boolean;
  ageS?: number | null;
  observedAt?: number | null;
  source?: string | null;
  /** telemetry.source；不給就和 state.source 一樣。 */
  telemetrySource?: string | null;
  energyKwh?: number | null;
}

export function fakePlugDevice(o: FakePlugOptions = {}): Record<string, unknown> {
  const source = o.source === undefined ? "tuya-lan" : o.source;
  const metrics: Record<string, unknown>[] = [];
  if (o.watts !== null) metrics.push({ key: "power_usage", code: "cur_power", label: "功率", unit: "W", precision: 1, group: "energy", value: o.watts ?? 13.1, alarm: false });
  if (o.energyKwh !== undefined) metrics.push({ key: "energy", code: "add_ele", label: "設備累積用電", unit: "kWh", precision: 3, group: "energy", value: o.energyKwh, alarm: false });
  return {
    mock: true,
    id: "dock_plug",
    name: "dock_plug",
    adapter: "tuya",
    kind: "plug",
    state: {
      source,
      observed_at: o.observedAt === undefined ? 1_000 : o.observedAt,
      fresh: true,
      available: o.available ?? true,
      values: { power: o.plugOn === undefined ? true : o.plugOn, channels: [], dps: {} },
      age_seconds: o.ageS === undefined ? 3 : o.ageS,
      error: null,
    },
    telemetry: { metrics, status: "live", source: o.telemetrySource === undefined ? source : o.telemetrySource },
  };
}
