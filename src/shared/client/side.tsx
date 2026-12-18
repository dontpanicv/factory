import type { ComponentChildren } from "preact";
import { createContext } from "preact";
import { useContext } from "preact/hooks";

/** What the shell shows at the foot of each sidebar: who is signed in, and what they can do with it. */
export const SideFootContext = createContext<ComponentChildren>(null);

export const SideFoot = () => {
  const foot = useContext(SideFootContext);
  return foot === null ? null : <div class="side__foot">{foot}</div>;
};
