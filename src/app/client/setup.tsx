import { ModelAccounts } from "../../agents/client/accounts.tsx";
import { Projects } from "../../projects/client/projects.tsx";
import { Resources } from "../../sandbox/client/resources.tsx";
import { Secrets } from "../../secrets/client/secrets.tsx";
import { useOverview } from "../../shared/client/overview.ts";
import { SideFoot } from "../../shared/client/side.tsx";
import { Skills } from "../../skills/client/skills.tsx";

/** Setup: what the agents work with. Each tab is the page of one slice. */

const TABS = [
  {
    hint: "Git repositories that sandboxes check out",
    id: "projects",
    title: "Projects",
  },
  {
    hint: "Containers that sandboxes can reach",
    id: "resources",
    title: "Shared resources",
  },
  { hint: "Instructions for one kind of work", id: "skills", title: "Skills" },
  {
    hint: "Credentials for sandboxes and models",
    id: "secrets",
    title: "Secrets",
  },
  {
    hint: "ChatGPT accounts for the models, with their limits",
    id: "accounts",
    title: "Model accounts",
  },
] as const;

const PANELS = {
  accounts: ModelAccounts,
  projects: Projects,
  resources: Resources,
  secrets: Secrets,
  skills: Skills,
};

export const SetupPage = (props: { readonly tab: string | null }) => {
  const { data, error, reload } = useOverview();
  if (data === null) {
    return <p class="empty">{error ?? "Loading…"}</p>;
  }
  const tab = TABS.find((one) => one.id === props.tab) ?? TABS[0];
  const Panel = PANELS[tab.id];
  /** How many definitions each part has. The accounts are not in the overview. */
  const counts: Record<string, number | undefined> = {
    projects: data.projects.length,
    resources: data.resources.length,
    secrets: data.secrets.length,
    skills: data.skills.length,
  };
  return (
    <div class="workspace">
      <aside class="workspace__side">
        <nav aria-label="Setup" class="side__scroll">
          <div class="side__head">
            <span class="label">Setup</span>
          </div>
          {TABS.map((one) => (
            <a
              aria-current={one.id === tab.id ? "page" : undefined}
              class="side__item"
              href={`/setup/${one.id}`}
              key={one.id}
            >
              <span class="truncate">{one.title}</span>
              <span class="spacer" />
              {counts[one.id] === undefined ? null : (
                <span class="side__count">{counts[one.id]}</span>
              )}
            </a>
          ))}
        </nav>
        <SideFoot />
      </aside>
      <section class="workspace__main">
        <div class="fpage stack">
          <div class="page-head page-head--tight">
            <div>
              <h1 class="title title--small">{tab.title}</h1>
              <p class="page-head__lede">{tab.hint}</p>
            </div>
          </div>
          <Panel key={tab.id} overview={data} reload={reload} />
        </div>
      </section>
    </div>
  );
};
