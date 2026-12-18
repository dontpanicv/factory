import type { Option } from "../../shared/client/select.tsx";
import { Select } from "../../shared/client/select.tsx";

/**
 * When a schedule runs, in words a person picks: every day at 08:00, Monday to Friday, on chosen
 * days, every month. Factory keeps a cron; a cron that has no such words stays a custom cron.
 */

type Repeat = "cron" | "daily" | "hourly" | "monthly" | "weekdays" | "weekly";

export interface When {
  readonly cron: string;
  /** The day of the month. */
  readonly day: number;
  /** The days of the week, as cron numbers: 0 is Sunday. */
  readonly days: readonly string[];
  /** The minute of each hour. */
  readonly minute: number;
  readonly repeat: Repeat;
  /** `HH:MM`. */
  readonly time: string;
  readonly zone: string;
}

const REPEATS: readonly Option[] = [
  { label: "Every hour", value: "hourly" },
  { label: "Every day", value: "daily" },
  { label: "Monday to Friday", value: "weekdays" },
  { label: "On chosen days", value: "weekly" },
  { label: "Every month", value: "monthly" },
  { label: "Custom (cron)", value: "cron" },
];
const AT_TIME: readonly Repeat[] = ["daily", "weekdays", "weekly", "monthly"];
const DAYS = [
  ["1", "Mon"],
  ["2", "Tue"],
  ["3", "Wed"],
  ["4", "Thu"],
  ["5", "Fri"],
  ["6", "Sat"],
  ["0", "Sun"],
] as const;
const NUMBER = /^\d{1,2}$/u;
const DAY_LIST = /^[0-7](?:,[0-7])*$/u;
const SPACES = /\s+/u;

const pad = (value: string) => value.padStart(2, "0");

/** The words of a cron, or `repeat: "cron"` when it has none. */
export const whenOf = (cron: string, zone: string): When => {
  const custom: When = {
    cron,
    day: 1,
    days: ["1"],
    minute: 0,
    repeat: "cron",
    time: "08:00",
    zone,
  };
  const [minute = "", hour = "", day = "", month = "", weekday = "", ...rest] =
    cron.trim().split(SPACES);
  if (rest.length > 0 || month !== "*" || !NUMBER.test(minute)) {
    return custom;
  }
  if (hour === "*") {
    return day === "*" && weekday === "*"
      ? { ...custom, minute: Number(minute), repeat: "hourly" }
      : custom;
  }
  if (!NUMBER.test(hour)) {
    return custom;
  }
  const at = { ...custom, time: `${pad(hour)}:${pad(minute)}` };
  if (day !== "*") {
    return NUMBER.test(day) && weekday === "*"
      ? { ...at, day: Number(day), repeat: "monthly" }
      : custom;
  }
  if (weekday === "*") {
    return { ...at, repeat: "daily" };
  }
  if (weekday === "1-5") {
    return { ...at, repeat: "weekdays" };
  }
  return DAY_LIST.test(weekday)
    ? {
        ...at,
        days: [
          ...new Set(
            weekday.split(",").map((one) => (one === "7" ? "0" : one))
          ),
        ],
        repeat: "weekly",
      }
    : custom;
};

export const cronOf = (when: When) => {
  const [hour = "8", minute = "0"] = when.time.split(":");
  const at = `${Number(minute)} ${Number(hour)}`;
  switch (when.repeat) {
    case "hourly":
      return `${when.minute} * * * *`;
    case "daily":
      return `${at} * * *`;
    case "weekdays":
      return `${at} * * 1-5`;
    case "weekly":
      return `${at} * * ${when.days.toSorted().join(",")}`;
    case "monthly":
      return `${at} ${when.day} * *`;
    default:
      return when.cron.trim();
  }
};

/** When it runs, in one line. */
export const describe = (when: When) => {
  switch (when.repeat) {
    case "hourly":
      return `every hour at minute ${when.minute}`;
    case "daily":
      return `every day at ${when.time}`;
    case "weekdays":
      return `Monday to Friday at ${when.time}`;
    case "weekly":
      return when.days.length === 0
        ? "choose at least one day"
        : `every ${DAYS.filter(([value]) => when.days.includes(value))
            .map(([, label]) => label)
            .join(", ")} at ${when.time}`;
    case "monthly":
      return `on day ${when.day} of each month at ${when.time}`;
    default:
      return `cron ${when.cron}`;
  }
};

/** The fields of the form now. A field that does not show keeps its value from `before`. */
export const readWhen = (form: HTMLFormElement, before: When): When => {
  const data = new FormData(form);
  const text = (name: string, fallback: string) =>
    data.has(name) ? String(data.get(name)) : fallback;
  const repeat = text("repeat", before.repeat) as Repeat;
  return {
    // A person who goes to a custom cron starts from the cron of the words.
    cron:
      repeat === "cron" && before.repeat !== "cron"
        ? cronOf(before)
        : text("cron", before.cron),
    day: Number(text("day", String(before.day))),
    days:
      before.repeat === "weekly"
        ? data.getAll("days").map(String)
        : before.days,
    minute: Number(text("minute", String(before.minute))),
    repeat,
    time: text("time", before.time) || before.time,
    zone: text("zone", before.zone).trim(),
  };
};

/** The fields of when a schedule runs. The form reads them with `readWhen` on each input. */
export const WhenFields = (props: { readonly when: When }) => {
  const { when } = props;
  return (
    <div class="when">
      <div class="field">
        <span class="label">Repeat</span>
        <Select
          label="Repeat"
          name="repeat"
          options={REPEATS}
          value={when.repeat}
        />
      </div>
      {when.repeat === "hourly" ? (
        <label class="field">
          <span class="label">At minute</span>
          <input
            class="input mono"
            defaultValue={String(when.minute)}
            max="59"
            min="0"
            name="minute"
            required
            type="number"
          />
        </label>
      ) : null}
      {when.repeat === "monthly" ? (
        <label class="field">
          <span class="label">On day</span>
          <input
            class="input mono"
            defaultValue={String(when.day)}
            max="31"
            min="1"
            name="day"
            required
            type="number"
          />
        </label>
      ) : null}
      {AT_TIME.includes(when.repeat) ? (
        <label class="field">
          <span class="label">At</span>
          <input
            class="input mono"
            defaultValue={when.time}
            name="time"
            required
            type="time"
          />
        </label>
      ) : null}
      {when.repeat === "cron" ? (
        <label class="field">
          <span class="label">Cron: minute hour day month weekday</span>
          <input
            class="input mono"
            defaultValue={when.cron}
            name="cron"
            placeholder="0 8 * * 1-5"
            required
          />
        </label>
      ) : null}
      <label class="field">
        <span class="label">Time zone</span>
        <input
          class="input"
          data-suggest="time-zones"
          defaultValue={when.zone}
          name="zone"
          required
        />
      </label>
      {when.repeat === "weekly" ? (
        <div class="checks when__days">
          {DAYS.map(([value, label]) => (
            <label class="check" key={value}>
              <input
                defaultChecked={when.days.includes(value)}
                name="days"
                type="checkbox"
                value={value}
              />
              {label}
            </label>
          ))}
        </div>
      ) : null}
    </div>
  );
};

/** The time zones for the suggestions of the field: one list for the page. */
export const TimeZones = () => (
  <datalist id="time-zones">
    {Intl.supportedValuesOf("timeZone").map((zone) => (
      <option key={zone} value={zone} />
    ))}
  </datalist>
);
