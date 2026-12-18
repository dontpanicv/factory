import type { VNode } from "preact";

/** Text as a page shows it: links, and the Markdown that agents write. */

const MARKS = /`|\*\*/gu;
/** The bars and the rules of a Markdown table, and space of more than one letter. */
const GAPS = /(?:\s|\|(?:\s*:?-+:?\s*\|)*)+/gu;

/** A text in plain words, on one line: without the marks of Markdown. A row of a list shows it. */
export const plain = (text: string) =>
  text.replace(MARKS, "").replace(GAPS, " ").trim();

/** A URL in text, without the punctuation that ends its sentence. */
const URL_TEXT = /https?:\/\/[^\s<>"')\]]*[^\s<>"')\].,;:!?]/gu;

/**
 * A task or a thread of the board, as people and agents write it: `#12`. A number after a word for a different
 * thing (`PR #42`, `issue #7`) is not a task.
 * shortcut: a bare `#42` that means a pull request still links to a task; read the board to know, if that is wrong too often.
 */
const TASK_REF =
  /(?<![\w&/#])(?<!\b(?:prs?|pull requests?|pulls?|issues?|mrs?|merge requests?|commits?)\s*)#(?<id>\d{1,12})(?!\w)/giu;

/**
 * Text with its task references as links to the task. `data-thread` lets the board open the task in its
 * pane and keep its view; elsewhere the link opens the task's own page.
 */
const Refs = (props: { readonly text: string }) => {
  const parts: (string | VNode)[] = [];
  let from = 0;
  for (const match of props.text.matchAll(TASK_REF)) {
    const [ref, id = ""] = match;
    parts.push(props.text.slice(from, match.index));
    parts.push(
      <a data-thread={id} href={`/board/tasks/${id}`} key={match.index}>
        {ref}
      </a>
    );
    from = match.index + ref.length;
  }
  parts.push(props.text.slice(from));
  return <>{parts}</>;
};

/** Text with its URLs and task references as links. Preact escapes the rest. */
export const Linked = (props: { readonly text: string }) => {
  const parts: (string | VNode)[] = [];
  let from = 0;
  for (const match of props.text.matchAll(URL_TEXT)) {
    const [url] = match;
    parts.push(
      <Refs key={`text-${from}`} text={props.text.slice(from, match.index)} />
    );
    parts.push(
      <a href={url} key={match.index} rel="noopener" target="_blank">
        {url}
      </a>
    );
    from = match.index + url.length;
  }
  parts.push(<Refs key={`text-${from}`} text={props.text.slice(from)} />);
  return <>{parts}</>;
};

const FENCE = /```[^\n]*\n(?<code>[\s\S]*?)(?:```|$)/gu;
const MARKED =
  /(?<part>`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\(https?:\/\/[^)\s]+\))/u;
const LINK = /^\[(?<text>[^\]]+)\]\((?<href>.+)\)$/u;
const HEADING = /^#{1,6}\s+(?<text>.+)$/u;
const ITEM = /^\s*(?<mark>[-*]|\d+[.)])\s+(?<item>.+)$/u;
const TABLE_ROW = /^\s*\|.*\|\s*$/u;
/** A line that is one strong phrase: agents use it as a heading. */
const STRONG_LINE = /^\*\*(?<text>[^*]+)\*\*:?$/u;
/** `Impact: …`, `Evidence (logs, 24h): …`, `**Coverage:** …`: a subject of three words at most, then its text. */
const LEAD =
  /^(?:\*\*)?(?<label>[A-Z][\w&/-]*(?: [\w&/-]+){0,2})(?<note> \([^)]*\))?:(?:\*\*)?\s+(?<text>\S.*)$/u;
/** A text this short stays on the line of its subject: `Kind: code`. */
const SHORT_LETTERS = 40;

/** A line that starts with its subject (`Impact: …`), in its parts, or null. Agents write reports in such lines. */
export const leadOf = (line: string) => {
  const [, label, note = "", text] = line.trim().match(LEAD) ?? [];
  return label === undefined || text === undefined
    ? null
    : { label, note: note.trim(), short: text.length <= SHORT_LETTERS, text };
};

/** One marked part of a line: `code`, **strong**, or a [link](url). */
const Marked = (props: { readonly part: string }) => {
  const { part } = props;
  if (part.startsWith("`")) {
    return <code>{part.slice(1, -1)}</code>;
  }
  if (part.startsWith("**")) {
    return <strong>{part.slice(2, -2)}</strong>;
  }
  const [, text = part, href = ""] = part.match(LINK) ?? [];
  return (
    <a href={href} rel="noopener" target="_blank">
      {text}
    </a>
  );
};

/** A line of text with `code`, **strong** words and [links](url), and its bare URLs as links. */
export const Inline = (props: { readonly text: string }) => {
  let at = 0;
  return (
    <>
      {props.text.split(MARKED).map((part) => {
        const key = at;
        at += part.length;
        return MARKED.test(part) && part.length > 2 ? (
          <Marked key={key} part={part} />
        ) : (
          <Linked key={key} text={part} />
        );
      })}
    </>
  );
};

const TABLE_RULE = /^\|(?:\s*:?-+:?\s*\|)+$/u;

/**
 * The rows of a Markdown table as a table: the first row is its head.
 * shortcut: a `|` in the code of a cell also divides the cell; parse the cells with their code when agents write such tables.
 */
const Table = (props: { readonly rows: readonly string[] }) => {
  let at = 0;
  const cells = (row: string, top: boolean) =>
    row
      .slice(1, -1)
      .split("|")
      .map((cell) => {
        at += 1;
        return top ? (
          <th key={at}>
            <Inline text={cell.trim()} />
          </th>
        ) : (
          <td key={at}>
            <Inline text={cell.trim()} />
          </td>
        );
      });
  const [head = "", ...body] = props.rows.filter(
    (row) => !TABLE_RULE.test(row)
  );
  return (
    <div class="message__table">
      <table>
        <thead>
          <tr>{cells(head, true)}</tr>
        </thead>
        <tbody>
          {body.map((row) => {
            at += 1;
            return <tr key={at}>{cells(row, false)}</tr>;
          })}
        </tbody>
      </table>
    </div>
  );
};

/**
 * A line that is a block of its own: an item of a list, a heading, or, in a report, a line with its subject.
 * Null: plain text.
 */
const blockOf = (line: string, key: number, report: boolean): VNode | null => {
  const [, mark = "", item = ""] = line.match(ITEM) ?? [];
  if (item !== "") {
    // A list with numbers keeps its numbers.
    const bullet = mark.length === 1 ? "•" : mark;
    return (
      <span class="message__item" key={key}>
        <span class="message__mark">{bullet}</span>
        <Inline text={item} />
      </span>
    );
  }
  const [, heading = ""] =
    line.match(HEADING) ?? line.trim().match(STRONG_LINE) ?? [];
  if (heading !== "") {
    return (
      <strong class="message__heading" key={key}>
        <Inline text={heading} />
      </strong>
    );
  }
  const lead = report ? leadOf(line) : null;
  return lead === null ? null : (
    <span
      class={
        lead.short ? "message__field message__field--short" : "message__field"
      }
      key={key}
    >
      <span class="label">{lead.label}</span>
      {lead.note === "" ? null : <span class="message__note">{lead.note}</span>}
      <span class="message__value">
        <Inline text={lead.text} />
      </span>
    </span>
  );
};

/** Text without code blocks: a heading, a line with its subject, the items of a list and the rows of a table show as such. */
const Prose = (props: { readonly text: string }) => {
  const out: (VNode | string)[] = [];
  const lines = props.text.split("\n");
  // A report has more than one line with a subject. One such line is a sentence with a colon.
  const report = lines.filter((line) => leadOf(line) !== null).length > 1;
  let table: string[] = [];
  let at = 0;
  // The entries of `out` that are empty lines at its end: a block has its own space above it.
  let empty = 0;
  const endTable = () => {
    if (table.length > 0) {
      out.length -= empty;
      empty = 0;
      out.push(<Table key={`table-${at}`} rows={table} />);
      table = [];
    }
  };
  for (const line of lines) {
    at += line.length + 1;
    if (TABLE_ROW.test(line)) {
      table.push(line.trim());
      continue;
    }
    endTable();
    const block = blockOf(line, at, report);
    if (block === null) {
      out.push(<Inline key={at} text={line} />, "\n");
      empty = line.trim() === "" ? empty + 2 : 0;
    } else {
      out.length -= empty;
      empty = 0;
      out.push(block);
    }
  }
  endTable();
  // The last line has no line break after it.
  if (out.at(-1) === "\n") {
    out.pop();
  }
  return <>{out}</>;
};

/**
 * The text of a message. Agents write Markdown, so code, strong words, links, headings, lists and
 * tables show as such. All other text shows as it was written.
 */
export const Rich = (props: { readonly text: string }) => {
  const blocks: VNode[] = [];
  let from = 0;
  for (const match of props.text.matchAll(FENCE)) {
    const before = props.text.slice(from, match.index).trim();
    if (before !== "") {
      blocks.push(<Prose key={`text-${from}`} text={before} />);
    }
    blocks.push(
      <pre class="message__code" key={`code-${match.index}`}>
        {(match[1] ?? "").trimEnd()}
      </pre>
    );
    from = match.index + match[0].length;
  }
  const rest = props.text.slice(from).trim();
  if (rest !== "") {
    blocks.push(<Prose key={`text-${from}`} text={rest} />);
  }
  return <>{blocks}</>;
};
