// F094.4 — shadcn dashboard-01's table, rebuilt on @broberg/data-table inside
// @broberg/app-shell, with invented data. Run: pnpm --filter data-table-example dev
import "@broberg/theme/css/palettes.css";
import "@broberg/app-shell/css/app-shell.css";
import "@broberg/data-table/css/data-table.css";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { initPalette, initTheme } from "@broberg/theme";
import { AppShell, Drawer, PageTabs } from "@broberg/app-shell/preact";
import { DataTable, type Column } from "@broberg/data-table/preact";
import type { UserStorage } from "@broberg/data-table";

// F094.14 — the choices follow the user: two calls to our own server (server.ts).
const settingsUrl = (key: string) => `/api/table-settings/${encodeURIComponent(key)}`;
const userStorage: UserStorage = {
  load: async (key) => (await (await fetch(settingsUrl(key))).json()).value,
  save: (key, value) => fetch(settingsUrl(key), { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ value }) }),
  onError: (error) => console.error(error),
};

initTheme();
initPalette();

interface Section {
  id: string;
  header: string;
  type: string;
  status: "Done" | "In Process" | "Not Started";
  target: number;
  limit: number;
  reviewer: string;
  tab: "outline" | "performance" | "personnel" | "focus";
}

const TYPES = ["Cover page", "Table of contents", "Narrative", "Technical content", "Plain language", "Legal", "Visual", "Financial", "Research", "Planning"];
const HEADERS = [
  "Cover page", "Table of contents", "Executive summary", "Technical approach", "Design", "Capabilities",
  "Integration with existing systems", "Innovation and advantages", "Overview of EMR's innovative solutions",
  "Advanced algorithms and machine learning", "Adaptive communication protocols", "Advantages over current technologies",
  "Past performance", "Customer feedback and satisfaction levels", "Implementation challenges and solutions",
  "Security measures and data protection policies", "Scalability and future-proofing", "Cost-benefit analysis",
  "User training and onboarding experience", "Future development roadmap", "System architecture overview",
  "Risk management plan", "Compliance documentation", "Project timeline", "Team structure and roles",
];
const STATUSES: Section["status"][] = ["Done", "In Process", "Not Started"];
const REVIEWERS = [
  { value: "eddie", label: "Eddie Lake" },
  { value: "jamik", label: "Jamik Tashpulatov" },
  { value: "emily", label: "Emily Whalen" },
  { value: "", label: "Assign reviewer" },
];
const TABS: Section["tab"][] = ["outline", "outline", "performance", "personnel", "outline", "focus"];

const initial: Section[] = HEADERS.map((header, i) => ({
  id: String(i + 1),
  header,
  type: TYPES[i % TYPES.length],
  status: STATUSES[i % 3],
  target: 10 + ((i * 7) % 30),
  limit: 5 + ((i * 11) % 25),
  reviewer: REVIEWERS[i % REVIEWERS.length].value,
  tab: TABS[i % TABS.length],
}));

const columns: Column<Section>[] = [
  { id: "header", header: "Header", sortable: true, hideable: false },
  { id: "type", header: "Section type", cell: "badge" },
  { id: "status", header: "Status", cell: "status", statusTone: (v) => (v === "Done" ? "done" : v === "In Process" ? "progress" : "pending") },
  { id: "target", header: "Target", cell: "number", sortable: true },
  { id: "limit", header: "Limit", cell: "number", sortable: true },
  { id: "reviewer", header: "Reviewer", cell: "select", options: REVIEWERS },
];

function App() {
  const [url, setUrl] = useState(location.pathname + location.search);
  const [rows, setRows] = useState(initial);
  // F094.9 + F092.38 — a click on a row opens it in a Drawer.
  const [openId, setOpenId] = useState<string | null>(null);
  const openRow = rows.find((r) => r.id === openId) ?? null;
  useEffect(() => {
    const onPop = () => setUrl(location.pathname + location.search);
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, []);
  const navigate = (href: string) => {
    history.pushState(null, "", href);
    setUrl(href);
  };
  const tab = (new URLSearchParams(url.split("?")[1] ?? "").get("tab") ?? "outline") as Section["tab"];
  const count = (t: Section["tab"]) => rows.filter((r) => r.tab === t).length;
  const label = (text: string, t: Section["tab"]) => (t === "outline" ? text : <>{text} <span class="ex-count">{count(t)}</span></>);

  return (
    <AppShell
      brand={<strong>Acme Inc.</strong>}
      groups={[{ label: "Home", items: [{ id: "dashboard", label: "Dashboard", href: "/" }] }]}
      currentPath="/"
      onNavigate={navigate}
      user={{ name: "Example User", email: "user@example.com" }}
      userMenu={{ accountHref: "#", onSignOut: () => {} }}
      title="Documents"
      lang="da"
    >
      <PageTabs
        currentUrl={url}
        onNavigate={navigate}
        tabs={[
          { id: "outline", label: label("Outline", "outline") },
          { id: "performance", label: label("Past Performance", "performance") },
          { id: "personnel", label: label("Key Personnel", "personnel") },
          { id: "focus", label: label("Focus Documents", "focus") },
        ]}
      />
      <div class="ex-page">
      <DataTable
        key={tab}
        userStorage={userStorage}
        columns={columns}
        rows={rows.filter((r) => r.tab === tab)}
        getRowId={(r) => r.id}
        selectable
        onCellChange={(rowId, columnId, value) =>
          setRows((all) => all.map((r) => (r.id === rowId ? { ...r, [columnId]: value } : r)))
        }
        rowActions={[
          { label: "Edit", onSelect: () => {} },
          { label: "Make a copy", onSelect: (r) => setRows((all) => [...all, { ...r, id: String(all.length + 1) }]) },
          "separator",
          { label: "Delete", onSelect: (r) => setRows((all) => all.filter((x) => x.id !== r.id)), destructive: true },
        ]}
        onReorder={(ids) =>
          setRows((all) => {
            // The table reorders this tab's rows; the other tabs keep their places.
            const byId = new Map(all.map((r) => [r.id, r]));
            const moved = ids.map((id) => byId.get(id)!);
            let i = 0;
            return all.map((r) => (r.tab === tab ? moved[i++] : r));
          })
        }
        columnStorageKey="example-data-table-columns"
        sortStorageKey="example-data-table-sort"
        onRowClick={(r) => setOpenId(r.id)}
      />
      </div>
      <Drawer open={openRow !== null} onClose={() => setOpenId(null)} title={openRow?.header ?? ""} testId="section-drawer">
        {openRow ? (
          <div class="ex-drawer">
            <dl>
              <dt>Section type</dt><dd data-testid="section-drawer-type">{openRow.type}</dd>
              <dt>Status</dt><dd data-testid="section-drawer-status">{openRow.status}</dd>
              <dt>Target</dt><dd>{openRow.target}</dd>
              <dt>Limit</dt><dd>{openRow.limit}</dd>
            </dl>
            <label>Note<textarea data-testid="section-drawer-note" rows={4} /></label>
          </div>
        ) : null}
      </Drawer>
    </AppShell>
  );
}

render(<App />, document.getElementById("app")!);
