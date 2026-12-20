# Factory Agent Guidance

## General Rules

- Always talk in ASD-STE100 Simplified Technical English.
- Do not preserve application compatibility for obsolete paths. Remove obsolete application paths instead of adding
  compatibility layers, fallbacks, or migrations. Database migrations are an exception: the previous application
  version must continue to work after each migration during a rolling deployment. Use expand-and-contract migrations.
  A contract migration can remove obsolete schema only after one complete release no longer uses it.
- Choose the simplest implementation that fully meets the current requirements. Avoid speculative abstractions,
  configuration, and indirection. Grow the system in layers. Start with the smallest version that works end to end.
  Add each new capability on top of a product that already works. Never trade a working product for unfinished
  complexity.
- Keep components modular and concerns clearly separated.
- Prefer established, well-maintained libraries when they reduce overall complexity or improve reliability. Do not
  reimplement common functionality without a clear reason.
- Use existing project dependencies before writing a new implementation or adding packages. Check library documentation
  and types before you assume that a library lacks a capability.
- Make architectural decisions for the long term. Do not accept a stopgap that is meant to be replaced later.

## Working Rules

- Use Bun, not npm or Yarn.
- Inspect relevant existing patterns when the implementation is unfamiliar; match their structure and primitives.
- Treat boundary, query-key, form, and design-token lint failures as signs that the implementation shape is wrong.
- Add guidance only for stable, non-obvious conventions that are not already enforced or documented elsewhere.

## Architecture

Factory is a modular monolith: one process, made of vertical slices of the domain.

- Each directory of `src` is a slice: `identity`, `board`, `agents`, `sandbox`, `projects`, `skills`, `secrets`,
  `flow`. A slice owns all of its part of the product: its tables, its logic, its endpoints (`server/`) and its
  pages (`client/`).
- `src/shared` is the kernel: what all slices use and no slice owns (configuration, the database, HTTP helpers,
  the design system, the API client). The kernel imports no slice.
- `src/app` puts the slices together: the migrations in their order, the router, the composition root
  (`server/factory.ts`), and the shell of the pages. `src/main.ts` starts the server. No slice imports `app`.
- Client code reaches the server only through the REST API: `client/` does not import `server/`, and `server/`
  does not import `client/`. A page defines the shape of the JSON that it reads.
- A slice can import a different slice's `server` module when it needs that slice's data (the runner of the
  agents reads projects, skills and secrets). Import cycles are not permitted.
- Biome enforces these boundaries (`noRestrictedImports` and `noImportCycles` in `biome.jsonc`). When a boundary
  rule fails, change the shape of the code: move the shared part into `shared`, or pass the data in. Do not add an
  exception.
- New functions go into the slice that owns the concept. Make a new slice when the concept has its own data and its
  own endpoints. Do not add a layer that goes across the slices (a common `services` or `stores` directory).

## Board

The board is Vercel Board (`@vercel/board`), mounted in `src/board/server/board.ts`.

- Use the board as its documentation tells you to (`node_modules/@vercel/board/docs`). Read the documentation of
  the installed version before you change how Factory mounts, authenticates or stores the board.
- Keep the board in a backend that `@vercel/board` supplies (now `local()`, in SQLite under `<data dir>/board`).
  Do not write a backend of your own, and do not keep board data in Factory tables.
- Keep `@vercel/board` at the latest version, with an exact version in `package.json`. When you upgrade, read
  what changed in the documentation and remove each use that it no longer recommends.

## Testing

Factory has one kind of test: end-to-end tests of the REST API, as a black box, against a live instance.

- The tests are in `e2e/` and run with Playwright Test (`@playwright/test`, its API testing). They use only HTTP
  requests. They do not import code from `src` (Biome enforces this), and they do not open the pages.
- Do not write unit tests, integration tests or tests of the pages. Prove each behaviour through the API: make the
  request, then read the result through the API as a person or an agent would see it.
- `bun run test` starts a new instance with empty data (`e2e/.data`) and runs all tests against it. A second
  instance in Google mode with dummy credentials (`GOOGLE_URL`) is for the sign-in up to the page of Google.
  `FACTORY_E2E_URL=<url> bun run test` runs them against an instance that runs already.
- The tests of the agents (`e2e/work.spec.ts`) use real sandboxes and a real model: they need Docker and a model
  with credentials. `FACTORY_E2E_MODEL` selects the model. A full run takes approximately 3 minutes.
- Each test file makes its own channels, agents and definitions with names that are new for each run, and removes
  what it made. A test never depends on the data of a different file.
- Each new endpoint and each change of behaviour needs a test in `e2e/`. When a behaviour cannot be seen through
  the API, add the endpoint or the field that shows it. Do not test it from the inside.
- Give a test the name of the behaviour in plain words: `an agent gives its task to a person, and goes on when the
  person answers`.

## Code Checks

- `bun run typecheck` runs TypeScript 7 with the Effect diagnostics (`@effect/tsgo`). An Effect suggestion fails the
  check: correct the code.
- `bun run check` runs Biome through Ultracite: the `core`, `type-aware` and `react` presets, the Playwright rules
  for `e2e/`, and the boundary rules of the architecture.
- `bun run verify` runs the type check, the lint and the end-to-end tests. Run it before you say that work is done.

# Ultracite Code Standards

This project uses **Ultracite**, a zero-config preset that enforces strict code quality standards through automated formatting and linting.

## Quick Reference

- **Format code**: `bunx ultracite fix`
- **Check for issues**: `bunx ultracite check`
- **Diagnose setup**: `bunx ultracite doctor`

Biome (the underlying engine) provides robust linting and formatting. Most issues are automatically fixable.

---

## Core Principles

Write code that is **accessible, performant, type-safe, and maintainable**. Focus on clarity and explicit intent over brevity.

### Type Safety & Explicitness

- Use explicit types for function parameters and return values when they enhance clarity
- Prefer `unknown` over `any` when the type is genuinely unknown
- Use const assertions (`as const`) for immutable values and literal types
- Leverage TypeScript's type narrowing instead of type assertions
- Use meaningful variable names instead of magic numbers - extract constants with descriptive names

### Modern JavaScript/TypeScript

- Use arrow functions for callbacks and short functions
- Prefer `for...of` loops over `.forEach()` and indexed `for` loops
- Use optional chaining (`?.`) and nullish coalescing (`??`) for safer property access
- Prefer template literals over string concatenation
- Use destructuring for object and array assignments
- Use `const` by default, `let` only when reassignment is needed, never `var`

### Async & Promises

- Always `await` promises in async functions - don't forget to use the return value
- Use `async/await` syntax instead of promise chains for better readability
- Handle errors appropriately in async code with try-catch blocks
- Don't use async functions as Promise executors

### React & JSX

- Use function components over class components
- Call hooks at the top level only, never conditionally
- Specify all dependencies in hook dependency arrays correctly
- Use the `key` prop for elements in iterables (prefer unique IDs over array indices)
- Nest children between opening and closing tags instead of passing as props
- Don't define components inside other components
- Use semantic HTML and ARIA attributes for accessibility:
  - Provide meaningful alt text for images
  - Use proper heading hierarchy
  - Add labels for form inputs
  - Include keyboard event handlers alongside mouse events
  - Use semantic elements (`<button>`, `<nav>`, etc.) instead of divs with roles

### Error Handling & Debugging

- Remove `console.log`, `debugger`, and `alert` statements from production code
- Throw `Error` objects with descriptive messages, not strings or other values
- Use `try-catch` blocks meaningfully - don't catch errors just to rethrow them
- Prefer early returns over nested conditionals for error cases

### Code Organization

- Keep functions focused and under reasonable cognitive complexity limits
- Extract complex conditions into well-named boolean variables
- Use early returns to reduce nesting
- Prefer simple conditionals over nested ternary operators
- Group related code together and separate concerns

### Security

- Add `rel="noopener"` when using `target="_blank"` on links
- Avoid `dangerouslySetInnerHTML` unless absolutely necessary
- Don't use `eval()` or assign directly to `document.cookie`
- Validate and sanitize user input

### Performance

- Avoid spread syntax in accumulators within loops
- Use top-level regex literals instead of creating them in loops
- Prefer specific imports over namespace imports
- Avoid barrel files (index files that re-export everything)
- Use proper image components (e.g., Next.js `<Image>`) over `<img>` tags

### Framework-Specific Guidance

**Next.js:**

- Use Next.js `<Image>` component for images
- Use `next/head` or App Router metadata API for head elements
- Use Server Components for async data fetching instead of async Client Components

**React 19+:**

- Use ref as a prop instead of `React.forwardRef`

**Solid/Svelte/Vue/Qwik:**

- Use `class` and `for` attributes (not `className` or `htmlFor`)

---

## Testing

- Write assertions inside `test()` blocks
- Use async/await in tests, not done callbacks
- Don't use `.only` or `.skip` in committed code
- Keep test files flat - avoid `describe` nesting
- The rules for what Factory tests, and how, are in "Testing" above

## When Biome Can't Help

Biome will catch most mechanical issues automatically. Focus your attention on:

1. **Business logic correctness** - Biome can't validate your algorithms
2. **Meaningful naming** - Use descriptive names for functions, variables, and types
3. **Architecture decisions** - Component structure, data flow, and API design
4. **Edge cases** - Handle boundary conditions and error states
5. **User experience** - Accessibility, performance, and usability considerations
6. **Documentation** - Add comments for complex logic, but prefer self-documenting code

---

Most formatting and common issues are automatically fixed by Biome. Run `bunx ultracite fix` before committing to ensure compliance.
