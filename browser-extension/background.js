const SNAPSHOT_LIMIT = 50;

async function allPageTabs() {
  const tabs = await chrome.tabs.query({});
  return tabs.filter((tab) => typeof tab.id === "number" && /^https?:|^file:/.test(tab.url || ""));
}

async function messageTab(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

async function captureTab(tab) {
  const response = await messageTab(tab.id, { type: "wotann.snapshot" });
  return {
    tabId: tab.id,
    windowId: tab.windowId,
    active: Boolean(tab.active),
    url: tab.url || "",
    title: tab.title || "",
    response
  };
}

async function captureAllTabs() {
  const tabs = (await allPageTabs()).slice(0, SNAPSHOT_LIMIT);
  const snapshots = await Promise.all(tabs.map((tab) => captureTab(tab)));
  await chrome.storage.local.set({
    wotannLastSnapshot: {
      capturedAt: new Date().toISOString(),
      snapshots
    }
  });
  return { ok: true, snapshots };
}

async function runAction(message) {
  const tabId = Number(message.tabId);
  if (!Number.isInteger(tabId)) return { ok: false, error: "tabId must be an integer" };
  if (message.action === "navigate") {
    if (typeof message.url !== "string" || message.url.length === 0) {
      return { ok: false, error: "navigate requires url" };
    }
    await chrome.tabs.update(tabId, { url: message.url });
    return { ok: true };
  }
  if (message.action === "click") {
    return messageTab(tabId, { type: "wotann.click", selector: message.selector });
  }
  if (message.action === "type") {
    return messageTab(tabId, {
      type: "wotann.type",
      selector: message.selector,
      value: message.value
    });
  }
  if (message.action === "snapshot") {
    const tab = await chrome.tabs.get(tabId);
    return captureTab(tab);
  }
  return { ok: false, error: `Unknown action: ${message.action}` };
}

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.storage.local.set({
    wotannExtensionReady: {
      ready: true,
      installedAt: new Date().toISOString(),
      commands: ["captureAllTabs", "runAction"]
    }
  });
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== "string") return false;
  if (message.type === "wotann.captureAllTabs") {
    captureAllTabs().then(sendResponse, (error) =>
      sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) })
    );
    return true;
  }
  if (message.type === "wotann.runAction") {
    runAction(message).then(sendResponse, (error) =>
      sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) })
    );
    return true;
  }
  return false;
});
