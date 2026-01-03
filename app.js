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
  const DEFAULT_CHILD_COSTS = [
    50000, 36000, 26000, 26000, 26000,
    20000, 20000, 20000, 20000, 20000,
    20000, 20000, 20000, 20000, 20000,
    20000, 20000, 20000, 30000, 30000, 30000, 30000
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

  function defaultChildCostsCsv() {
    return DEFAULT_CHILD_COSTS.join(", ");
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
      throw new Error("Childcare costs must be a comma-separated (or newline-separated) list of numbers.");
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
      { id: uid(), type: "income", label: "Income", start: startYear, end: startYear + 20, amount: 100000, growthPct: 4 },
      { id: uid(), type: "annual_expense", label: "Expenses", start: startYear, end: endYear + 1, amount: 36000, growthPct: 4 }
    ];
  }

  function createNewItem(type, startYear) {
    const base = { id: uid(), type, label: "New item" };

    if (type === "income") {
      return { ...base, label: "New income", start: startYear, end: startYear + 1, amount: 100000, growthPct: 0 };
    }
    if (type === "annual_expense") {
      return { ...base, label: "New annual expense", start: startYear, end: startYear + 1, amount: 10000, growthPct: 0 };
    }
    if (type === "rent") {
      return { ...base, label: "New rent", start: startYear, end: startYear + 1, monthly: 3000 };
    }
    if (type === "windfall") {
      return { ...base, label: "New windfall", year: startYear, amount: 50000 };
    }
    if (type === "mortgage_simple") {
      return { ...base, label: "New mortgage", start: startYear, termYears: 30, price: 800000, downPct: 20, ratePct: 5 };
    }
    if (type === "childcare") {
      return { ...base, label: "New child", start: startYear, costsCsv: defaultChildCostsCsv() };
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

  function writeRent(arr, startYear, it) {
    const { start, end, monthly } = it;
    for (let y = start; y < end; y++) {
      const idx = y - startYear;
      if (idx < 0 || idx >= arr.length) {
        continue;
      }
      arr[idx] -= (monthly * 12);
    }
  }

  function writeWindfall(arr, startYear, it) {
    const idx = it.year - startYear;
    if (idx >= 0 && idx < arr.length) {
      arr[idx] += it.amount;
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


  function writeChildcare(arr, startYear, it, inflationPct) {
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
      } else if (it.type === "rent") {
        writeRent(series, startYear, it);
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
      } else if (it.type === "childcare") {
        writeChildcare(series, startYear, it, inflationPct);
      } else if (it.type === "windfall") {
        writeWindfall(series, startYear, it);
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
    { value: "income", label: "Income" },
    { value: "annual_expense", label: "Annual expense" },
    { value: "rent", label: "Rent" },
    { value: "windfall", label: "Windfall" },
    { value: "mortgage_simple", label: "Mortgage (amortized)" },
    { value: "childcare", label: "Childcare" }
  ];

  const TYPE_LABELS = {
    income: "Income",
    annual_expense: "Annual expense",
    rent: "Rent",
    windfall: "Windfall",
    mortgage_simple: "Mortgage (amortized)",
    childcare: "Childcare"
  };

  const NUMERIC_KEYS = new Set([
    "start", "end", "year", "amount", "growthPct", "monthly", "termYears", "price", "downPct", "ratePct"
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

    if (item.type === "annual_expense") {
      return [
        commonYearsBlock(item),
        el("div", { className: "row" }, [
          el("label", { htmlFor: fieldId(item.id, "amount"), text: "Annual amount (positive)" }),
          el("input", { id: fieldId(item.id, "amount"), dataset: { k: "amount" }, type: "number", step: "100", value: item.amount ?? 0 })
        ])
      ];
    }

    if (item.type === "rent") {
      return [
        el("div", { className: "row3" }, [
          el("div", {}, [
            el("label", { htmlFor: fieldId(item.id, "start"), text: "Start year" }),
            el("input", { id: fieldId(item.id, "start"), dataset: { k: "start" }, type: "number", step: "1", value: item.start ?? "" })
          ]),
          el("div", {}, [
            el("label", { htmlFor: fieldId(item.id, "end"), text: "End year" }),
            el("input", { id: fieldId(item.id, "end"), dataset: { k: "end" }, type: "number", step: "1", value: item.end ?? "" })
          ]),
          el("div", {}, [
            el("label", { htmlFor: fieldId(item.id, "monthly"), text: "Monthly rent" }),
            el("input", { id: fieldId(item.id, "monthly"), dataset: { k: "monthly" }, type: "number", step: "50", value: item.monthly ?? 0 })
          ])
        ])
      ];
    }

    if (item.type === "windfall") {
      return [
        el("div", { className: "row3" }, [
          el("div", {}, [
            el("label", { htmlFor: fieldId(item.id, "year"), text: "Year" }),
            el("input", { id: fieldId(item.id, "year"), dataset: { k: "year" }, type: "number", step: "1", value: item.year ?? "" })
          ]),
          el("div", {}, [
            el("label", { htmlFor: fieldId(item.id, "amount"), text: "Amount (+/−)" }),
            el("input", { id: fieldId(item.id, "amount"), dataset: { k: "amount" }, type: "number", step: "1000", value: item.amount ?? 0 })
          ]),
          el("div", {}, [
            el("label", { text: "\u00A0" }),
            el("div", { className: "small", text: "Positive = income; negative = expense" })
          ])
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

    if (item.type === "childcare") {
      return [
        el("div", { className: "row3" }, [
          el("div", {}, [
            el("label", { htmlFor: fieldId(item.id, "start"), text: "Child start year" }),
            el("input", { id: fieldId(item.id, "start"), dataset: { k: "start" }, type: "number", step: "1", value: item.start ?? "" })
          ]),
          el("div", {}, [
            el("label", { text: "\u00A0" }),
            el("div", { className: "small", text: "Costs are per-year amounts. Inflation is applied from the child start year." })
          ]),
          el("div", {}, [
            el("label", { text: "\u00A0" }),
            el("button", { className: "btn", type: "button", dataset: { action: "childDefaults" }, text: "Reset costs" })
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

      if (action === "childDefaults") {
        const items = handlers.getItems();
        const item = items.find((x) => x.id === id);
        if (!item) {
          return;
        }

        const textarea = itemEl.querySelector("textarea[data-k='costsCsv']");
        handlers.onResetChildCosts(item, textarea);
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

  function renderAll() {
    try {
      setError(null);

      const assumptions = readAssumptions();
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
      onResetChildCosts: (item, textareaEl) => {
        item.costsCsv = defaultChildCostsCsv();
        if (textareaEl) {
          textareaEl.value = item.costsCsv;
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
