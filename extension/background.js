function t(key, fallback) {
  return chrome.i18n?.getMessage(key) || fallback;
}

function getDefaults() {
  return {
    rules: [
      { value: 24, unit: "hours", name: t("defaultGroupWeek", "This Week"), color: "blue" },
      { value: 7, unit: "days", name: t("defaultGroupMonth", "Last 4 Weeks"), color: "purple" },
      { value: 28, unit: "days", name: t("defaultGroupOlder", "Older"), color: "grey" },
    ],
    autoCollapse: true,
    autoRun: true,
  };
}

const VALID_COLORS = new Set([
  "grey",
  "blue",
  "red",
  "yellow",
  "green",
  "pink",
  "purple",
  "cyan",
  "orange",
]);

const ALARM_NAME = "organize-tabs-by-age";
let isRunning = false;

function ruleToMs(rule) {
  const val = Math.max(1, Number(rule.value) || 1);
  return rule.unit === "hours" ? val * 3600 * 1000 : val * 24 * 3600 * 1000;
}

function normalizeRules(rules) {
  const list = Array.isArray(rules) && rules.length ? rules : getDefaults().rules;
  return list
    .map((r, i) => ({
      value: Math.max(1, Number(r.value) || 1),
      unit: r.unit === "hours" ? "hours" : "days",
      name: (r.name || `Group ${i + 1}`).trim(),
      color: VALID_COLORS.has(r.color) ? r.color : "grey",
    }))
    .sort((a, b) => ruleToMs(a) - ruleToMs(b));
}

async function getConfig() {
  const cfg = await chrome.storage.sync.get(getDefaults());
  cfg.rules = normalizeRules(cfg.rules);
  return cfg;
}

async function getKnownNames(currentRules) {
  const { knownManagedNames = [] } = await chrome.storage.local.get("knownManagedNames");
  const all = new Set([...knownManagedNames, ...currentRules.map((r) => r.name)]);
  await chrome.storage.local.set({ knownManagedNames: [...all] });
  return all;
}

async function getTouchedTabs() {
  const { touchedTabs = {} } = await chrome.storage.local.get("touchedTabs");
  return touchedTabs;
}

async function markTabTouched(tabId) {
  const touched = await getTouchedTabs();
  touched[String(tabId)] = Date.now();
  await chrome.storage.local.set({ touchedTabs: touched });
}

async function ensureAlarm() {
  const cfg = await getConfig();
  await chrome.alarms.clear(ALARM_NAME);
  if (cfg.autoRun) {
    chrome.alarms.create(ALARM_NAME, { periodInMinutes: 15 });
  }
}

async function assignToGroup(windowId, tabIds, existingGroupId, title, color, autoCollapse) {
  if (!tabIds.length) return existingGroupId;

  let groupId = existingGroupId;
  if (groupId !== undefined) {
    await chrome.tabs.group({ groupId, tabIds });
  } else {
    groupId = await chrome.tabs.group({ createProperties: { windowId }, tabIds });
  }

  const updateProps = { title, color };
  if (autoCollapse) {
    updateProps.collapsed = true;
  }
  await chrome.tabGroups.update(groupId, updateProps);
  return groupId;
}

function matchRuleIndex(ageMs, ruleThresholds) {
  let matched = -1;
  for (let i = 0; i < ruleThresholds.length; i++) {
    if (ageMs >= ruleThresholds[i]) {
      matched = i;
    } else {
      break;
    }
  }
  return matched;
}

async function organizeAllWindows() {
  if (isRunning) return { skipped: true };
  isRunning = true;

  try {
    const [cfg, touched] = await Promise.all([getConfig(), getTouchedTabs()]);
    const rules = cfg.rules;
    const ruleThresholds = rules.map(ruleToMs);
    const knownNames = await getKnownNames(rules);
    const now = Date.now();

    const windows = await chrome.windows.getAll({
      populate: true,
      windowTypes: ["normal"],
    });

    for (const win of windows) {
      const groups = await chrome.tabGroups.query({ windowId: win.id });
      const groupByTitle = new Map(groups.map((g) => [g.title, g.id]));
      const managedIds = new Set(
        groups.filter((g) => knownNames.has(g.title)).map((g) => g.id)
      );

      const buckets = rules.map(() => []);
      const ungroupTabIds = [];

      for (const tab of win.tabs || []) {
        if (tab.pinned || tab.active) continue;
        if (tab.groupId !== -1 && !managedIds.has(tab.groupId)) continue;

        const touchedTs = touched[String(tab.id)];
        const lastUsed = touchedTs || tab.lastAccessed || now;
        const ageMs = now - lastUsed;

        const idx = matchRuleIndex(ageMs, ruleThresholds);
        if (idx === -1) {
          if (managedIds.has(tab.groupId)) {
            ungroupTabIds.push(tab.id);
          }
        } else {
          const targetGroupId = groupByTitle.get(rules[idx].name);
          if (tab.groupId !== targetGroupId) {
            buckets[idx].push({ id: tab.id, lastUsed });
          }
        }
      }

      if (ungroupTabIds.length) {
        await chrome.tabs.ungroup(ungroupTabIds);
      }

      const finalGroupIds = [];
      for (let i = 0; i < rules.length; i++) {
        buckets[i].sort((a, b) => b.lastUsed - a.lastUsed);
        const tabIds = buckets[i].map((e) => e.id);
        const existingId = groupByTitle.get(rules[i].name);
        const gid = await assignToGroup(
          win.id,
          tabIds,
          existingId,
          rules[i].name,
          rules[i].color,
          cfg.autoCollapse
        );
        if (gid !== undefined) {
          finalGroupIds.push(gid);
        }
      }

      for (const gid of finalGroupIds) {
        try {
          await chrome.tabGroups.move(gid, { index: -1 });
        } catch {
          // Ignore if group was emptied
        }
      }
    }
  } finally {
    isRunning = false;
  }

  return getGroupCounts();
}

async function getGroupCounts() {
  const cfg = await getConfig();
  const windows = await chrome.windows.getAll({ populate: true, windowTypes: ["normal"] });
  const counts = new Map(cfg.rules.map((r) => [r.name, 0]));

  for (const win of windows) {
    const groups = await chrome.tabGroups.query({ windowId: win.id });
    const titleById = new Map(groups.map((g) => [g.id, g.title]));
    for (const tab of win.tabs || []) {
      if (tab.groupId === -1 || tab.pinned) continue;
      const title = titleById.get(tab.groupId);
      if (counts.has(title)) {
        counts.set(title, counts.get(title) + 1);
      }
    }
  }

  return cfg.rules.map((r) => ({
    name: r.name,
    color: r.color,
    count: counts.get(r.name) || 0,
  }));
}

async function closeManagedGroup(groupName) {
  const windows = await chrome.windows.getAll({ populate: true, windowTypes: ["normal"] });
  const toClose = [];

  for (const win of windows) {
    const groups = await chrome.tabGroups.query({ windowId: win.id });
    const matchIds = new Set(groups.filter((g) => g.title === groupName).map((g) => g.id));
    if (!matchIds.size) continue;
    for (const tab of win.tabs || []) {
      if (!tab.pinned && matchIds.has(tab.groupId)) {
        toClose.push(tab.id);
      }
    }
  }

  if (toClose.length) {
    await chrome.tabs.remove(toClose);
  }
  return toClose.length;
}

async function moveToTopUnpinned(tabId, windowId) {
  const tabs = await chrome.tabs.query({ windowId });
  const firstUnpinned = tabs.findIndex((t) => !t.pinned);
  if (firstUnpinned !== -1) {
    await chrome.tabs.move(tabId, { index: firstUnpinned });
  }
}

async function promoteTabIfManaged(tabId) {
  try {
    await markTabTouched(tabId);
    const tab = await chrome.tabs.get(tabId);
    if (tab.pinned || tab.groupId === -1) return;

    const cfg = await getConfig();
    const knownNames = await getKnownNames(cfg.rules);
    const group = await chrome.tabGroups.get(tab.groupId);

    if (knownNames.has(group.title)) {
      await chrome.tabs.ungroup([tabId]);
      await moveToTopUnpinned(tabId, tab.windowId);
    }
  } catch (err) {
    console.warn("promoteTabIfManaged:", err);
  }
}

chrome.tabs.onCreated.addListener(async (tab) => {
  try {
    if (!tab.id || tab.pinned) return;
    await markTabTouched(tab.id);

    if (tab.groupId !== -1) {
      const cfg = await getConfig();
      const knownNames = await getKnownNames(cfg.rules);
      const group = await chrome.tabGroups.get(tab.groupId);
      if (!knownNames.has(group.title)) return;
      await chrome.tabs.ungroup([tab.id]);
    }

    await moveToTopUnpinned(tab.id, tab.windowId);
  } catch (err) {
    console.warn("onCreated:", err);
  }
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  promoteTabIfManaged(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (tab.active && (changeInfo.status === "loading" || changeInfo.url)) {
    promoteTabIfManaged(tabId);
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const touched = await getTouchedTabs();
  if (String(tabId) in touched) {
    delete touched[String(tabId)];
    await chrome.storage.local.set({ touchedTabs: touched });
  }
});

chrome.runtime.onInstalled.addListener(async () => {
  await ensureAlarm();
  await organizeAllWindows();
});

chrome.runtime.onStartup.addListener(async () => {
  await ensureAlarm();
  await organizeAllWindows();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) {
    organizeAllWindows();
  }
});

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area === "sync") {
    if (changes.autoRun) {
      await ensureAlarm();
    }
    await organizeAllWindows();
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "ORGANIZE_NOW") {
    organizeAllWindows()
      .then((groups) => sendResponse({ ok: true, groups }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }
  if (msg?.type === "GET_GROUP_COUNTS") {
    getGroupCounts()
      .then((groups) => sendResponse({ ok: true, groups }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }
  if (msg?.type === "CLOSE_GROUP") {
    closeManagedGroup(msg.name)
      .then(async (closed) => {
        const groups = await getGroupCounts();
        sendResponse({ ok: true, closed, groups });
      })
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }
});
