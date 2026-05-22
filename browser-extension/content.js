(() => {
  function visibleText() {
    return (document.body?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 20000);
  }

  function collectLinks() {
    return Array.from(document.querySelectorAll("a[href]"))
      .slice(0, 200)
      .map((link) => ({
        text: (link.textContent || "").replace(/\s+/g, " ").trim().slice(0, 160),
        href: link.href
      }));
  }

  function collectInputs() {
    return Array.from(document.querySelectorAll("input, textarea, select, button"))
      .slice(0, 200)
      .map((element, index) => ({
        index,
        tag: element.tagName.toLowerCase(),
        type: element.getAttribute("type") || "",
        name: element.getAttribute("name") || "",
        id: element.id || "",
        label: element.getAttribute("aria-label") || element.textContent || "",
        value: "value" in element ? String(element.value || "").slice(0, 500) : ""
      }));
  }

  function snapshot() {
    return {
      url: location.href,
      title: document.title,
      text: visibleText(),
      links: collectLinks(),
      controls: collectInputs(),
      capturedAt: new Date().toISOString()
    };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== "string") return false;
    if (message.type === "wotann.snapshot") {
      sendResponse({ ok: true, snapshot: snapshot() });
      return true;
    }
    if (message.type === "wotann.click") {
      const element = document.querySelector(message.selector);
      if (!(element instanceof HTMLElement)) {
        sendResponse({ ok: false, error: `No clickable element for selector: ${message.selector}` });
        return true;
      }
      element.click();
      sendResponse({ ok: true });
      return true;
    }
    if (message.type === "wotann.type") {
      const element = document.querySelector(message.selector);
      if (!(element instanceof HTMLInputElement) && !(element instanceof HTMLTextAreaElement)) {
        sendResponse({ ok: false, error: `No text input for selector: ${message.selector}` });
        return true;
      }
      element.focus();
      element.value = String(message.value || "");
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
      sendResponse({ ok: true });
      return true;
    }
    return false;
  });
})();
