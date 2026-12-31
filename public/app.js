const STATUS_LABELS = {
  pending_specialist: "Waiting for specialist",
  pending_approver: "Waiting for approver",
  approved: "Approved",
  rejected: "Rejected",
  duplicate: "Duplicate",
};
const ROLE_LABELS = {
  quote_specialist: "Quote specialist",
  regional_manager: "Regional manager",
  sales_operations_director: "Sales operations director",
  vp_sales: "VP of Sales",
};
const ACTION_LABELS = {
  draft_routed: "Priced and routed",
  duplicate_detected: "Detected as a duplicate",
  specialist_signed_off: "Signed off by specialist",
  approver_approved: "Approved",
  rejected: "Rejected",
  approver_reassigned: "Moved to another approver",
};

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const time = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "America/Chicago",
});

const byId = (id) => document.getElementById(id);
const userSelect = byId("user");
const filterSelect = byId("filter");
const searchInput = byId("search");
const mineCheckbox = byId("mine");
const usersById = new Map();
let selectedId = null;
let loadedQuotes = [];

/** Builds an element. Text goes in as text, never as HTML. */
function el(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (name.startsWith("on")) element.addEventListener(name.slice(2), value);
    else if (typeof value === "boolean") element.toggleAttribute(name, value);
    else element.setAttribute(name, value);
  }
  element.append(...children.filter((child) => child !== null));
  return element;
}

async function callApi(path, { method = "GET", body, userId = userSelect.value } = {}) {
  const response = await fetch(path, {
    method,
    headers: { "x-user-id": userId, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const answer = await response.json();
  if (!response.ok) throw new Error(`${response.status}: ${answer.error.message}`);
  return answer;
}

function showMessage(text, isError = false) {
  const message = byId("message");
  message.textContent = text;
  message.classList.toggle("error", isError);
  message.hidden = !text;
}

/** Runs a user action, shows its result, and refreshes the page either way. */
async function run(button, action) {
  button.disabled = true;
  showMessage("");
  let outcome = ["", false];
  try {
    outcome = [await action(), false];
    await refresh();
  } catch (error) {
    outcome = [error.message, true];
  } finally {
    button.disabled = false;
  }
  showMessage(...outcome);
}

const formatPct = (pct) => (pct === null ? "–" : `${pct.toFixed(2)}%`);
const formatUsd = (amount) => (amount === null ? "–" : usd.format(amount));

function formatPerson(id) {
  if (!id) return "–";
  const user = usersById.get(id);
  return user ? `${user.name} (${id})` : id;
}

function formatApprover(quote) {
  if (quote.duplicate_of) return "–";
  if (quote.hold_reason) return "On hold";
  return quote.approver_id ? formatPerson(quote.approver_id) : "Specialist only";
}

function buildStatus(quote) {
  return el("span", { class: `status ${quote.status}` }, STATUS_LABELS[quote.status]);
}

function buildRow(quote) {
  const select = () => {
    selectedId = quote.draft_id;
    refresh().catch((error) => showMessage(error.message, true));
  };
  return el(
    "tr",
    quote.draft_id === selectedId ? { class: "selected" } : {},
    el(
      "td",
      {},
      el(
        "button",
        {
          type: "button",
          class: "link",
          "aria-label": `${quote.rfq_id}, quote ${quote.draft_id}`,
          onclick: select,
        },
        quote.rfq_id,
      ),
      el("small", {}, quote.draft_id),
    ),
    el("td", {}, quote.customer_name ?? quote.customer_id, el("small", {}, quote.region ?? "")),
    el("td", { class: "number" }, formatUsd(quote.net_total)),
    el("td", { class: "number" }, formatPct(quote.effective_discount_pct)),
    el("td", {}, formatApprover(quote)),
    el("td", { class: "number" }, String(quote.flags.length)),
    el(
      "td",
      {},
      buildStatus(quote),
      quote.is_overdue ? el("small", { class: "overdue" }, "Overdue") : null,
    ),
  );
}

function buildActions(quote) {
  if (!quote.status.startsWith("pending")) return null;
  const path = `/v1/quotes/${encodeURIComponent(quote.draft_id)}`;
  const acknowledged = el("input", { type: "checkbox" });
  const reason = el("input", {
    type: "text",
    placeholder: "Reason for rejecting",
    "aria-label": "Reason for rejecting",
  });
  const isSignOff = quote.status === "pending_specialist";

  const approve = (event) =>
    run(event.currentTarget, async () => {
      const updated = await callApi(`${path}/approve`, {
        method: "POST",
        body: { acknowledge_flags: acknowledged.checked },
      });
      return updated.status === "approved"
        ? `${quote.draft_id} is approved and ready to send.`
        : `${quote.draft_id} is now with ${formatPerson(updated.approver_id)}.`;
    });
  const reject = (event) =>
    run(event.currentTarget, async () => {
      await callApi(`${path}/reject`, { method: "POST", body: { reason: reason.value } });
      return `${quote.draft_id} was rejected.`;
    });

  return el(
    "div",
    {},
    el("h3", {}, isSignOff ? "Specialist review" : "Final approval"),
    isSignOff && quote.flags.length > 0
      ? el("label", { class: "acknowledge" }, acknowledged, " I reviewed the flags above")
      : null,
    el(
      "div",
      { class: "actions" },
      el(
        "button",
        { type: "button", class: "primary", onclick: approve },
        isSignOff ? "Sign off" : "Approve",
      ),
      reason,
      el("button", { type: "button", onclick: reject }, "Reject"),
    ),
  );
}

function buildLine(line) {
  return el(
    "tr",
    {},
    el("td", {}, String(line.line)),
    el("td", {}, line.part_number, el("small", {}, line.description)),
    el("td", { class: "number" }, `${line.quantity} ${line.unit}`),
    el(
      "td",
      { class: "number" },
      formatUsd(line.unit_price),
      el("small", {}, line.price_source ?? ""),
    ),
  );
}

function buildHistoryEntry(entry) {
  const actor = entry.actor_id === "system" ? "System" : formatPerson(entry.actor_id);
  const approver = entry.changes.approver_id;
  return el(
    "li",
    {},
    `${ACTION_LABELS[entry.action]}: ${STATUS_LABELS[entry.status_after]}`,
    el("div", { class: "muted" }, `${actor}, ${time.format(new Date(entry.at))}`),
    entry.status_before && approver
      ? el(
          "div",
          { class: "muted" },
          `Approver: ${formatPerson(approver.before)} to ${formatPerson(approver.after)}`,
        )
      : null,
    entry.comment ? el("div", {}, entry.comment) : null,
  );
}

function renderDetail(quote, entries) {
  const facts = [
    ["Net total", formatUsd(quote.net_total)],
    ["Discount on the draft", formatPct(quote.proposed_discount_pct)],
    ["Effective discount", formatPct(quote.effective_discount_pct)],
    ["Approver after specialist", formatApprover(quote)],
    ["Prepared by", formatPerson(quote.prepared_by)],
    ["Rules version", quote.rules_version],
  ];
  if (quote.hold_reason) facts.push(["On hold", quote.hold_reason]);
  if (quote.duplicate_of) {
    const status = STATUS_LABELS[quote.original_status];
    facts.push(["Duplicate of", `${quote.duplicate_of} (${status})`]);
  }

  byId("detail").replaceChildren(
    el("div", { class: "section-head" }, el("h2", {}, quote.rfq_id), buildStatus(quote)),
    el("p", { class: "muted" }, `${quote.customer_name ?? quote.customer_id}, quote ${quote.draft_id}`),
    el("dl", {}, ...facts.flatMap(([name, value]) => [el("dt", {}, name), el("dd", {}, value)])),
    ...(quote.flags.length > 0
      ? [
          el("h3", {}, "Flags for the specialist"),
          el(
            "ul",
            { class: "flags" },
            ...quote.flags.map((flag) =>
              el("li", {}, `${flag.line === null ? "Whole quote" : `Line ${flag.line}`}: ${flag.reason}`),
            ),
          ),
        ]
      : []),
    ...[buildActions(quote)].filter(Boolean),
    el("h3", {}, "Lines (price before the draft discount)"),
    el("div", { class: "scroll" }, el("table", {}, el("tbody", {}, ...quote.lines.map(buildLine)))),
    el("h3", {}, "History"),
    el("ol", { class: "history" }, ...entries.map(buildHistoryEntry)),
  );
}

/** A quote is "mine" when the acting user prepared it or is its approver. */
function isMine(quote) {
  return quote.prepared_by === userSelect.value || quote.approver_id === userSelect.value;
}

function matchesSearch(quote) {
  const text = searchInput.value.trim().toLowerCase();
  return [quote.rfq_id, quote.draft_id, quote.customer_name ?? quote.customer_id].some((value) =>
    value.toLowerCase().includes(text),
  );
}

function renderQuotes() {
  const quotes = loadedQuotes.filter(
    (quote) => matchesSearch(quote) && (!mineCheckbox.checked || isMine(quote)),
  );
  const isFiltered = searchInput.value.trim() || mineCheckbox.checked || filterSelect.value;
  byId("quotes").replaceChildren(...quotes.map(buildRow));
  byId("empty").textContent = isFiltered
    ? "No RFQs match these filters."
    : "No RFQs to show. Load the sample drafts to start.";
  byId("empty").hidden = quotes.length > 0;
}

async function refresh() {
  const query = filterSelect.value ? `?status=${filterSelect.value}` : "";
  const { quotes } = await callApi(`/v1/quotes${query}`);
  loadedQuotes = quotes;
  renderQuotes();
  if (!selectedId) return;
  const path = `/v1/quotes/${encodeURIComponent(selectedId)}`;
  const [quote, { entries }] = await Promise.all([callApi(path), callApi(`${path}/audit`)]);
  renderDetail(quote, entries);
}

async function loadSamples() {
  showMessage("Pricing the drafts and checking stock…");
  const samples = await callApi("/demo/sample-drafts");
  const { results } = await callApi("/v1/drafts", {
    method: "POST",
    body: samples,
    userId: "extraction-service",
  });
  const count = (status) => results.filter((result) => result.status === status).length;
  return `${results.length} drafts processed: ${count("specialist_only")} need only a specialist, ${count("approver_required")} also need an approver, ${count("duplicate")} duplicate.`;
}

async function start() {
  const { users } = await callApi("/v1/users", { userId: "" });
  for (const user of users) {
    usersById.set(user.user_id, user);
    const label = `${user.name} (${user.user_id}), ${ROLE_LABELS[user.role]}`;
    userSelect.append(el("option", { value: user.user_id }, label));
  }
  userSelect.value = users.find((user) => user.role === "quote_specialist")?.user_id ?? "";

  const { reporting, rules_version } = await callApi("/health");
  byId("health").textContent =
    `Pricing data is ${reporting.age_hours} hours old` +
    `${reporting.is_refresh_missed ? " (last nightly refresh missed)" : ""}. Rules ${rules_version}.`;

  const reload = () => refresh().catch((error) => showMessage(error.message, true));
  filterSelect.addEventListener("change", reload);
  searchInput.addEventListener("input", renderQuotes);
  mineCheckbox.addEventListener("change", renderQuotes);
  userSelect.addEventListener("change", () => {
    showMessage("");
    renderQuotes();
  });
  byId("load-samples").addEventListener("click", (event) => run(event.currentTarget, loadSamples));
  await refresh();
}

start().catch((error) => showMessage(error.message, true));
