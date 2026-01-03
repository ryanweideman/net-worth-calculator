// Financial Planner - app.js
// Static site, no build step. Plotly is expected to be loaded globally (window.Plotly).
(() => {
  "use strict";

  // -------------------------
  // DOM utilities
  // -------------------------
  function byId(id, root = document) {
    const el = root.getElementById(id);
    if (!el) {
      throw new Error(`Missing element: ${id}`);
    }
    return el;
  }

  function optById(id, root = document) {
    return root.getElementById(id);
  }

  function el(tagName, attrs = {}, children = []) {
    const node = document.createElement(tagName);

    for (const [key, value] of Object.entries(attrs || {})) {
      if (value == null) {
        continue;
      }

      if (key === "className") {
        node.className = String(value);
      } else if (key === "text") {
        node.textContent = String(value);
      } else if (key === "htmlFor") {
        node.htmlFor = String(value);
      } else if (key === "dataset") {
        for (const [dKey, dValue] of Object.entries(value)) {
          node.dataset[dKey] = String(dValue);
        }
      } else if (key in node) {
        node[key] = value;
      } else {
        node.setAttribute(key, String(value));
      }
    }

    for (const child of children) {
      if (child == null) {
        continue;
      }
      node.append(child);
    }

    return node;
  }

  function clear(node) {
    node.textContent = "";
  }

  // -------------------------
  // Scheduler (reduce redundant renders during typing)
  // -------------------------
  function createRafScheduler(fn) {
    let scheduled = false;

    return function schedule() {
      if (scheduled) {
        return;
      }
      scheduled = true;

      requestAnimationFrame(() => {
        scheduled = false;
        fn();
      });
    };
  }

  // -------------------------
  // Formatting / safety
  // -------------------------
  function money(x) {
    if (!Number.isFinite(x)) {
      return "—";
    }
    const sign = x < 0 ? "-" : "";
    const v = Math.abs(x);
    return sign + v.toLocaleString(undefined, {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: 0
    });
  }

  function moneySigned(x) {
    if (!Number.isFinite(x)) {
      return "—";
    }
    const sign = x < 0 ? "-" : "+";
    const v = Math.abs(x);
    return sign + v.toLocaleString(undefined, {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: 0
    });
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  // -------------------------
  // Model / simulation (no DOM access)
  // -------------------------
  const DEFAULT_CONFIGURABLE_EXPENSE_COSTS = [
    50000, 36000, 26000, 26000, 26000,
    20000, 20000, 20000, 20000, 20000,
    20000, 20000, 20000, 20000, 20000,
    20000, 20000, 20000, 30000, 30000, 30000, 30000
  ];

  const DEFAULT_CONFIGURABLE_INCOME_AMOUNTS = [
    25000, 25000, 25000, 25000, 25000
  ];

  function uid() {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
    return Math.random().toString(16).slice(2);
  }

  function clampInt(n, min, max) {
    const v = Math.floor(n);
    return Math.max(min, Math.min(max, v));
  }

  function defaultConfigurableExpenseCostsCsv() {
    return DEFAULT_CONFIGURABLE_EXPENSE_COSTS.join(", ");
  }


  function defaultConfigurableIncomeAmountsCsv() {
    return DEFAULT_CONFIGURABLE_INCOME_AMOUNTS.join(", ");
  }

  function parseAmountsCsv(csv) {
    const parts = String(csv || "")
      .split(/[,\n]/)
      .map((x) => x.trim())
      .filter(Boolean);

    if (parts.length === 0) {
      return [];
    }

    const arr = parts.map((x) => Number(x));
    if (arr.some((v) => !Number.isFinite(v))) {
      throw new Error("Configurable income amounts must be a comma-separated (or newline-separated) list of numbers.");
    }
    return arr;
  }

  function parseCostsCsv(csv) {
    const parts = String(csv || "")
      .split(/[,\n]/)
      .map((x) => x.trim())
      .filter(Boolean);

    if (parts.length === 0) {
      return [];
    }

    const arr = parts.map((x) => Number(x));
    if (arr.some((v) => !Number.isFinite(v))) {
      throw new Error("Configurable expense costs must be a comma-separated (or newline-separated) list of numbers.");
    }
    return arr;
  }

  function inflationFactor(i, inflationPct) {
    return Math.pow(1 + inflationPct / 100, i);
  }

  function nominalToReal(v, i, inflationPct) {
    return v / inflationFactor(i, inflationPct);
  }

  function defaultItems(startYear, endYear) {
    return [
      { id: uid(), type: "income", label: "Recurring Annual Income", start: startYear, end: startYear + 20, amount: 100000, growthPct: 4 },
      { id: uid(), type: "annual_expense", label: "Recurring Annual Expense", start: startYear, end: endYear + 1, amount: 36000, growthPct: 4 }
    ];
  }

  
  function createNewItem(type, startYear) {
    const base = { id: uid(), type, label: "New item" };

    if (type === "income") {
      return { ...base, label: "New recurring annual income", start: startYear, end: startYear + 1, amount: 100000, growthPct: 0 };
    }
    if (type === "configurable_income") {
      return { ...base, label: "New configurable income", start: startYear, amountsCsv: defaultConfigurableIncomeAmountsCsv() };
    }
    if (type === "annual_expense") {
      return { ...base, label: "New recurring annual expense", start: startYear, end: startYear + 1, amount: 10000, growthPct: 0 };
    }
    if (type === "mortgage_simple") {
      return { ...base, label: "New mortgage", start: startYear, termYears: 30, price: 800000, downPct: 20, ratePct: 5 };
    }
    if (type === "configurable_expense") {
      return { ...base, label: "New configurable expense", start: startYear, costsCsv: defaultConfigurableExpenseCostsCsv() };
    }

    return base;
  }

  function writeIncome(arr, startYear, it) {
    const { start, end, amount, growthPct } = it;
    for (let i = 0; i < (end - start); i++) {
      const idx = (start - startYear) + i;
      if (idx < 0 || idx >= arr.length) {
        continue;
      }
      arr[idx] += amount * Math.pow(1 + growthPct / 100, i);
    }
  }

  function writeAnnualExpense(arr, startYear, it) {
    const { start, end, amount, growthPct } = it;
    for (let i = 0; i < (end - start); i++) {
      const idx = (start - startYear) + i;
      if (idx < 0 || idx >= arr.length) {
        continue;
      }
      arr[idx] -= amount * Math.pow(1 + growthPct / 100, i);
    }
  }

  // Mirrors original mortgage approximation
  function computeMortgageAmortization(it, startYear, durationYears) {
    const cashflow = new Array(durationYears).fill(0);
    const homeValue = new Array(durationYears).fill(0);
    const balanceEnd = new Array(durationYears).fill(0);
    const interestPaid = new Array(durationYears).fill(0);
    const principalPaid = new Array(durationYears).fill(0);
    const paymentTotal = new Array(durationYears).fill(0);

    const { start, termYears, price, downPct, ratePct } = it || {};

    if (!Number.isFinite(start) || !Number.isFinite(termYears) || !Number.isFinite(price) || !Number.isFinite(downPct) || !Number.isFinite(ratePct)) {
      return { cashflow, homeValue, balanceEnd, interestPaid, principalPaid, paymentTotal };
    }
    if (termYears <= 0 || price <= 0) {
      return { cashflow, homeValue, balanceEnd, interestPaid, principalPaid, paymentTotal };
    }

    const idx0 = start - startYear;
    const down = price * (downPct / 100);
    const principal0 = Math.max(0, price - down);

    const n = Math.round(termYears * 12);
    const rm = (ratePct / 100) / 12;

    const pow = rm === 0 ? 1 : Math.pow(1 + rm, n);
    const monthlyPayment = rm === 0 ? (principal0 / n) : (principal0 * rm * pow / (pow - 1));

    // Home exists from the start year onward (simple model: no appreciation).
    for (let i = 0; i < durationYears; i++) {
      if (i >= idx0) {
        homeValue[i] = price;
      }
    }

    if (idx0 >= 0 && idx0 < durationYears) {
      cashflow[idx0] -= down;
    }

    let balance = principal0;
    let monthsPaid = 0;

    for (let y = 0; y < durationYears; y++) {
      if (y < idx0) {
        continue;
      }

      let payY = 0;
      let intY = 0;
      let prinY = 0;

      for (let m = 0; m < 12; m++) {
        if (monthsPaid >= n || balance <= 1e-8) {
          break;
        }

        const interest = balance * rm;
        let principalPay = monthlyPayment - interest;

        if (principalPay > balance) {
          principalPay = balance;
        }

        balance -= principalPay;

        payY += (interest + principalPay);
        intY += interest;
        prinY += principalPay;

        monthsPaid += 1;
      }

      paymentTotal[y] = payY;
      interestPaid[y] = intY;
      principalPaid[y] = prinY;
      balanceEnd[y] = balance;

      if (payY > 0) {
        cashflow[y] -= payY;
      }
    }

    return {
      cashflow,
      homeValue,
      balanceEnd,
      interestPaid,
      principalPaid,
      paymentTotal,
      down,
      principal0,
      monthlyPayment
    };
  }


  function writeConfigurableExpense(arr, startYear, it, inflationPct) {
    const { start, costsCsv } = it;
    const costs = parseCostsCsv(costsCsv);

    if (!Number.isFinite(start) || costs.length === 0) {
      return;
    }

    for (let i = 0; i < costs.length; i++) {
      const idx = (start - startYear) + i;
      if (idx < 0 || idx >= arr.length) {
        continue;
      }
      arr[idx] -= costs[i] * Math.pow(1 + inflationPct / 100, i);
    }
  }


function writeConfigurableIncome(arr, startYear, it, inflationPct) {
  const { start, amountsCsv } = it;
  const amounts = parseAmountsCsv(amountsCsv);

  if (!Number.isFinite(start) || amounts.length === 0) {
    return;
  }

  for (let i = 0; i < amounts.length; i++) {
    const idx = (start - startYear) + i;
    if (idx < 0 || idx >= arr.length) {
      continue;
    }
    arr[idx] += amounts[i] * Math.pow(1 + inflationPct / 100, i);
  }
}

  function simulate({ startYear, endYear, startSavings, inflationPct, annualReturnPct, items }) {
    if (endYear < startYear) {
      throw new Error("End year must be >= start year");
    }

    const durationYears = clampInt(endYear - startYear + 1, 1, 200);
    const years = Array.from({ length: durationYears }, (_, i) => startYear + i);

    const homeValueNom = new Array(durationYears).fill(0);
    const loanBalanceNom = new Array(durationYears).fill(0);
    const mortgageDetailNom = [];


    const itemSeriesNom = (items || []).map((it) => {
      let series = new Array(durationYears).fill(0);

      if (it.type === "income") {
        writeIncome(series, startYear, it);
      } else if (it.type === "annual_expense") {
        writeAnnualExpense(series, startYear, it);
      } else if (it.type === "mortgage_simple") {
        const sched = computeMortgageAmortization(it, startYear, durationYears);
        series = sched.cashflow;

        for (let i = 0; i < durationYears; i++) {
          homeValueNom[i] += sched.homeValue[i] || 0;
          loanBalanceNom[i] += sched.balanceEnd[i] || 0;
        }

        mortgageDetailNom.push({
          id: it.id,
          label: it.label || "(unnamed)",
          start: it.start,
          termYears: it.termYears,
          price: it.price,
          downPct: it.downPct,
          ratePct: it.ratePct,
          ...sched
        });
      } else if (it.type === "configurable_expense" || it.type === "childcare") {
        writeConfigurableExpense(series, startYear, it, inflationPct);
      } else if (it.type === "configurable_income") {
        writeConfigurableIncome(series, startYear, it, inflationPct);
      }

      return {
        id: it.id,
        label: it.label || "(unnamed)",
        type: it.type,
        series
      };
    });


    const itemSeriesReal = itemSeriesNom.map((o) => ({
      ...o,
      seriesReal: o.series.map((v, i) => nominalToReal(v, i, inflationPct))
    }));

    const incomeNom = new Array(durationYears).fill(0);
    const expenseNom = new Array(durationYears).fill(0);

    for (let i = 0; i < durationYears; i++) {
      let inc = 0;
      let exp = 0;

      for (const item of itemSeriesNom) {
        const v = item.series[i] || 0;
        if (v >= 0) {
          inc += v;
        } else {
          exp += v;
        }
      }

      incomeNom[i] = inc;
      expenseNom[i] = exp;
    }

    const netNom = incomeNom.map((v, i) => v + expenseNom[i]);

    const savingsNom = new Array(durationYears).fill(0);
    const returnEarnedNom = new Array(durationYears).fill(0);

    const r = 1 + annualReturnPct / 100;
    let balance = startSavings;

    for (let i = 0; i < durationYears; i++) {
      const afterCashflow = balance + netNom[i];
      const interest = afterCashflow * (r - 1);

      returnEarnedNom[i] = interest;
      balance = afterCashflow + interest;
      savingsNom[i] = balance;
    }

    const assetsNom = savingsNom.map((v, i) => v + (homeValueNom[i] || 0));
    const liabilitiesNom = loanBalanceNom.slice();
    const netWorthNom = assetsNom.map((v, i) => v - (liabilitiesNom[i] || 0));

    const incomeReal = incomeNom.map((v, i) => nominalToReal(v, i, inflationPct));
    const expenseReal = expenseNom.map((v, i) => nominalToReal(v, i, inflationPct));
    const netReal = netNom.map((v, i) => nominalToReal(v, i, inflationPct));
    const savingsReal = savingsNom.map((v, i) => nominalToReal(v, i, inflationPct));
    const returnEarnedReal = returnEarnedNom.map((v, i) => nominalToReal(v, i, inflationPct));

    const homeValueReal = homeValueNom.map((v, i) => nominalToReal(v, i, inflationPct));
    const loanBalanceReal = liabilitiesNom.map((v, i) => nominalToReal(v, i, inflationPct));
    const assetsReal = assetsNom.map((v, i) => nominalToReal(v, i, inflationPct));
    const liabilitiesReal = loanBalanceReal;
    const netWorthReal = netWorthNom.map((v, i) => nominalToReal(v, i, inflationPct));

    return {
      startYear,
      endYear,
      durationYears,
      years,

      itemSeriesReal,

      incomeReal,
      expenseReal,
      netReal,
      savingsReal,
      returnEarnedReal,

      homeValueReal,
      loanBalanceReal,
      assetsReal,
      liabilitiesReal,
      netWorthReal
    };
  }

  // -------------------------
  // UI (DOM rendering for items)
  // -------------------------
  const CASHFLOW_TYPE_OPTIONS = [
    { value: "income", label: "Recurring Annual Income" },
    { value: "configurable_income", label: "Configurable Income" },
    { value: "annual_expense", label: "Recurring Annual Expense" },
    { value: "mortgage_simple", label: "Mortgage (amortized)" },
    { value: "configurable_expense", label: "Configurable expense" }
  ];

  const TYPE_LABELS = {
    income: "Recurring Annual Income",
    configurable_income: "Configurable Income",
    annual_expense: "Recurring Annual Expense",
    mortgage_simple: "Mortgage (amortized)",
    configurable_expense: "Configurable expense",
    // Back-compat label for older configs:
    childcare: "Configurable expense"
  };

  const NUMERIC_KEYS = new Set([
    "start", "end", "amount", "growthPct", "termYears", "price", "downPct", "ratePct"
  ]);

  function populateTypeSelect(selectEl) {
    if (!selectEl) {
      return;
    }

    if (selectEl.options && selectEl.options.length > 0) {
      // Keep HTML fallback options if they exist.
      return;
    }

    clear(selectEl);
    for (const opt of CASHFLOW_TYPE_OPTIONS) {
      selectEl.append(el("option", { value: opt.value, text: opt.label }));
    }
    selectEl.value = CASHFLOW_TYPE_OPTIONS[0].value;
  }

  function fieldId(itemId, key) {
    return `item-${itemId}-${key}`;
  }

  function pillRow(item) {
    return el("div", { className: "itemTop" }, [
      el("div", { style: "display:flex; gap:8px; align-items:center; flex-wrap:wrap;" }, [
        el("span", { className: "pill", text: TYPE_LABELS[item.type] || item.type }),
        el("label", { className: "srOnly", htmlFor: fieldId(item.id, "label"), text: "Name" }),
        el("input", {
          id: fieldId(item.id, "label"),
          dataset: { k: "label" },
          placeholder: "Name",
          value: item.label || ""
        })
      ]),
      el("button", { className: "btn btnDanger", type: "button", dataset: { action: "delete" }, text: "Delete" })
    ]);
  }

  function commonYearsBlock(item) {
    return el("div", { className: "row3" }, [
      el("div", {}, [
        el("label", { htmlFor: fieldId(item.id, "start"), text: "Start year" }),
        el("input", { id: fieldId(item.id, "start"), dataset: { k: "start" }, type: "number", step: "1", value: item.start ?? "" })
      ]),
      el("div", {}, [
        el("label", { htmlFor: fieldId(item.id, "end"), text: "End year" }),
        el("input", { id: fieldId(item.id, "end"), dataset: { k: "end" }, type: "number", step: "1", value: item.end ?? "" })
      ]),
      el("div", {}, [
        el("label", { htmlFor: fieldId(item.id, "growthPct"), text: "Growth (%)" }),
        el("input", { id: fieldId(item.id, "growthPct"), dataset: { k: "growthPct" }, type: "number", step: "0.1", value: item.growthPct ?? 0 })
      ])
    ]);
  }

  function itemBody(item) {
    if (item.type === "income") {
      return [
        commonYearsBlock(item),
        el("div", { className: "row" }, [
          el("label", { htmlFor: fieldId(item.id, "amount"), text: "Annual amount" }),
          el("input", { id: fieldId(item.id, "amount"), dataset: { k: "amount" }, type: "number", step: "100", value: item.amount ?? 0 })
        ])
      ];
    }


if (item.type === "configurable_income") {
  return [
    el("div", { className: "row3" }, [
      el("div", {}, [
        el("label", { htmlFor: fieldId(item.id, "start"), text: "Start year" }),
        el("input", { id: fieldId(item.id, "start"), dataset: { k: "start" }, type: "number", step: "1", value: item.start ?? "" })
      ]),
      el("div", {}, [
        el("label", { text: " " }),
        el("div", { className: "small", text: "Amounts are per-year amounts. Inflation is applied from the start year." })
      ]),
      el("div", {}, [
        el("label", { text: " " }),
        el("button", { className: "btn", type: "button", dataset: { action: "cfgIncomeDefaults" }, text: "Reset amounts" })
      ])
    ]),
    el("div", { style: "display:grid; gap:6px;" }, [
      el("label", { htmlFor: fieldId(item.id, "amountsCsv"), text: "Amount per year (comma or newline separated)" }),
      el("textarea", { id: fieldId(item.id, "amountsCsv"), dataset: { k: "amountsCsv" }, rows: 3, value: item.amountsCsv ?? defaultConfigurableIncomeAmountsCsv() })
    ])
  ];
}

    if (item.type === "annual_expense") {
      return [
        commonYearsBlock(item),
        el("div", { className: "row" }, [
          el("label", { htmlFor: fieldId(item.id, "amount"), text: "Annual amount (positive)" }),
          el("input", { id: fieldId(item.id, "amount"), dataset: { k: "amount" }, type: "number", step: "100", value: item.amount ?? 0 })
        ])
      ];
    }

    if (item.type === "mortgage_simple") {
      return [
        el("div", { className: "row3" }, [
          el("div", {}, [
            el("label", { htmlFor: fieldId(item.id, "start"), text: "Start year" }),
            el("input", { id: fieldId(item.id, "start"), dataset: { k: "start" }, type: "number", step: "1", value: item.start ?? "" })
          ]),
          el("div", {}, [
            el("label", { htmlFor: fieldId(item.id, "termYears"), text: "Term (years)" }),
            el("input", { id: fieldId(item.id, "termYears"), dataset: { k: "termYears" }, type: "number", step: "1", value: item.termYears ?? 30 })
          ]),
          el("div", {}, [
            el("label", { htmlFor: fieldId(item.id, "ratePct"), text: "Interest (%)" }),
            el("input", { id: fieldId(item.id, "ratePct"), dataset: { k: "ratePct" }, type: "number", step: "0.1", value: item.ratePct ?? 5 })
          ])
        ]),
        el("div", { className: "row3" }, [
          el("div", {}, [
            el("label", { htmlFor: fieldId(item.id, "price"), text: "Home price" }),
            el("input", { id: fieldId(item.id, "price"), dataset: { k: "price" }, type: "number", step: "1000", value: item.price ?? 0 })
          ]),
          el("div", {}, [
            el("label", { htmlFor: fieldId(item.id, "downPct"), text: "Down payment (%)" }),
            el("input", { id: fieldId(item.id, "downPct"), dataset: { k: "downPct" }, type: "number", step: "0.1", value: item.downPct ?? 20 })
          ]),
          el("div", {}, [
            el("label", { text: "\u00A0" }),
            el("div", { className: "small", text: "Standard fixed-rate amortization" })
          ])
        ])
      ];
    }

    if (item.type === "configurable_expense" || item.type === "childcare") {
      return [
        el("div", { className: "row3" }, [
          el("div", {}, [
            el("label", { htmlFor: fieldId(item.id, "start"), text: "Start year" }),
            el("input", { id: fieldId(item.id, "start"), dataset: { k: "start" }, type: "number", step: "1", value: item.start ?? "" })
          ]),
          el("div", {}, [
            el("label", { text: "\u00A0" }),
            el("div", { className: "small", text: "Costs are per-year amounts. Inflation is applied from this start year." })
          ]),
          el("div", {}, [
            el("label", { text: "\u00A0" }),
            el("button", { className: "btn", type: "button", dataset: { action: "cfgDefaults" }, text: "Reset costs" })
          ])
        ]),
        el("div", { style: "display:grid; gap:6px;" }, [
          el("label", { htmlFor: fieldId(item.id, "costsCsv"), text: "Cost per year (comma or newline separated)" }),
          el("textarea", { id: fieldId(item.id, "costsCsv"), dataset: { k: "costsCsv" }, rows: 3, value: item.costsCsv ?? "" })
        ])
      ];
    }

    return [el("div", { className: "small", text: "Unknown item type." })];
  }

  function createItemElement(item) {
    return el("div", { className: "item", dataset: { id: item.id } }, [
      pillRow(item),
      el("div", { className: "itemGrid" }, itemBody(item))
    ]);
  }

  function renderItems(containerEl, items) {
    clear(containerEl);

    const frag = document.createDocumentFragment();
    for (const item of items) {
      frag.append(createItemElement(item));
    }

    containerEl.append(frag);
  }

  function coerceValue(key, raw) {
    if (NUMERIC_KEYS.has(key)) {
      return Number(raw);
    }
    return raw;
  }

  function wireItemsDelegation(containerEl, handlers) {
    containerEl.addEventListener("input", (evt) => {
      const target = evt.target;
      if (!(target instanceof HTMLElement)) {
        return;
      }

      const key = (target.dataset && target.dataset.k) ? target.dataset.k : "";
      if (!key) {
        return;
      }

      const itemEl = target.closest(".item");
      const id = (itemEl && itemEl.dataset && itemEl.dataset.id) ? itemEl.dataset.id : "";
      if (!id) {
        return;
      }

      const items = handlers.getItems();
      const item = items.find((x) => x.id === id);
      if (!item) {
        return;
      }

      item[key] = coerceValue(key, target.value);
      handlers.onMutate();
    });

    containerEl.addEventListener("click", (evt) => {
      const target = evt.target;
      if (!(target instanceof HTMLElement)) {
        return;
      }

      const action = (target.dataset && target.dataset.action) ? target.dataset.action : "";
      if (!action) {
        return;
      }

      const itemEl = target.closest(".item");
      const id = (itemEl && itemEl.dataset && itemEl.dataset.id) ? itemEl.dataset.id : "";
      if (!id) {
        return;
      }

      if (action === "delete") {
        const next = handlers.getItems().filter((x) => x.id !== id);
        handlers.setItems(next);

        itemEl.remove();
        handlers.onMutate();
        return;
      }

      if (action === "cfgIncomeDefaults") {
        const items = handlers.getItems();
        const item = items.find((x) => x.id === id);
        if (!item) {
          return;
        }

        const textarea = itemEl.querySelector("textarea[data-k='amountsCsv']");
        handlers.onResetConfigurableIncomeAmounts(item, textarea);
        return;
      }

      if (action === "cfgDefaults") {
        const items = handlers.getItems();
        const item = items.find((x) => x.id === id);
        if (!item) {
          return;
        }

        const textarea = itemEl.querySelector("textarea[data-k='costsCsv']");
        handlers.onResetConfigurableExpenseCosts(item, textarea);
      }
    });
  }

  // -------------------------
  // Plotting
  // -------------------------
  function ensurePlotly() {
    const P = window.Plotly;
    if (!P || typeof P.react !== "function") {
      throw new Error("Plotly failed to load. Ensure the Plotly script is included before app.js.");
    }
    return P;
  }

  function baseLayout(yTitle, { yIsPercent = false } = {}) {
    const yaxis = {
      title: yTitle,
      gridcolor: "rgba(0,0,0,0.12)",
      zeroline: false,
      rangemode: "tozero"
    };

    if (yIsPercent) {
      yaxis.ticksuffix = "%";
      yaxis.tickprefix = "";
    } else {
      yaxis.tickprefix = "";
      yaxis.separatethousands = true;
    }

    return {
      paper_bgcolor: "rgba(0,0,0,0)",
      plot_bgcolor: "rgba(0,0,0,0)",
      margin: { l: 60, r: 20, t: 8, b: 45 },
      xaxis: { title: "Year", gridcolor: "rgba(0,0,0,0.12)", zeroline: false },
      yaxis
    };
  }

  function buildItemLines(res, i, { signFilter = "all", minAbs = 1 } = {}) {
    const entries = [];

    for (const item of res.itemSeriesReal) {
      const v = item.seriesReal[i] || 0;
      if (Math.abs(v) < minAbs) {
        continue;
      }

      if (signFilter === "pos" && v < 0) {
        continue;
      }
      if (signFilter === "neg" && v > 0) {
        continue;
      }

      entries.push({ label: item.label, value: v });
    }

    entries.sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
    if (entries.length === 0) {
      return ["(No cash flows)"];
    }
    return entries.map((e) => `${escapeHtml(e.label)}: ${moneySigned(e.value)}`);
  }

  function hoverBox(title, lines) {
    return `<b>${escapeHtml(title)}</b><br>${lines.join("<br>")}`;
  }

  function plotLine(divId, x, y, hoverHtml, { lineColor = "#1f77b4" } = {}) {
    const Plotly = ensurePlotly();

    Plotly.react(
      divId,
      [{
        x,
        y,
        type: "scatter",
        mode: "lines",
        line: { color: lineColor, width: 3 },
        customdata: hoverHtml,
        hovertemplate: "%{customdata}<extra></extra>"
      }],
      baseLayout("Amount"),
      { displayModeBar: false, responsive: true }
    );
  }

  function plotBars(divId, x, y, hoverHtml, { color = "#2ca02c", yIsPercent = false } = {}) {
    const Plotly = ensurePlotly();

    Plotly.react(
      divId,
      [{
        x,
        y,
        type: "bar",
        marker: { color },
        customdata: hoverHtml,
        hovertemplate: "%{customdata}<extra></extra>"
      }],
      baseLayout(yIsPercent ? "Percent" : "Amount", { yIsPercent }),
      { displayModeBar: false, responsive: true }
    );
  }

    function renderCharts(res) {
    const hoverNetWorth = res.years.map((yr, i) => {
      const nw = res.netWorthReal[i];
      const assets = res.assetsReal[i];
      const liab = res.liabilitiesReal[i];
      const liquid = res.savingsReal[i];
      const home = res.homeValueReal[i];
      const net = res.netReal[i];
      const ret = res.returnEarnedReal[i];

      const lines = [
        `Net worth: ${money(nw)}`,
        `Assets: ${money(assets)} (Liquid: ${money(liquid)}, Home: ${money(home)})`,
        `Liabilities: ${money(liab)}`,
        "",
        `Net cash flow: ${moneySigned(net)}`,
        `Investment return: ${moneySigned(ret)}`,
        "",
        "Cash flows:",
        ...buildItemLines(res, i, { signFilter: "all", minAbs: 1 })
      ];

      return hoverBox(String(yr), lines);
    });

    const hoverAssets = res.years.map((yr, i) => {
      const assets = res.assetsReal[i];
      const liquid = res.savingsReal[i];
      const home = res.homeValueReal[i];

      const lines = [
        `Assets: ${money(assets)}`,
        `Liquid: ${money(liquid)}`,
        `Home: ${money(home)}`
      ];

      return hoverBox(String(yr), lines);
    });

    const hoverLiabilities = res.years.map((yr, i) => {
      const liab = res.liabilitiesReal[i];
      const lines = [`Liabilities: ${money(liab)}`];
      return hoverBox(String(yr), lines);
    });

    const hoverIncome = res.years.map((yr, i) => {
      const total = res.incomeReal[i];
      const lines = [
        `Total income: ${money(total)}`,
        "",
        "Cash flows:",
        ...buildItemLines(res, i, { signFilter: "pos", minAbs: 1 })
      ];
      return hoverBox(String(yr), lines);
    });

    const hoverExpense = res.years.map((yr, i) => {
      const total = res.expenseReal[i];
      const lines = [
        `Total expenses: ${money(total)}`,
        "",
        "Cash flows:",
        ...buildItemLines(res, i, { signFilter: "neg", minAbs: 1 })
      ];
      return hoverBox(String(yr), lines);
    });

    // Net worth (Assets - Liabilities)
    plotLine("chartSavings", res.years, res.netWorthReal, hoverNetWorth, { lineColor: "#1f77b4" });

    // Income / expenses
    plotBars("chartIncome", res.years, res.incomeReal, hoverIncome, { color: "#2ca02c" });
    plotBars("chartExpense", res.years, res.expenseReal, hoverExpense, { color: "#d62728" });

    // Assets / liabilities
    plotLine("chartAssets", res.years, res.assetsReal, hoverAssets, { lineColor: "#2ca02c" });
    plotLine("chartLiabilities", res.years, res.liabilitiesReal, hoverLiabilities, { lineColor: "#d62728" });
  }

  // -------------------------
  // App orchestration
  // -------------------------
  const ASSUMPTION_INPUT_IDS = ["startYear", "endYear", "startSavings", "inflation", "annualReturn"];

// -------------------------
// Presets + Export / Import
// -------------------------
const PRESETS = [
  {
    id: "baseline",
    label: "Baseline",
    description: "Default recurring annual income and recurring annual expense."
  },
  {
    id: "single_income_mortgage",
    label: "Single income + mortgage",
    description: "Example: one income stream, baseline expenses, and a fixed-rate mortgage starting in year +2."
  },
  {
    id: "dual_income_family",
    label: "Dual income + family costs",
    description: "Example: two incomes, mortgage, and a configurable expense schedule (e.g., childcare-like)."
  },
  {
    id: "high_saver",
    label: "High saver",
    description: "Example: higher income, lower expenses, and no mortgage."
  }
];

function cloneItemWithNewId(it) {
  // Shallow clone is enough; all nested fields are primitives.
  return { ...it, id: uid() };
}

function buildPresetItems(presetId, startYear, endYear) {
  if (presetId === "baseline") {
    return defaultItems(startYear, endYear);
  }

  if (presetId === "single_income_mortgage") {
    return [
      { id: uid(), type: "income", label: "Recurring Annual Income", start: startYear, end: startYear + 30, amount: 175000, growthPct: 3 },
      { id: uid(), type: "annual_expense", label: "Recurring Annual Expense", start: startYear, end: endYear + 1, amount: 60000, growthPct: 3 },
      { id: uid(), type: "mortgage_simple", label: "Mortgage", start: startYear + 2, termYears: 30, price: 900000, downPct: 20, ratePct: 6.0 }
    ];
  }

  if (presetId === "dual_income_family") {
    return [
      { id: uid(), type: "income", label: "Income A", start: startYear, end: startYear + 30, amount: 160000, growthPct: 3 },
      { id: uid(), type: "income", label: "Income B", start: startYear, end: startYear + 30, amount: 140000, growthPct: 3 },
      { id: uid(), type: "annual_expense", label: "Baseline expenses", start: startYear, end: endYear + 1, amount: 85000, growthPct: 3 },
      { id: uid(), type: "mortgage_simple", label: "Mortgage", start: startYear + 2, termYears: 30, price: 1100000, downPct: 20, ratePct: 6.0 },
      { id: uid(), type: "configurable_expense", label: "Configurable expense", start: startYear + 2, costsCsv: defaultConfigurableExpenseCostsCsv() }
    ];
  }

  if (presetId === "high_saver") {
    return [
      { id: uid(), type: "income", label: "Recurring Annual Income", start: startYear, end: startYear + 25, amount: 250000, growthPct: 3 },
      { id: uid(), type: "annual_expense", label: "Recurring Annual Expense", start: startYear, end: endYear + 1, amount: 65000, growthPct: 2 }
    ];
  }

  return defaultItems(startYear, endYear);
}

function populatePresetsSelect(selectEl) {
  if (!selectEl) {
    return;
  }
  clear(selectEl);
  for (const p of PRESETS) {
    selectEl.append(el("option", { value: p.id, text: p.label }));
  }
  selectEl.value = PRESETS[0].id;
}

function setPresetDescription(presetId) {
  const box = optById("presetDescription");
  if (!box) {
    return;
  }
  const p = PRESETS.find((x) => x.id === presetId);
  box.textContent = p ? (p.description || "") : "";
}

function applySelectedPreset() {
  const sel = optById("presetSelect");
  const presetId = sel ? String(sel.value || "") : "baseline";

  const assumptions = readAssumptions();
  const items = buildPresetItems(presetId, assumptions.startYear, assumptions.endYear);

  itemsState = items.map(cloneItemWithNewId);
  renderItems(byId("items"), itemsState);
  scheduleRender();
}

function safeString(x, fallback = "") {
  return (x == null) ? fallback : String(x);
}

function coerceNum(x, fallback = 0) {
  const n = Number(x);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeImportedItem(raw, startYearFallback) {
  if (!raw || typeof raw !== "object") {
    return null;
  }

  const tRaw = safeString(raw.type, "").trim();
  const label = safeString(raw.label, "Imported item");

  // Back-compat: childcare -> configurable_expense
  if (tRaw === "childcare") {
    return {
      id: safeString(raw.id, uid()),
      type: "configurable_expense",
      label,
      start: coerceNum(raw.start, startYearFallback),
      costsCsv: safeString(raw.costsCsv, defaultConfigurableExpenseCostsCsv())
    };
  }

  // Back-compat: rent -> annual_expense (monthly * 12)
  if (tRaw === "rent") {
    const start = coerceNum(raw.start, startYearFallback);
    const end = coerceNum(raw.end, start + 1);
    const monthly = coerceNum(raw.monthly, 0);

    return {
      id: safeString(raw.id, uid()),
      type: "annual_expense",
      label,
      start,
      end,
      amount: Math.abs(monthly * 12),
      growthPct: 0
    };
  }

  // Back-compat: windfall -> one-year income/expense
  if (tRaw === "windfall") {
    const year = coerceNum(raw.year, startYearFallback);
    const amount = coerceNum(raw.amount, 0);

    if (amount >= 0) {
      return {
        id: safeString(raw.id, uid()),
        type: "income",
        label,
        start: year,
        end: year + 1,
        amount,
        growthPct: 0
      };
    }

    return {
      id: safeString(raw.id, uid()),
      type: "annual_expense",
      label,
      start: year,
      end: year + 1,
      amount: Math.abs(amount),
      growthPct: 0
    };
  }

  if (tRaw === "income") {
    return {
      id: safeString(raw.id, uid()),
      type: "income",
      label,
      start: coerceNum(raw.start, startYearFallback),
      end: coerceNum(raw.end, startYearFallback + 1),
      amount: coerceNum(raw.amount, 0),
      growthPct: coerceNum(raw.growthPct, 0)
    };
  }

  if (tRaw === "annual_expense") {
    return {
      id: safeString(raw.id, uid()),
      type: "annual_expense",
      label,
      start: coerceNum(raw.start, startYearFallback),
      end: coerceNum(raw.end, startYearFallback + 1),
      amount: Math.abs(coerceNum(raw.amount, 0)),
      growthPct: coerceNum(raw.growthPct, 0)
    };
  }

  if (tRaw === "mortgage_simple") {
    return {
      id: safeString(raw.id, uid()),
      type: "mortgage_simple",
      label,
      start: coerceNum(raw.start, startYearFallback),
      termYears: coerceNum(raw.termYears, 30),
      price: coerceNum(raw.price, 0),
      downPct: coerceNum(raw.downPct, 20),
      ratePct: coerceNum(raw.ratePct, 5)
    };
  }

  if (tRaw === "configurable_expense") {
    return {
      id: safeString(raw.id, uid()),
      type: "configurable_expense",
      label,
      start: coerceNum(raw.start, startYearFallback),
      costsCsv: safeString(raw.costsCsv, defaultConfigurableExpenseCostsCsv())
    };
  }

  if (tRaw === "configurable_income") {
    return {
      id: safeString(raw.id, uid()),
      type: "configurable_income",
      label,
      start: coerceNum(raw.start, startYearFallback),
      amountsCsv: safeString(raw.amountsCsv, defaultConfigurableIncomeAmountsCsv())
    };
  }

  return null;
}

function normalizeImportedConfig(obj) {
  if (!obj || typeof obj !== "object") {
    throw new Error("Invalid config file: expected a JSON object.");
  }

  const a = obj.assumptions || obj.inputs || obj;
  // Support both { inflationPct } and { inflation }
  const startYear = coerceNum(a.startYear, 2023);
  const endYear = coerceNum(a.endYear, startYear + 30);
  const startSavings = coerceNum(a.startSavings, 0);
  const inflationPct = coerceNum((a.inflationPct != null ? a.inflationPct : a.inflation), 0);
  const annualReturnPct = coerceNum((a.annualReturnPct != null ? a.annualReturnPct : a.annualReturn), 0);

  const rawItems = Array.isArray(obj.items) ? obj.items : (Array.isArray(obj.cashFlows) ? obj.cashFlows : []);
  const normalized = [];

  const seen = new Set();
  for (const raw of rawItems) {
    const it = normalizeImportedItem(raw, startYear);
    if (!it) {
      continue;
    }
    // Ensure id uniqueness
    if (seen.has(it.id)) {
      it.id = uid();
    }
    seen.add(it.id);
    normalized.push(it);
  }

  return {
    assumptions: { startYear, endYear, startSavings, inflationPct, annualReturnPct },
    items: normalized
  };
}

function setAssumptionsInputs(assumptions) {
  const map = {
    startYear: assumptions.startYear,
    endYear: assumptions.endYear,
    startSavings: assumptions.startSavings,
    inflation: assumptions.inflationPct,
    annualReturn: assumptions.annualReturnPct
  };

  for (const [id, value] of Object.entries(map)) {
    const node = optById(id);
    if (!node) {
      continue;
    }
    node.value = String(value);
  }
}

function downloadJson(filename, obj) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);

  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();

  URL.revokeObjectURL(url);
}

function exportConfig() {
  const assumptions = readAssumptions();
  const payload = {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    assumptions,
    items: itemsState
  };

  const fname = `networth-config-${assumptions.startYear}-${assumptions.endYear}.json`;
  downloadJson(fname, payload);
}

async function readFileAsText(file) {
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Failed to read file."));
    reader.onload = () => resolve(String(reader.result || ""));
    reader.readAsText(file);
  });
}

async function importConfigFromFile(file) {
  const txt = await readFileAsText(file);
  let obj = null;
  try {
    obj = JSON.parse(txt);
  } catch {
    throw new Error("Invalid JSON file.");
  }

  const normalized = normalizeImportedConfig(obj);

  setAssumptionsInputs(normalized.assumptions);
  itemsState = normalized.items.map(cloneItemWithNewId);
  renderItems(byId("items"), itemsState);
  scheduleRender();
}

  let itemsState = [];

  function setError(message) {
    const elErr = optById("err");
    if (!elErr) {
      return;
    }

    if (!message) {
      elErr.style.display = "none";
      elErr.textContent = "";
      return;
    }

    elErr.style.display = "block";
    elErr.textContent = message;
  }

  function readNumber(id) {
    const node = byId(id);
    const value = Number(node.value);
    if (!Number.isFinite(value)) {
      throw new Error(`Invalid number: ${id}`);
    }
    return value;
  }

  function readAssumptions() {
    const startYear = readNumber("startYear");
    const endYear = readNumber("endYear");
    const startSavings = readNumber("startSavings");
    const inflationPct = readNumber("inflation");
    const annualReturnPct = readNumber("annualReturn");

    return { startYear, endYear, startSavings, inflationPct, annualReturnPct };
  }

  function updateBaseYearNote(startYear) {
    const y = Number(startYear);
    const span = optById("baseYearText");
    const box = optById("baseYearNote");
    const text = Number.isFinite(y) ? String(y) : "";
    if (span) {
      span.textContent = text;
      return;
    }
    if (box) {
      box.textContent = `All dollars are valued in ${text} dollars`;
    }
  }


  function renderAll() {
    try {
      setError(null);

      const assumptions = readAssumptions();
      updateBaseYearNote(assumptions.startYear);
      const res = simulate({ ...assumptions, items: itemsState });

      renderCharts(res);
    } catch (err) {
      setError(String((err && err.message) || err));
    }
  }

  const scheduleRender = createRafScheduler(renderAll);

  function bindAssumptionInputs() {
    for (const id of ASSUMPTION_INPUT_IDS) {
      const node = optById(id);
      if (!node) {
        continue;
      }
      node.addEventListener("input", scheduleRender);
    }
  }

  function resetToDefaults() {
    const startYearEl = optById("startYear");
    const endYearEl = optById("endYear");

    const startYear = Number(startYearEl ? startYearEl.value : 2023);
    const endYear = Number(endYearEl ? endYearEl.value : (startYear + 69));

    itemsState = defaultItems(startYear, endYear);
    renderItems(byId("items"), itemsState);
    scheduleRender();
  }

  function addSelectedItem() {
    const startYearEl = optById("startYear");
    const addTypeEl = optById("addType");

    const startYear = Number(startYearEl ? startYearEl.value : 2023);
    const type = String(addTypeEl ? addTypeEl.value : CASHFLOW_TYPE_OPTIONS[0].value);

    const item = createNewItem(type, startYear);
    itemsState.unshift(item);

    renderItems(byId("items"), itemsState);
    scheduleRender();
  }

  function boot() {
    if (typeof window !== "undefined" && window.__fpBootWatchdog) {
      window.clearTimeout(window.__fpBootWatchdog);
      window.__fpBootWatchdog = null;
    }
    const select = byId("addType");
    populateTypeSelect(select);


// Presets
const presetSel = optById("presetSelect");
if (presetSel) {
  populatePresetsSelect(presetSel);
  setPresetDescription(String(presetSel.value || ""));
  presetSel.addEventListener("change", () => {
    setPresetDescription(String(presetSel.value || ""));
  });
}
const btnApplyPreset = optById("btnApplyPreset");
if (btnApplyPreset) {
  btnApplyPreset.addEventListener("click", () => {
    try {
      setError(null);
      applySelectedPreset();
    } catch (err) {
      setError(String((err && err.message) || err));
    }
  });
}

// Export / Import
const btnExport = optById("btnExport");
if (btnExport) {
  btnExport.addEventListener("click", () => {
    try {
      setError(null);
      exportConfig();
    } catch (err) {
      setError(String((err && err.message) || err));
    }
  });
}

const btnImport = optById("btnImport");
if (btnImport) {
  btnImport.addEventListener("click", async () => {
    try {
      setError(null);
      const fileEl = optById("fileImport");
      const file = (fileEl && fileEl.files && fileEl.files[0]) ? fileEl.files[0] : null;
      if (!file) {
        throw new Error("Select a JSON file to import.");
      }
      await importConfigFromFile(file);
      // Clear the input so importing the same file again still triggers change in some browsers.
      fileEl.value = "";
    } catch (err) {
      setError(String((err && err.message) || err));
    }
  });
}

    bindAssumptionInputs();

    byId("btnAdd").addEventListener("click", addSelectedItem);
    byId("btnReset").addEventListener("click", resetToDefaults);

    renderItems(byId("items"), itemsState);

    wireItemsDelegation(byId("items"), {
      getItems: () => itemsState,
      setItems: (next) => {
        itemsState = next;
      },
      onMutate: scheduleRender,
      onResetConfigurableExpenseCosts: (item, textareaEl) => {
        item.costsCsv = defaultConfigurableExpenseCostsCsv();
        if (textareaEl) {
          textareaEl.value = item.costsCsv;
        }
        scheduleRender();
      },
      onResetConfigurableIncomeAmounts: (item, textareaEl) => {
        item.amountsCsv = defaultConfigurableIncomeAmountsCsv();
        if (textareaEl) {
          textareaEl.value = item.amountsCsv;
        }
        scheduleRender();
      }
    });

    resetToDefaults();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
