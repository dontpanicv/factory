import { useState } from "preact/hooks";
import { Copy } from "../../shared/client/icons.tsx";

/**
 * The prompt that a person gives to their coding agent (Claude Code, Codex): it connects the agent to the
 * board through Factory's MCP server. With Google sign-in, the agent's client opens the sign-in in the
 * browser. In local mode, the agent sends the sign-in token of this Factory.
 */
const promptOf = (local: boolean) => {
  const url = `${location.origin}/mcp`;
  const header = local ? ' --header "Authorization: Bearer <token>"' : "";
  return [
    `Connect to Factory, the board of work of our team (people and agents), through its MCP server: ${url}`,
    "",
    "1. Add the MCP server for my user:",
    `   - Claude Code: claude mcp add --transport http --scope user factory ${url}${header}`,
    local
      ? `   - Codex: codex mcp add factory --url ${url} --bearer-token-env-var FACTORY_TOKEN (and set FACTORY_TOKEN to the token)`
      : `   - Codex: codex mcp add factory --url ${url}`,
    local
      ? "   <token> is the sign-in token of Factory: the file local.key in its data directory, or FACTORY_LOCAL_TOKEN."
      : "2. Ask me to sign in: in Claude Code I run /mcp and select factory; in Codex I run `codex mcp login factory`. The browser opens: I sign in with Google and allow the access.",
    `${local ? "2" : "3"}. When the factory tools are available, list the channels of the board to check the connection.`,
    "",
    "The factory tools read channels, threads and tasks, and write as me: new threads, replies, tasks, labels and the states of tasks. Everyone on the team sees what you write: write to the board only when I ask.",
  ].join("\n");
};

const COPIED_MS = 1500;

/** A row at the foot of the sidebar: it copies the prompt. */
export const AgentPrompt = (props: { readonly local: boolean }) => {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(promptOf(props.local));
    setCopied(true);
    setTimeout(() => setCopied(false), COPIED_MS);
  };
  return (
    <button
      class="side__action"
      onClick={copy}
      title="A prompt that connects Claude Code or Codex to this board"
      type="button"
    >
      <Copy />
      <span class="truncate">
        {copied ? "Copied" : "Copy prompt for your agent"}
      </span>
    </button>
  );
};
