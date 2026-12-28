import type { MapNode } from "./core"
import { t } from "./i18n"

const n = (
  id: string,
  parent: string | null,
  order: number,
  title: string,
  extra: Partial<MapNode> = {},
): MapNode => ({ id, parent, order, title, ...extra })

const buildList = (): MapNode[] => [
  n("root", null, 0, t("sample.app"), { icon: "🎮" }),
  n("forecast", "root", 0, t("sample.forecast"), {
    icon: "🎯",
    side: "right",
    references: [
      { kind: "file", title: t("sample.forecastFile"), target: `docs/${t("sample.forecastFile")}` },
      { kind: "link", title: "Weather API docs", target: "https://open-meteo.com/en/docs" },
    ],
  }),
  n("hourly", "forecast", 0, t("sample.hourly"), { icon: "🔷" }),
  n("alerts", "forecast", 1, t("sample.alertRule"), { icon: "🏁" }),
  n("sync", "root", 1, "Sync", {
    icon: "🌐",
    side: "left",
    references: [
      { kind: "file", title: "station-sync.ts", target: "src/station-sync.ts" },
      { kind: "file", title: t("sample.formatFile"), target: `docs/${t("sample.formatFile")}` },
      { kind: "file", title: t("sample.stationsFile"), target: `docs/${t("sample.stationsFile")}` },
      { kind: "link", title: "WebSockets (MDN)", target: "https://developer.mozilla.org/docs/Web/API/WebSockets_API" },
      { kind: "link", title: t("sample.wsLibrary"), target: "https://github.com/websockets/ws" },
      { kind: "link", title: t("sample.offlineLink"), target: "https://web.dev/learn/pwa" },
    ],
  }),
  n("orch", "sync", 0, t("sample.deliverOnline"), {
    icon: "🤖",
    agent: {
      ref: "orch",
      role: "orchestrator",
      provider: "opencode",
      model: "claude-opus-5-5",
      state: "working",
      contextUsed: 0.31,
      activity: t("sample.orchActivity"),
      tasks: [
        { title: t("sample.taskScope"), status: "done" },
        { title: t("sample.taskDistribute"), status: "in_progress" },
        { title: t("sample.taskIntegrate"), status: "pending" },
        { title: t("sample.taskValidate"), status: "pending" },
      ],
    },
  }),
  n("stations", "orch", 0, t("sample.stationSync"), {
    agent: {
      ref: "stations",
      role: "lead",
      provider: "opencode",
      model: "claude-sonnet-5-5",
      state: "working",
      contextUsed: 0.62,
      activity: t("sample.stationActivity"),
      tasks: [
        { title: t("sample.taskFormat"), status: "done" },
        { title: t("sample.taskStations"), status: "done" },
        { title: t("sample.taskAggregate"), status: "in_progress" },
        { title: t("sample.taskRetry"), status: "pending" },
        { title: t("sample.taskExpiry"), status: "pending" },
        { title: t("sample.taskLoad"), status: "pending" },
        { title: t("sample.taskDocument"), status: "pending" },
      ],
    },
  }),
  n("sync-tests", "stations", 0, t("sample.syncTests"), {
    agent: {
      ref: "sync-tests",
      role: "subagent",
      provider: "opencode",
      model: "claude-haiku-5-5",
      state: "waiting_user",
      contextUsed: 0.18,
      activity: t("sample.syncActivity"),
      tasks: [
        { title: t("sample.taskSubscribe"), status: "done" },
        { title: t("sample.taskUnsubscribe"), status: "done" },
        { title: t("sample.taskInvalid"), status: "done" },
        { title: t("sample.taskRetry"), status: "in_progress" },
      ],
    },
  }),
  n("visual", "root", 2, t("sample.visual"), {
    icon: "🎨",
    side: "right",
    references: [{ kind: "file", title: t("sample.mockupFile"), target: `design/${t("sample.mockupFile")}` }],
  }),
  n("palette", "visual", 0, t("sample.palette")),
]

export const sampleMap = {
  rootId: "root",
  get nodes(): Record<string, MapNode> {
    return Object.fromEntries(buildList().map((node) => [node.id, node]))
  },
}
