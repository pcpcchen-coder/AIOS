// 新版影子模式可以多送給模型的項目（內容見 context.ts）。獨立一個檔：設定檔也要用，不讓它牽到通話那一邊。

/** 可以個別同意的項目。前兩個是觸發：沒列出來就不會因為它想一輪。 */
export const SEND_ITEMS = ["talk_ended", "long_quiet", "since_talk", "talks_today", "last_action", "actions_today"] as const;
export type SendItem = (typeof SEND_ITEMS)[number];
