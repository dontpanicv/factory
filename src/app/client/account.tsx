import { AgentPrompt } from "../../board/client/agent.tsx";
import { Avatar } from "../../board/client/message.tsx";
import type { User } from "../../identity/client/login.tsx";
import { signOut } from "../../identity/client/login.tsx";
import { LogOut } from "../../shared/client/icons.tsx";

/** The signed-in person at the foot of the sidebars: who it is, the sign-out, and the prompt for their agent. */
export const Account = (props: { readonly user: User }) => (
  <>
    <div class="account">
      <Avatar name={props.user.name} />
      <div class="account__who">
        <span class="account__name truncate">{props.user.name}</span>
        <span
          class="account__sub truncate"
          title={props.user.local ? "Google sign-in is not configured" : ""}
        >
          {props.user.local ? "local mode" : props.user.email}
        </span>
      </div>
      {props.user.local ? null : (
        <button
          aria-label="Sign out"
          class="side__tool"
          onClick={signOut}
          title="Sign out"
          type="button"
        >
          <LogOut />
        </button>
      )}
    </div>
    <AgentPrompt local={props.user.local} />
  </>
);
