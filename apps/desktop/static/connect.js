// The connect screen. `window.dostackConnect` comes from the app's preload; nothing here touches the system.
(function () {
  "use strict";

  const api = window.dostackConnect;
  const form = document.getElementById("form");
  const input = document.getElementById("address");
  const error = document.getElementById("error");
  const retry = document.getElementById("retry");
  const connect = document.getElementById("connect");

  function showError(message) {
    error.textContent = message;
    error.hidden = !message;
    input.setAttribute("aria-invalid", message ? "true" : "false");
  }

  function busy(on) {
    connect.disabled = on;
    retry.disabled = on;
  }

  if (!api) {
    showError("This page only works inside DoStack.");
    busy(true);
    return;
  }

  void api.state().then((state) => {
    if (!state) return;
    input.value = state.serverUrl;
    document.getElementById("version").textContent = `DoStack ${state.version}`;
    if (state.reason === "change") {
      document.getElementById("title").textContent = "Connect to DoStack";
      document.getElementById("lede").textContent = "Enter the address you use to open DoStack in a browser.";
      retry.textContent = "Cancel";
    }
    input.focus();
    input.select();
  });

  input.addEventListener("input", () => showError(""));

  retry.addEventListener("click", () => {
    busy(true);
    api.retry();
    // If DoStack still can't be reached, the app shows this screen again.
    setTimeout(() => busy(false), 1500);
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    busy(true);
    void api.connect(input.value).then((result) => {
      if (!result.ok) {
        showError(result.reason);
        busy(false);
        input.focus();
      }
    });
  });
})();
