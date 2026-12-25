import type { EventMessage } from "../../shared/duck-link.ts";
import { ChargingLog } from "./charging-log.ts";
import { loadDockPlugConfig } from "./dock-plug-config.ts";
import { DockPlugMonitor, dockPlugHubClient, type DockPlugHubClient, type DockPlugStatus } from "./dock-plug-monitor.ts";
import { troubleLog, troubleOf } from "./dock-plug-trouble.ts";
import type { DuckLinkHub } from "./link.ts";

// 充電座插座監看的接線（批 3，ADR-0033）：設定檔＋中控＋duck-link hub＋充電紀錄。
// 只在 NOUS_DUCK=on 而且 NOUS_DUCK_DOCK_PLUG=on 時由 nous.ts 建立；關著時不建立、不輪詢、不寫檔。
// 設備 ID 只從本機 duck/dock-plug.json 讀，不進 log。

/** dock_power 不是動作，鴨子收到就回 ack；等久了只會拖慢下一次輪詢。 */
const TTL_MS = 5_000;
const ACK_TIMEOUT_MS = 3_000;

export interface DockPlugServiceOptions {
  configDir: string;
  link: Pick<DuckLinkHub, "snapshot" | "sendCommand" | "onEvent" | "onLink">;
  /** 中控的網址與權杖（SMARTHOME_URL、SMARTHOME_TOKEN）；權杖只留在本機核心。 */
  hub: { url: string | null; token: string | null };
  log: (line: string) => void;
  /** 測試用：假中控。 */
  client?: DockPlugHubClient;
  pollMs?: number;
  now?: () => number;
}

export interface DockPlugService {
  status(): DockPlugStatus;
  charging: ChargingLog;
  stop(): void;
}

/** 設定檔不合理時回 null（記一行 log），不用猜的值繼續跑。 */
export function startDockPlug(o: DockPlugServiceOptions): DockPlugService | null {
  const loaded = loadDockPlugConfig(o.configDir);
  if (!loaded.ok) {
    o.log(`充電座插座：沒有啟動，${loaded.error}`);
    return null;
  }
  const { deviceId, settings, refresh } = loaded.config;
  const { url, token } = o.hub;
  const client = o.client ?? (url && token ? dockPlugHubClient({ url, token }) : null);
  const missing = [...(deviceId ? [] : ["duck/dock-plug.json 的 device_id"]), ...(client ? [] : ["SMARTHOME_URL、SMARTHOME_TOKEN"])];
  o.log(missing.length ? `充電座插座：還沒設定好（缺 ${missing.join("；")}），會告訴鴨子「不知道有沒有在充電」` : "充電座插座：開始監看（只讀，不開關插座）");

  const charging = new ChargingLog({ dir: o.configDir, log: o.log, ...(o.now ? { now: o.now } : {}) });
  const duck = () => {
    const s = o.link.snapshot();
    return { voltageV: s.connected ? (s.state?.battery?.voltage_v ?? null) : null };
  };

  let problem: string | null = null;
  const note = (next: string | null): void => {
    // 每 10 s 一次，同一個問題只記一次。
    if (next !== null && next !== problem) o.log(`充電座插座：${next}`);
    problem = next;
  };

  const monitor = new DockPlugMonitor({
    client: client ?? { getDevice: async () => ({ kind: "unreachable" }), refresh: async () => ({ kind: "unreachable" }) },
    deviceId: client ? deviceId : null,
    settings,
    refresh,
    log: o.log,
    ...(o.pollMs !== undefined ? { pollMs: o.pollMs } : {}),
    ...(o.now ? { now: o.now } : {}),
    duckSupports: () => {
      const s = o.link.snapshot();
      return s.connected && s.hello?.dock_power === true;
    },
    send: async (params) => {
      const r = await o.link.sendCommand("dock_power", { ...params }, { ttlMs: TTL_MS, ackTimeoutMs: ACK_TIMEOUT_MS });
      if (r.kind === "ack") note(r.ack.status === "rejected" ? `鴨子沒有收下 dock_power（${r.ack.reason ?? "沒有原因"}）` : null);
      else if (r.kind === "not_sent" && r.why === "invalid") note("dock_power 不符合 duck-link schema，沒有送出");
      else if (r.kind === "no_ack") note("鴨子沒有回覆 dock_power");
    },
  });

  const trouble = troubleLog(o.log, o.now ?? Date.now);
  // 回充確認窗確認的那一段充電記成 dock_window；離座或那一段結束後重新算。
  let confirmedByWindow = false;
  const off = [
    monitor.onReport((report, reading, held) => {
      trouble(troubleOf(report, monitor.httpStatus, settings.validS));
      if (charging.observe(report, reading, duck(), { byWindow: confirmedByWindow, held })) confirmedByWindow = false; // 這一段結束了
    }),
    o.link.onEvent((event: EventMessage) => {
      monitor.onDuckEvent(event.event, event.data);
      if (event.event === "undocked") {
        confirmedByWindow = false;
        charging.undocked(duck());
      } else if ((event.event === "docked" || event.event === "mission_done") && event.data?.charging_signal === "dock_plug" && event.data?.docked !== false) confirmedByWindow = true;
    }),
    // 斷線時導航會提早結束確認窗（ADR-0033 §6.2），這邊也不用再補讀。
    o.link.onLink((change) => {
      if (change.up) monitor.tick().catch((e: unknown) => o.log(`充電座插座：連上時的輪詢失敗（${e instanceof Error ? e.message : String(e)}）`)); // 連上就送一次，不等下一次輪詢
      else monitor.endConfirmWindow();
    }),
  ];
  monitor.start();

  let stopped = false;
  return {
    status: () => monitor.status(),
    charging,
    stop: () => {
      if (stopped) return;
      stopped = true;
      monitor.stop();
      for (const f of off) f();
      charging.shutdown(duck());
    },
  };
}
