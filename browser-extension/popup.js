const output = document.getElementById("output");
const capture = document.getElementById("capture");

capture.addEventListener("click", () => {
  output.textContent = "Capturing tabs...";
  chrome.runtime.sendMessage({ type: "wotann.captureAllTabs" }, (response) => {
    if (chrome.runtime.lastError) {
      output.textContent = chrome.runtime.lastError.message;
      return;
    }
    output.textContent = JSON.stringify(response, null, 2);
  });
});
