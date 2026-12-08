const isInstalled = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
let deferredInstallPrompt = null;
let installPromptElement = null;

function showInstallPrompt(message, buttonLabel, onAction) {
  if (isInstalled || sessionStorage.getItem("ride-gambia-install-dismissed")) return;
  if (!installPromptElement) {
    installPromptElement = document.createElement("aside");
    installPromptElement.className = "pwa-install-prompt";
    if (document.querySelector(".booking-footer")) {
      installPromptElement.classList.add("pwa-install-booking-page");
    }
    if (document.querySelector(".welcome-screen")) {
      installPromptElement.classList.add("pwa-install-welcome-page");
    }
    installPromptElement.setAttribute("aria-label", "Install Ride Gambia");

    const copy = document.createElement("p");
    copy.className = "pwa-install-copy";
    copy.textContent = message;

    const action = document.createElement("button");
    action.className = "pwa-install-action";
    action.type = "button";

    const dismiss = document.createElement("button");
    dismiss.className = "pwa-install-dismiss";
    dismiss.type = "button";
    dismiss.textContent = "Not now";
    dismiss.setAttribute("aria-label", "Dismiss install instructions");
    dismiss.addEventListener("click", () => {
      sessionStorage.setItem("ride-gambia-install-dismissed", "1");
      installPromptElement.hidden = true;
    });

    installPromptElement.append(copy, action, dismiss);
    document.body.append(installPromptElement);
  }

  const action = installPromptElement.querySelector(".pwa-install-action");
  installPromptElement.querySelector(".pwa-install-copy").textContent = message;
  action.textContent = buttonLabel;
  action.onclick = onAction;
  installPromptElement.hidden = false;
}

if ("serviceWorker" in navigator && window.location.protocol !== "file:") {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/service-worker.js")
      .catch((error) => console.error("Ride Gambia offline support could not start:", error.message));
  });
}

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  showInstallPrompt("Install Ride Gambia for quick access from your home screen.", "Install app", async () => {
    if (!deferredInstallPrompt) return;
    try {
      await deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      installPromptElement.hidden = true;
    } catch (error) {
      console.error("Ride Gambia installation prompt failed:", error.message);
    }
  });
});

const isAppleMobile = /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
if (isAppleMobile && !isInstalled) {
  window.addEventListener("load", () => {
    showInstallPrompt(
      "Add Ride Gambia to your Home Screen: open the Share menu, then choose “Add to Home Screen”.",
      "Got it",
      () => {
        sessionStorage.setItem("ride-gambia-install-dismissed", "1");
        installPromptElement.hidden = true;
      },
    );
  });
}
