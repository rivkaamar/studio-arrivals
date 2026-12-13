# Studio Arrivals

[![CI](https://github.com/rivkaamar/studio-arrivals/actions/workflows/ci.yml/badge.svg)](https://github.com/rivkaamar/studio-arrivals/actions/workflows/ci.yml)

**Three workshop studios tracked their health-fund commitments in hand-kept Google Sheets.
Every arrival had to be matched by hand to the right commitment, counted toward its 10 visits,
and reported to the health fund at the end of the month. This app does that matching for them.**

The secretary types two things, a date and a name, in a sheet that looks and works like Google Sheets.
The server finds the patient, picks the commitment that is valid on that date, counts the visit,
and colors the row: green when it's fine, yellow on the 10th visit, red when something is wrong.
The monthly report to the health fund is then one click.

An AI assistant can do the same through a built-in **MCP server**: *"log an arrival for Ronit today"*
becomes a row in the sheet, checked by the same rules, written to an audit log with the old value.

> **Live demo: [studio-arrivals-demo.fly.dev](https://studio-arrivals-demo.fly.dev)** · sample data only, one-click sign-in for each role.
> It sleeps when idle, so the first visit takes a few seconds, and starts over with fresh data.
> User guide (Hebrew): [docs/USER-GUIDE.he.md](docs/USER-GUIDE.he.md)

![The arrivals sheet: green when the arrival is matched, yellow on the 10th visit, red when there is no valid commitment or the name isn't on the list](docs/screenshots/arrivals.png)

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/commitments.png" alt="The commitments sheet: valid until, visits used, visits left, status"></td>
    <td width="50%"><img src="docs/screenshots/absences.png" alt="Absences: commitments opened in a month with no arrival between two dates"></td>
  </tr>
  <tr>
    <td><b>Commitments.</b> Valid-until, visits used and left, and status are all computed.</td>
    <td><b>Absences.</b> Who opened a commitment and stopped coming, to call back.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/owner-board.png" alt="The owner's board: commitments opened in a month and how many visits Leumit paid for"></td>
    <td>
      <b>The owner's board.</b> For each client studio: the commitments opened in a month,
      against the health fund's own report of what it paid for (10/10, 7/10, not reported).
      <br><br>
      All screenshots are from the demo, with made-up data
      (<code>node scripts/screenshots.mjs</code> retakes them).
    </td>
  </tr>
</table>

<img src="docs/demo.gif" width="900" alt="The bot at work: a sentence in Hebrew to Claude records an arrival and the row turns green in the sheet, then a question lists who hasn't come since the start of the month, then a correction moves the arrival to the right patient">

<sub>The bot, through the MCP connector on the demo: record an arrival, ask who hasn't come, fix a mistake. Typing is sped up.</sub>

## What each role sees

| Role | Signs in with | Can do |
| --- | --- | --- |
| Secretary | the studio's private link, no password | record, edit and delete arrivals in her own studio only; export; absences |
| Manager | username and password | all three studios: patients, commitments, imports, studio links, the bot key |
| Owner | username and password | a board per client studio: commitments opened vs. what the health fund paid |
| AI assistant | a bot key, over MCP | 15 tools in the sheet's own terms (patient, commitment, arrival), every change logged |

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI["React sheet<br/>(Vite, RTL, keyboard-first)"]
  end
  Bot["AI assistant<br/>(Claude, any MCP client)"]

  subgraph Server["Node 22 · Express"]
    REST["REST routes<br/>auth · sheet · owner"]
    MCP["MCP endpoint /mcp<br/>JSON-RPC, 15 tools"]
    Sheet["sheet.js<br/>writes + change log"]
    Logic["logic.js<br/>pure rules: which commitment,<br/>visit count, status"]
    Rules["studios.js<br/>per-studio settings"]
    Excel["excel.js<br/>imports, health-fund report"]
  end

  DB[("SQLite<br/>node:sqlite")]

  UI -- "fetch + poll every 4s" --> REST
  Bot -- "Bearer bot key" --> MCP
  REST --> Sheet
  MCP --> Sheet
  Sheet --> Logic
  Logic --> Rules
  REST --> Excel
  Sheet --> DB
```

Both the web app and the bot go through the same `sheet.js` functions, so there is one set of rules
and one audit log, whoever makes the change.

## Design decisions worth a look

- **The rules are pure functions.** `assignArrivals` in [`server/src/logic.js`](server/src/logic.js) takes patients,
  commitments and arrivals and returns every arrival's commitment, visit number and status. Nothing is stored
  that can be recomputed, so editing an old date re-sorts everything after it correctly. It is unit-tested on its own.
- **Studio differences are configuration, not special cases.** How long a commitment stays valid
  (three months at one studio, two at the others) lives in [`server/src/studios.js`](server/src/studios.js);
  the server, the bot's instructions and the UI's columns all read it from there.
- **An MCP server with no SDK.** [`server/src/mcp.js`](server/src/mcp.js) implements the protocol's stateless
  HTTP transport directly, with a small schema builder that gives both the JSON Schema and the argument check.
  Tools answer in domain terms and return only the rows asked for, to keep each call small.
- **Every write is audited.** The change log keeps who changed what, with the value before and after.
- **Links instead of passwords for secretaries.** Each studio has a link that opens its sheet, like a shared
  Google Sheet. Renewing it ends every session opened through the old one.
- **A spreadsheet UI built from scratch.** Selection ranges, keyboard navigation, in-cell editing with
  autocomplete, copy, a date picker, Hebrew right-to-left. Rows stay where they were typed, like a real sheet.

## Running it

Node.js 22 is required (for the built-in `node:sqlite`).

```bash
npm install
npm run dev        # http://localhost:5173, with sample data and quick sign-in buttons
```

```bash
npm test           # server (node:test) and client (Vitest + Testing Library)
npm run test:e2e   # Playwright: sign in, record an arrival, see it matched and colored
```

The production app runs on Fly.io (`fly.toml`); CI tests every push and deploys `main` only after the
unit and end-to-end tests pass. The public demo is a separate Fly app (`fly.demo.toml`) with sample data
only and no volume, so it starts fresh whenever it sleeps.

## Project layout

```
server/src/
  index.js          app setup
  routes/           auth, sheet, bot key, owner board
  http/             shared middleware: auth checks, uploads
  studios.js        per-studio settings
  logic.js          pure business rules (+ logic.test.js)
  sheet.js          reads and writes, change log
  mcp.js            the MCP server for the AI assistant
  excel.js          Excel/CSV import and the health-fund report
client/src/
  App.jsx           the screen, put together
  hooks/            session, sheet editing, month tabs, toasts
  sheet/            column definitions and row layout (pure, tested)
  components/       Spreadsheet, TopBar, SheetTabs, dialogs/
e2e/                Playwright tests
```
