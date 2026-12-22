function t(key, subs) {
  return chrome.i18n.getMessage(key, subs) || key;
}

function getDefaults() {
  return {
    rules: [
      { value: 24, unit: "hours", name: t("defaultGroupWeek"), color: "blue" },
      { value: 7, unit: "days", name: t("defaultGroupMonth"), color: "purple" },
      { value: 28, unit: "days", name: t("defaultGroupOlder"), color: "grey" },
    ],
    autoCollapse: true,
    autoRun: true,
  };
}

const COLOR_HEX = {
  blue: "#1a73e8",
  purple: "#9334e6",
  grey: "#7f868d",
  yellow: "#f9ab00",
  green: "#188038",
  red: "#d93025",
  orange: "#fa7b17",
  cyan: "#12b5cb",
  pink: "#e52592",
};

const COLOR_KEYS = [
  ["blue", "colorBlue"],
  ["purple", "colorPurple"],
  ["grey", "colorGrey"],
  ["yellow", "colorYellow"],
  ["orange", "colorOrange"],
  ["green", "colorGreen"],
  ["cyan", "colorCyan"],
  ["pink", "colorPink"],
  ["red", "colorRed"],
];

const groupsEl = document.getElementById("groups");
const rulesEl = document.getElementById("rules");
const addRuleBtn = document.getElementById("addRule");
const autoCollapseEl = document.getElementById("autoCollapse");
const autoRunEl = document.getElementById("autoRun");
const saveBtn = document.getElementById("save");
const statusEl = document.getElementById("status");

function applyStaticI18n() {
  for (const el of document.querySelectorAll("[data-i18n]")) {
    const key = el.getAttribute("data-i18n");
    const msg = chrome.i18n.getMessage(key);
    if (msg) el.textContent = msg;
  }
}

function setStatus(text) {
  statusEl.textContent = text;
}

function closeAllPopovers() {
  for (const pop of document.querySelectorAll(".color-popover.open")) {
    pop.classList.remove("open");
  }
}

document.addEventListener("click", (e) => {
  if (!e.target.closest(".color-wrap")) {
    closeAllPopovers();
  }
});

function renderGroups(groups) {
  groupsEl.innerHTML = "";
  for (const g of groups) {
    const bar = document.createElement("div");
    bar.className = "group-bar";

    const info = document.createElement("div");
    info.className = "group-info";
    const dot = document.createElement("span");
    dot.className = "dot";
    dot.style.background = COLOR_HEX[g.color] || COLOR_HEX.grey;
    const label = document.createElement("span");
    label.textContent = `${g.name} (${g.count})`;
    info.append(dot, label);

    const btn = document.createElement("button");
    btn.className = "close-btn";
    btn.textContent = t("btnCloseAll");
    btn.disabled = g.count === 0;
    let armed = false;
    btn.addEventListener("click", () => {
      if (!armed) {
        armed = true;
        btn.classList.add("confirm");
        btn.textContent = t("btnConfirmClose", [String(g.count)]);
        setTimeout(() => {
          if (armed) {
            armed = false;
            btn.classList.remove("confirm");
            btn.textContent = t("btnCloseAll");
          }
        }, 4000);
        return;
      }
      btn.disabled = true;
      chrome.runtime.sendMessage({ type: "CLOSE_GROUP", name: g.name }, (res) => {
        if (res?.ok) {
          renderGroups(res.groups);
          setStatus(t("statusClosed", [String(res.closed), g.name]));
        } else {
          setStatus(t("statusError", [res?.error || "?"]));
        }
      });
    });

    bar.append(info, btn);
    groupsEl.appendChild(bar);
  }
}

function createColorPicker(initialColor) {
  const wrap = document.createElement("div");
  wrap.className = "color-wrap";
  const selected = COLOR_HEX[initialColor] ? initialColor : "grey";
  wrap.dataset.color = selected;

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "color-btn";
  btn.style.background = COLOR_HEX[selected];
  btn.title = t(COLOR_KEYS.find(([k]) => k === selected)?.[1] || "colorGrey");

  const pop = document.createElement("div");
  pop.className = "color-popover";

  function syncActive() {
    const cur = wrap.dataset.color;
    btn.style.background = COLOR_HEX[cur];
    btn.title = t(COLOR_KEYS.find(([k]) => k === cur)?.[1] || "colorGrey");
    for (const sw of pop.querySelectorAll(".swatch")) {
      sw.classList.toggle("active", sw.dataset.color === cur);
    }
  }

  for (const [k, msgKey] of COLOR_KEYS) {
    const sw = document.createElement("button");
    sw.type = "button";
    sw.className = "swatch";
    sw.dataset.color = k;
    sw.style.background = COLOR_HEX[k];
    sw.title = t(msgKey);
    sw.addEventListener("click", (e) => {
      e.stopPropagation();
      wrap.dataset.color = k;
      syncActive();
      pop.classList.remove("open");
    });
    pop.appendChild(sw);
  }

  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    const wasOpen = pop.classList.contains("open");
    closeAllPopovers();
    if (!wasOpen) pop.classList.add("open");
  });

  syncActive();
  wrap.append(btn, pop);
  return wrap;
}

function addRuleRow(rule) {
  const r = rule || { value: 14, unit: "days", name: t("defaultGroupNew"), color: "yellow" };
  const row = document.createElement("div");
  row.className = "rule-row";

  const val = document.createElement("input");
  val.type = "number";
  val.min = "1";
  val.max = "999";
  val.value = r.value;

  const unit = document.createElement("select");
  unit.className = "unit";
  const optH = document.createElement("option");
  optH.value = "hours";
  optH.textContent = t("unitHours");
  const optD = document.createElement("option");
  optD.value = "days";
  optD.textContent = t("unitDays");
  unit.append(optH, optD);
  unit.value = r.unit === "hours" ? "hours" : "days";

  const name = document.createElement("input");
  name.type = "text";
  name.value = r.name;
  name.placeholder = t("placeholderGroupName");

  const colorPicker = createColorPicker(r.color);

  const del = document.createElement("button");
  del.type = "button";
  del.className = "del-btn";
  del.textContent = "×";
  del.title = t("titleRemoveGroup");
  del.addEventListener("click", () => {
    if (rulesEl.children.length > 1) {
      row.remove();
    }
  });

  row.append(val, unit, name, colorPicker, del);
  rulesEl.appendChild(row);
}

function readRulesFromUI() {
  const rows = [...rulesEl.querySelectorAll(".rule-row")];
  return rows.map((row, idx) => {
    const val = Math.max(1, parseInt(row.querySelector('input[type="number"]').value, 10) || 1);
    const unit = row.querySelector("select.unit").value;
    const name = row.querySelector('input[type="text"]').value.trim() || `${t("defaultGroupNew")} ${idx + 1}`;
    const color = row.querySelector(".color-wrap").dataset.color || "grey";
    return { value: val, unit, name, color };
  });
}

async function load() {
  applyStaticI18n();
  const defaults = getDefaults();
  const cfg = await chrome.storage.sync.get(defaults);
  const rules = Array.isArray(cfg.rules) && cfg.rules.length ? cfg.rules : defaults.rules;
  rulesEl.innerHTML = "";
  for (const r of rules) addRuleRow(r);
  autoCollapseEl.checked = cfg.autoCollapse;
  autoRunEl.checked = cfg.autoRun;

  chrome.runtime.sendMessage({ type: "GET_GROUP_COUNTS" }, (res) => {
    if (res?.ok) renderGroups(res.groups);
  });
}

addRuleBtn.addEventListener("click", () => addRuleRow());

saveBtn.addEventListener("click", async () => {
  const rules = readRulesFromUI();
  await chrome.storage.sync.set({
    rules,
    autoCollapse: autoCollapseEl.checked,
    autoRun: autoRunEl.checked,
  });
  setStatus(t("statusSaving"));
  chrome.runtime.sendMessage({ type: "ORGANIZE_NOW" }, (res) => {
    if (res?.ok) {
      renderGroups(res.groups);
      setStatus(t("statusUpdated"));
    } else {
      setStatus(t("statusError", [res?.error || "?"]));
    }
  });
});

load();
